import test from "node:test";
import { history } from "./gitverse-history-host.mjs";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";
import { github } from "../packages/gitverse/mods/gitverse/github.js";
import { gitlab } from "../packages/gitverse/mods/gitverse/gitlab.js";
import { bitbucket } from "../packages/gitverse/mods/gitverse/bitbucket.js";
import { bitbucketServer } from "../packages/gitverse/mods/gitverse/bitbucket-server.js";
import * as branches from "../packages/gitverse/mods/gitverse/branches.js";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
function build(client, exec = assert.fail) {
  const diff = functionsFrom(new URL("gitverse-diff.js", dir), { exec }, ["commitFiles"]);
  const review = functionsFrom(new URL("review.js", dir), { ...history, ...branches, ...diff },
    ["pull", "pulls", "commits", "files", "thread", "lineComments", "completeSummary", "revision", "submitReview", "mergeBlock", "comment"]);
  return functionsFrom(new URL("provider.js", dir), {
    client, ...review, ...diff, ...branches, github, gitlab, bitbucket, bitbucketServer,
  }, ["guarded", "provider"]);
}
const { guarded } = build(assert.fail);
const head = { ref: "feat", sha: "a".repeat(40) }, base = { ref: "main", sha: "b".repeat(40) };
const pr = { number: 7, state: "open", head, base };
const branch = { name: head.ref, commit: { sha: head.sha }, protected: false };

test("Git accounts select the matching repository API on the configured host", async () => {
  for (const [kind, suffix, route, info] of [
    ["github", "/api/v3", "/repos/team/web", { full_name: "team/web", default_branch: "main" }],
    ["gitverse", "/api", "/repos/team/web", { full_name: "team/web", default_branch: "main" }],
    ["gitlab", "/api/v4", "/projects/team%2Fweb", { path_with_namespace: "team/web", default_branch: "main" }],
    ["bitbucket", "/2.0", "/repositories/team/web", { full_name: "team/web", mainbranch: { name: "main" } }],
    ["server", "/rest", "/api/1.0/projects/team/repos/web", { project: { key: "team" }, slug: "web", defaultBranch: "main" }],
  ]) {
    const profile = { kind, api: "https://example.invalid/context" + suffix };
    const calls = [];
    const { client } = functionsFrom(new URL("api.js", dir), {
      fetch: async (url, options) => {
        calls.push({ url, method: options.method, auth: options.headers.Authorization });
        return { ok: true, text: async () => JSON.stringify(info) };
      },
    }, ["client"]);
    const api = build(client).provider({ profile, owner: "team", repo: "web" }, "test-token");
    const result = await api.info();
    assert.equal(result.full_name, "team/web");
    assert.equal(result.default_branch, "main");
    assert.deepEqual(calls, [{ url: profile.api + route, method: "GET", auth: "Bearer test-token" }]);
  }
});

test("GitVerse fetches inline comments separately from opening the discussion", async () => {
  const calls = [];
  const api = build(() => async (method, path) => {
    calls.push([method, path]);
    return [];
  }).provider({ owner: "team", repo: "web", profile: { kind: "gitverse" } }, "test");
  const first = await api.thread(pr, 1);
  assert.deepEqual(calls, [
    ["GET", "/repos/team/web/issues/7/comments"],
    ["GET", "/repos/team/web/pulls/7/reviews?limit=30&page=1"],
    ["GET", "/repos/team/web/issues/7/timeline?per_page=50&page=1"],
  ]);
  assert.equal((await api.lineComments(pr, first)).length, 0);
  assert.deepEqual(calls.slice(3), [["GET", "/repos/team/web/pulls/7/comments?per_page=30&page=1"]]);
});

