import test from "node:test";
import assert from "node:assert/strict";
import { refreshHost } from "./review-refresh-host.mjs";

const repo = { owner: "team", repo: "app", profile: { kind: "server", slot: "private-slot", site: "https://example.invalid" } };
const pr = (ch, number = 5) => ({ number, head: { sha: ch.repeat(40) } });
const page = (...items) => ({ repo, list: { items }, updatedAt: Date.now() });
const start = data => refreshHost({
  shared: key => structuredClone(data[key]),
  setShared: (key, value) => { data[key] = structuredClone(value); },
});

test("A refresh uses the last saved page as a baseline, including requests never opened before", () => {
  const data = {};
  const { recordVersions, updatesFor } = start(data);
  const first = page(pr("a"), pr("b", 6));
  const second = page(pr("c"), pr("b", 6));
  recordVersions(second, first);
  assert.equal(updatesFor(repo, pr("c"))[0].from, pr("a").head.sha);
  assert.equal(updatesFor(repo, pr("c"))[0].to, pr("c").head.sha);
  assert.equal(updatesFor(repo, pr("b", 6)).length, 0);
  recordVersions(first);
  recordVersions(second, first);
  assert.equal(updatesFor(repo, pr("c")).length, 1);
  assert.equal(updatesFor({ ...repo, repo: "other" }, pr("c")).length, 0);
  assert.equal(updatesFor({ ...repo, profile: { ...repo.profile, slot: "another" } }, pr("c")).length, 0);
  assert.equal(start(data).updatesFor(repo, pr("c")).length, 1);
  data["git-accounts.changed"] = 1;
  assert.equal(updatesFor(repo, pr("c")).length, 0);
});

test("Server events replace observed pairs without persisting names, counts, URLs or comments", () => {
  const data = {};
  const { recordVersions, updatesFor } = start(data);
  const first = page(pr("a"));
  const now = pr("b");
  const event = { from: pr("a").head.sha, to: now.head.sha, author: "Private name", removed: 5,
    at: "2025-03-21T12:34:56.000Z" };
  const state = { ...page(now), cards: new Map([[5, { pr: now, discussion: { updates: [event], comments: ["private"] } }]]) };
  recordVersions(first);
  recordVersions(state, first);
  assert.equal(updatesFor(repo, now).length, 1);
  assert.equal(updatesFor(repo, now)[0].author, "Private name");
  assert.equal(updatesFor(repo, now)[0].at, event.at);
  assert.doesNotMatch(JSON.stringify(data), /private|example|author|removed|comment|team/i);
  const restored = start(data).updatesFor(repo, now);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].at, event.at);
  assert.equal(restored[0].author, undefined);
});

test("Version retention is bounded and ignores malformed saved pairs", () => {
  const data = {};
  const { recordVersions, updatesFor } = start(data);
  let previous = page(pr("a"));
  for (let n = 1; n < 40; n++) {
    const item = { number: 5, head: { sha: n.toString(16).padStart(40, "0") } };
    const next = { ...page(item), updatedAt: 10000 + n };
    recordVersions(next, previous);
    previous = next;
  }
  const rows = updatesFor(repo, pr("a"));
  assert.equal(rows.length, 32);
  assert.equal(rows[0].to, previous.list.items[0].head.sha);
  data["git-reviews.versions"][0].events[0].from = "--bad";
  assert.equal(start(data).updatesFor(repo, pr("a")).length, 31);
});

test("A failed detail check cannot invent a new version from an unverified list row", () => {
  const { recordVersions, updatesFor } = start({});
  const first = page(pr("a"));
  recordVersions(first);
  recordVersions({ ...page(pr("b")), cards: new Map() }, first);
  assert.equal(updatesFor(repo, pr("b")).length, 0);
  recordVersions(page(pr("c")), first);
  assert.equal(updatesFor(repo, pr("c"))[0].from, pr("a").head.sha);
});
