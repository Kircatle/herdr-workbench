import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";
import { account } from "../packages/gitverse/mods/gitverse/hosts.js";

const api = new URL("../packages/gitverse/mods/gitverse/api.js", import.meta.url);
const gitverse = account({ kind: "gitverse", site: "https://gitverse.ru" });
const token = "test.token+secret";

function transport(...responses) {
  const calls = [];
  const { client } = functionsFrom(api, {
    fetch: async (url, options) => {
      calls.push({ url, ...options, headers: { ...options.headers } });
      const reply = responses.shift();
      if (reply instanceof Error) throw reply;
      const [status, text] = reply;
      return { status, ok: status >= 200 && status < 300, text: async () => text };
    },
  }, ["client"]);
  return { calls, client, request: client(gitverse, token) };
}

function safeError(pattern) {
  return error => {
    assert.match(error.message, pattern);
    assert.ok(!error.message.includes(token));
    assert.ok(!error.message.includes("<html>"));
    assert.ok(error.message.length < 300);
    return true;
  };
}

test("GitVerse authenticates on the API host and sends JSON only for requests with a body", async () => {
  const { calls, request } = transport([200, '[{"number":7}]'], [201, '{"id":42}'], [204, ""]);
  const body = { body: "Проверить\nвторую строку" };
  assert.equal((await request("GET", "/pulls?page=2"))[0].number, 7);
  assert.equal((await request("POST", "/issues/7/comments", body)).id, 42);
  assert.equal(await request("DELETE", "/git/refs/heads/topic"), null);
  const root = "https://api.gitverse.ru";
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.gitverse.object+json;version=1" };
  assert.deepEqual(calls, [
    { url: root + "/pulls?page=2", method: "GET", headers },
    { url: root + "/issues/7/comments", method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body) },
    { url: root + "/git/refs/heads/topic", method: "DELETE", headers },
  ]);
});

test("GitVerse rejects missing or malformed tokens before sending requests", () => {
  const { client } = functionsFrom(api, { fetch: assert.fail }, ["client"]);
  for (const value of [undefined, "", " ", "two tokens", "abc\r\nHeader: injected"]) {
    assert.throws(() => client(gitverse, value), /token/i);
  }
});

test("GitVerse redacts reflected tokens from nested and flat server errors and limits detail", async () => {
  const { request } = transport(
    [403, JSON.stringify({ error: { message: "Denied " + token + " again " + token } })],
    [422, JSON.stringify({ message: "Invalid " + token + " " + "x".repeat(500) })],
  );
  await assert.rejects(request("POST", "/pulls/7/reviews", {}), safeError(/403.*Denied/));
  await assert.rejects(request("POST", "/pulls/7/reviews", {}), safeError(/422.*Invalid/));
});

test("GitVerse handles empty success and malformed responses without printing raw pages", async () => {
  const page = "<html>private proxy diagnostic</html>";
  const { request } = transport([200, "  \n"], [200, page], [502, page], [429, ""]);
  assert.equal(await request("GET", "/pulls/7/merge"), null);
  await assert.rejects(request("GET", "/pulls"), safeError(/unexpected.*response/i));
  await assert.rejects(request("GET", "/pulls"), safeError(/502/));
  await assert.rejects(request("GET", "/pulls"), safeError(/429.*rate limit/i));
});

test("GitVerse distinguishes an unreachable API from an uncertain write and never retries", async () => {
  const failure = new Error("Failed request with " + token);
  const { calls, request } = transport(failure, failure);
  await assert.rejects(request("GET", "/pulls"), safeError(/reach https:\/\/api\.gitverse\.ru/));
  await assert.rejects(request("POST", "/pulls/7/reviews", {}), safeError(/before retrying/i));
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST"]);
});

test("API paths cannot forward credentials to another origin or escape a configured prefix", async () => {
  const { calls, request } = transport();
  for (const path of ["https://other.test/", "//other.test/", "/path\\other", "/../other", "/%2e./other",
    "/ok/%2E%2E?next", "/#fragment", "/path\r\nnext"]) {
    await assert.rejects(request("GET", path), /Invalid API path/);
  }
  assert.deepEqual(calls, []);
});

test("Bitbucket Cloud uses Basic auth only with a login, accepts raw diffs and redacts both credentials", async () => {
  const username = "вера@example.org";
  const profile = account({ kind: "bitbucket", site: "https://bitbucket.org", username });
  const encoded = Buffer.from(username + ":" + token).toString("base64");
  const { client, calls } = transport([200, "@@ -1 +1 @@"], [403, JSON.stringify({ error: {
    message: "Access denied " + encoded + " " + token,
  } })], [200, "{}"], [200, "{}"]);
  const request = client(profile, token);
  assert.equal(await request("GET", "/diff", undefined, "text"), "@@ -1 +1 @@");
  assert.equal(calls[0].url, "https://api.bitbucket.org/2.0/diff");
  assert.deepEqual(calls[0].headers, { Authorization: "Basic " + encoded, Accept: "text/plain" });
  await assert.rejects(request("GET", "/diff", undefined, "text"), error => {
    assert.equal(error.status, 403);
    assert.ok(!error.message.includes(encoded));
    return safeError(/Access denied/)(error);
  });
  await client({ ...profile, username: "" }, token)("GET", "/repositories");
  await client(account({ kind: "server", site: "https://corp.test/bb", username }), token)("GET", "/api/latest");
  for (const call of calls.slice(2)) assert.equal(call.headers.Authorization, "Bearer " + token);
});

test("GitHub Enterprise uses the configured API path and GitHub media type", async () => {
  const { calls, client } = transport([200, "{}"]);
  const profile = account({ kind: "github", site: "https://git.example.org" });
  await client(profile, token)("GET", "/repos/Team/Repo");
  assert.equal(calls[0].url, "https://git.example.org/api/v3/repos/Team/Repo");
  assert.equal(calls[0].headers.Accept, "application/vnd.github+json");
  assert.equal(calls[0].headers["User-Agent"], "Herdr-Git-Reviews");
});

test("GitHub identifies Herdr on repository reads and writes even when fetch supplies no User-Agent", async () => {
  const { client, calls } = transport([200, "{}"], [201, "{}"], [204, ""]);
  const request = client(account({ kind: "github", site: "https://github.com" }), token);
  await request("GET", "/repos/team/project");
  await request("POST", "/repos/team/project/issues/1/comments", { body: "Review" });
  await request("DELETE", "/repos/team/project/git/refs/heads/topic");
  for (const { headers } of calls) {
    assert.equal(headers["User-Agent"], "Herdr-Git-Reviews");
    assert.equal(headers.Authorization, "Bearer " + token);
    assert.equal(headers.Accept, "application/vnd.github+json");
  }
});

test("GitHub distinguishes plain-text User-Agent rejections, rate limits and denied token access", async () => {
  const { client } = transport(
    [403, "Request forbidden. Please provide a valid User-Agent header. " + token],
    [403, '{"message":"API rate limit exceeded"}'],
    [403, '{"message":"Resource not accessible by personal access token"}'],
  );
  const request = client(account({ kind: "github", site: "https://github.com" }), token);
  for (const hint of [/403.*User-Agent/, /403.*Rate limit/, /403.*repository access.*Resource not accessible/]) {
    await assert.rejects(request("GET", "/repos/team/project"), safeError(hint));
  }
});