test("Every project provider opens the saved commit pair without an HTTP request", async () => {
  const ancestor = "c".repeat(40);
  for (const kind of ["gitverse", "github", "gitlab", "bitbucket", "server"]) {
    const commands = [];
    const exec = async (name, args, ctx) => {
      assert.equal(name, "git");
      assert.equal(ctx.cwd, "/test");
      assert.equal(ctx.on, "box");
      if (args.includes("merge-base")) {
        commands.push("merge-base");
        return { code: 0, stdout: ancestor };
      }
      commands.push("diff");
      assert.deepEqual([...args.slice(-3)], [ancestor, head.sha, "--"]);
      return { code: 0, stdout: ":100644 100644 abc def M\0app.js\0\0diff --git a/app.js b/app.js\n@@ -1 +1 @@\n-old\n+new\n" };
    };
    const api = build(() => assert.fail, exec).provider({ owner: "team", repo: "web", profile: { kind }, remote: "origin" }, "test");
    const diff_refs = kind === "gitlab" ? { base_sha: ancestor, start_sha: base.sha, head_sha: head.sha } : undefined;
    const page = await api.files({ ...pr, diff_refs }, 1, { cwd: "/test", on: "box" });
    assert.equal(page.items[0].filename, "app.js");
    assert.equal(page.hasMore, false);
    assert.deepEqual(commands, diff_refs ? ["diff"] : ["merge-base", "diff"]);
  }
});

test("Missing objects use verified API pages and unrelated repositories never read project Git", async () => {
  for (const remote of ["origin", undefined]) {
    const routes = [], commands = [];
    const client = () => async (method, route) => {
      assert.equal(method, "GET");
      routes.push(route);
      return route.includes("/files?") ? [{ filename: "remote.js" }] : pr;
    };
    const api = build(client, async (_, args) => { commands.push(args); return { code: 128 }; })
      .provider({ remote, profile: { kind: "github" }, owner: "team", repo: "web" }, "test");
    const page = await api.files(pr, 1, { cwd: "/app" });
    assert.equal(page.items[0].filename, "remote.js");
    assert.deepEqual(routes, ["/repos/team/web/pulls/7/files?per_page=50&page=1", "/repos/team/web/pulls/7"]);
    assert.equal(commands.length, remote ? 1 : 0);
  }
});

test("Provider rejects stale files, comments, approvals and merges before any write", async () => {
  for (const latest of [
    { ...pr, head: { ...head, sha: "c".repeat(40) } },
    { ...pr, base: { ...base, sha: null } },
    { ...pr, base: { ...base, ref: "release" } },
    { ...pr, head: { ...head, ref: "renamed" } },
    { ...pr, diff_refs: { base_sha: "c".repeat(40) } },
  ]) {
    const reads = [];
    const api = guarded({
      files: async () => { reads.push("files"); return { items: [] }; },
      pull: async () => { reads.push("pull"); return latest; },
      comment: assert.fail, submitReview: assert.fail, merge: assert.fail,
    });
    await assert.rejects(api.files(pr, 1), /changed/);
    assert.deepEqual(reads, ["files", "pull"]);
    await assert.rejects(api.comment(pr, "General"), /changed/);
    await assert.rejects(api.comment(pr, "Reply", { reply: 1 }), /changed/);
    await assert.rejects(api.comment(pr, "Note", { path: "doc", line: 3, side: "RIGHT" }), /changed/);
    await assert.rejects(api.submitReview(pr, "APPROVED", ""), /changed/);
    await assert.rejects(api.merge(pr), /changed/);
  }
});

test("Provider guards invalid selections, empty reviews and closed requests", async () => {
  const api = guarded({ pull: assert.fail, comment: assert.fail, submitReview: assert.fail });
  await assert.rejects(api.pull("../x"), /number/);
  await assert.rejects(api.comment(pr, "\n"), /comment/);
  await assert.rejects(api.submitReview(pr, "APPROVE", ""), /Unknown/);
  await assert.rejects(api.submitReview(pr, "REQUEST_CHANGES", "  "), /Describe/);
  await assert.rejects(guarded({ pull: async () => pr }).pull(11), /different/);
  const closed = guarded({ pull: async () => ({ ...pr, state: "closed" }), submitReview: assert.fail });
  await assert.rejects(closed.submitReview(pr, "APPROVED", ""), /closed/);
});

test("A comment batch requires a fresh open revision before the single GitHub write", async () => {
  const repo = { owner: "team", repo: "web", profile: { kind: "github" } };
  const item = { body: "Explain", target: { path: "file.js", line: 8, side: "RIGHT" } };
  const path = "/repos/team/web/pulls/7";
  for (const [change, error] of [
    [{ number: 9 }, /different/], [{ head: { ...head, sha: base.sha } }, /changed/],
    [{ base: { ...base, ref: "other" } }, /changed/], [{ state: "closed" }, /closed/],
    [{ merged: true }, /closed/], [{}, null],
  ]) {
    const calls = [];
    const api = build(() => async (method, route) => {
      calls.push([method, route]);
      return method === "GET" ? { ...pr, ...change } : { state: "COMMENTED", commit_id: head.sha };
    }).provider(repo, "test");
    if (error) await assert.rejects(api.commentBatch(pr, [item]), error);
    else await api.commentBatch(pr, [item]);
    assert.deepEqual(calls, error ? [["GET", path]] : [["GET", path], ["POST", path + "/reviews"]]);
  }
  const gitverse = build(() => assert.fail).provider({ ...repo, profile: { kind: "gitverse" } }, "test");
  assert.equal(gitverse.commentBatch, undefined);
});

test("Invalid batches, replies and empty comments fail as a group before any request", async () => {
  const api = guarded({ pull: assert.fail, commentBatch: assert.fail });
  const target = { path: "lib.js", line: 5, side: "LEFT" };
  const item = { body: "Why?", target };
  await assert.rejects(api.commentBatch(pr, []), /comment/);
  await assert.rejects(api.commentBatch(pr, [item, { body: "  ", target }]), /comment/);
  for (const bad of [null, { reply: 9 }, { line: 0 }, { side: "UP" }, { path: "" }]) {
    await assert.rejects(api.commentBatch(pr, [item, { body: "New", target: bad && { ...target, ...bad } }]), /line/);
  }
});

test("Sequential batch comments check open state per item, ordinary comments keep their default", async () => {
  const path = "/repos/team/web/pulls/7";
  const target = { path: "app.js", line: 5, side: "LEFT" };
  for (const kind of ["gitverse", "github"]) {
    let current = pr;
    const calls = [];
    const api = build(() => async (method, route) => {
      calls.push([method, route]);
      return method === "GET" ? current : {};
    }).provider({ owner: "team", repo: "web", profile: { kind } }, "test");
    await api.comment(pr, "First", target, true);
    current = { ...pr, state: "closed" };
    await assert.rejects(api.comment(pr, "Second", target, true), /closed/);
    current = { ...pr, merged: true };
    await assert.rejects(api.comment(pr, "Second", target, true), /closed/);
    await api.comment(pr, "Follow-up", target);
    assert.deepEqual(calls, [
      ["GET", path], ["POST", path + "/comments"],
      ["GET", path], ["GET", path],
      ["GET", path], ["POST", path + "/comments"],
    ]);
  }
});

test("Provider rechecks merge requirements and passes the latest server version to the adapter", async () => {
  for (const change of [{ merged: true }, { draft: true }, { mergeable: false }]) {
    const api = guarded({ pull: async () => ({ ...pr, ...change }), merge: assert.fail });
    await assert.rejects(api.merge(pr), /closed|ready|conflicts/);
  }
  const api = guarded({ pull: async () => ({ ...pr, version: 8 }), merge: latest => latest.version });
  assert.equal(await api.merge({ ...pr, version: 6 }), 8);
});

test("Provider checks the default, protection and exact tip again before deleting a branch", async () => {
  const blocked = { getBranch: assert.fail, deleteBranch: assert.fail, createBranch: assert.fail };
  const api = guarded({ ...blocked, info: async () => ({ default_branch: "feat" }) });
  await assert.rejects(api.deleteBranch(branch), /Cannot delete/);
  assert.throws(() => api.createBranch("refs/heads/ui", branch), /valid/);
  assert.throws(() => api.createBranch("ui", { commit: {} }), /valid/);
  for (const changed of [{ protected: true }, { name: "different" }, { commit: { sha: base.sha } }]) {
    const adapter = guarded({ ...blocked, info: async () => ({ default_branch: "main" }),
      getBranch: async () => ({ ...branch, ...changed }) });
    await assert.rejects(adapter.deleteBranch(branch), /changed/);
  }
  const fresh = { ...branch };
  const safe = guarded({ info: async () => ({ default_branch: "main" }), getBranch: async () => fresh,
    deleteBranch: selected => selected });
  assert.equal(await safe.deleteBranch(branch), fresh);
});

test("GitVerse reads merged PR commits by request number and checks the exact revision after paging", async () => {
  const merged = { ...pr, base: { ...pr.base, sha: head.sha }, merged: true, state: "closed" };
  let current = merged;
  const routes = [];
  const api = build(() => async (method, path) => {
    routes.push([method, path]);
    if (path.endsWith("/pulls/7")) return current;
    return [{ sha: head.sha, parents: [{ sha: base.sha }], commit: { message: "Fix",
      author: { name: "Reviewer", date: "2026-12-26T08:00:12Z" } } }];
  }).provider({ owner: "team", repo: "web", profile: { kind: "gitverse" } }, "test");
  const [row] = await api.prCommits(merged);
  assert.equal(row.parents[0], base.sha);
  assert.deepEqual(routes, [["GET", "/repos/team/web/pulls/7/commits?per_page=50&page=1"],
    ["GET", "/repos/team/web/pulls/7"]]);
  current = pr;
  await assert.rejects(api.prCommits(merged), /changed/);
});

test("Unavailable push events do not hide the GitVerse review discussion", async () => {
  const api = build(() => async (method, route) => {
    if (route.includes("/timeline?")) throw new Error("private details");
    return route.endsWith("/comments") ? [{ body: "Discussion" }] : [{ state: "APPROVED" }];
  }).provider({ owner: "team", repo: "web", profile: { kind: "gitverse" } }, "test");
  const result = await api.thread(pr, 1);
  assert.match(result.historyError, /Refresh/);
  assert.doesNotMatch(result.historyError, /private/);
  assert.equal(result.comments[0].body, "Discussion");
  assert.equal(result.reviews.items[0].state, "APPROVED");
});

test("Public GitVerse refresh reads a complete quiet PR from the new list plus its timeline", async () => {
  const repo = { owner: "team", repo: "app", profile: { kind: "gitverse", api: "https://api.gitverse.ru" } };
  const project = { full_name: "team/app" };
  const listed = { ...pr, head: { ...head, repo: project }, base: { ...base, repo: project },
    mergeable: true, changed_files: 4, comments: 0, review_comments: 0 };
  const calls = [];
  let activity = [{ id: 1, type: "pull_ref" }];
  const api = build(() => async (method, path) => {
    assert.equal(method, "GET");
    const route = path.slice("/repos/team/app".length).split("?")[0];
    calls.push(route);
    if (route === "/pulls/7") return { ...listed, comments: 1 };
    if (route === "/issues/7/timeline") {
      if (activity instanceof Error) throw activity;
      return activity;
    }
    if (route === "/issues/7/comments") return [{ id: 33, body: "A note" }];
    if (route === "/pulls/7/reviews") return [{ id: 31, state: "APPROVED", comments_count: 2 }];
    assert.fail(route);
  }).provider(repo, "test");
  assert.equal(api.lineComments, undefined, "the public API supports POST only for inline comments");
  const quiet = await api.refreshPull(7, listed);
  assert.equal(quiet.pr, listed);
  assert.deepEqual(calls.splice(0), ["/issues/7/timeline"]);
  assert.equal(quiet.discussion.comments.length, 0);
  assert.equal(quiet.discussion.reviews.hasMore, false);

  for (activity of [[{ id: 2, type: "review", review_id: 31 }], new Error("No timeline")]) {
    const { discussion } = await api.refreshPull(7, listed);
    assert.equal(discussion.reviews.items[0].state, "APPROVED");
    assert.equal(discussion.comments[0].body, "A note");
    assert.equal(!!discussion.historyError, activity instanceof Error);
    assert.deepEqual(calls.splice(0), ["/issues/7/timeline", "/issues/7/comments", "/pulls/7/reviews"]);
  }
  activity = [];
  for (const partial of [undefined, { number: 7 }, { ...listed, number: 9 }]) {
    const { discussion } = await api.refreshPull(7, partial);
    assert.equal(discussion.reviews.items[0].comments_count, 2);
    assert.deepEqual(calls.splice(0), ["/pulls/7", "/issues/7/comments", "/pulls/7/reviews", "/issues/7/timeline"]);
  }
  await api.thread(listed, 1);
  assert.deepEqual(calls, ["/issues/7/comments", "/pulls/7/reviews", "/issues/7/timeline"],
    "opening a saved card or reloading after posting cannot rely on old counts");
});

test("GitVerse probes a matching open discussion and detects approvals even at an unchanged SHA", async () => {
  const repo = { owner: "team", repo: "app", profile: { kind: "gitverse", api: "https://api.gitverse.ru" } };
  const project = { full_name: "team/app" };
  const listed = { ...pr, head: { ...head, repo: project }, base: { ...base, repo: project },
    mergeable: true, changed_files: 4, comments: 0, review_comments: 0, updated_at: "2026-10-02T12:00:00Z" };
  const event = { id: 1, type: "pull_ref", created_at: listed.updated_at };
  const calls = [], activity = [event];
  const api = build(() => async (method, path) => {
    assert.equal(method, "GET");
    const url = new URL(path, "https://api.gitverse.ru");
    const route = url.pathname.split("/").at(-1);
    calls.push(url.searchParams.has("since") ? "probe" : route);
    if (route === "timeline") return activity;
    if (route === "comments") return [];
    if (route === "reviews") return [{ id: 2, state: "APPROVED" }];
    assert.fail(path);
  }).provider(repo, "test");
  const previous = { ...await api.refreshPull(7, listed), ready: true };
  assert.deepEqual(calls.splice(0), ["timeline"]);
  const fresh = { ...listed, title: "Fresh summary" };
  const quiet = await api.refreshPull(7, fresh, previous);
  assert.equal(quiet.pr, fresh);
  assert.equal(quiet.discussion, previous.discussion);
  assert.deepEqual(calls.splice(0), ["probe"]);

  activity.push({ id: 2, type: "review", review_id: 2 });
  const approval = await api.refreshPull(7, fresh, previous);
  assert.equal(approval.discussion.reviews.items[0].state, "APPROVED");
  assert.deepEqual(calls.splice(0), ["probe", "timeline", "comments", "reviews"]);
  for (const change of [
    { updated_at: "2026-10-02T12:01:00Z" }, { comments: 1 }, { review_comments: 1 },
    { head: { ...listed.head, sha: "e".repeat(40) } }, { base: { ...listed.base, sha: "f".repeat(40) } },
  ]) {
    const result = await api.refreshPull(7, { ...listed, ...change }, previous);
    assert.equal(result.discussion.reviews.items[0].state, "APPROVED");
    assert.deepEqual(calls.splice(0).sort(), ["comments", "reviews", "timeline"]);
  }
});

test("Public GitVerse reads a merged PR with identical tips in one larger page and verifies it", async () => {
  const calls = [], commands = [];
  const merged = { ...pr, base: { ...base, sha: head.sha }, state: "closed", merged: true, changed_files: 55 };
  const api = build(() => async (method, route) => {
    calls.push([method, route]);
    return route.includes("/files?") ? Array.from({ length: 55 }, (_, i) => ({ filename: String(i) })) : merged;
  }, async (...args) => { commands.push(args); throw Error("Unexpected local diff"); })
    .provider({ owner: "team", repo: "web", remote: "origin", profile: { kind: "gitverse", api: "https://api.gitverse.ru" } }, "test");
  const page = await api.files(merged, 1, { cwd: "/app" });
  assert.equal(page.items.length, 55);
  assert.equal(page.hasMore, false);
  assert.deepEqual(commands, []);
  assert.deepEqual(calls, [["GET", "/repos/team/web/pulls/7/files?per_page=100&page=1"], ["GET", "/repos/team/web/pulls/7"]]);
});

test("GitVerse only lists Closed on demand and skips discussions closed during Refresh", async () => {
  const repo = { owner: "team", repo: "app", profile: { kind: "gitverse", api: "https://api.gitverse.ru" } };
  const calls = [], closed = { ...pr, state: "closed" };
  const api = build(() => async (method, path) => {
    assert.equal(method, "GET");
    const url = new URL(path, "https://api.gitverse.ru");
    const state = url.searchParams.get("state");
    if (url.pathname.endsWith("/pulls")) {
      calls.push(state);
      return [state === "open" ? pr : closed];
    }
    assert.equal(url.pathname, "/repos/team/app/pulls/7");
    calls.push("detail");
    return closed;
  }).provider(repo, "test");
  const open = await api.pulls("open", 1);
  const result = await api.refreshPull(7, open.items[0]);
  assert.equal(result.pr, closed);
  assert.equal(result.discussion, undefined);
  assert.deepEqual(calls, ["open", "detail"]);
  assert.equal((await api.pulls("closed", 1)).items[0], closed);
  assert.deepEqual(calls, ["open", "detail", "closed"]);
});
