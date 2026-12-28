import test from "node:test";
import assert from "node:assert/strict";
import { bitbucket } from "../packages/gitverse/mods/gitverse/bitbucket.js";

const root = "/repositories/team/work", pulls = root + "/pullrequests", path = pulls + "/7";
const item = {
  id: 7, title: "Test", description: "Body", author: { display_name: "Alex" }, state: "OPEN",
  source: { branch: { name: "topic" }, commit: { hash: "ab".repeat(6) }, repository: { full_name: "fork/work" } },
  destination: { branch: { name: "main" }, commit: { hash: "cd".repeat(6) }, repository: { full_name: "team/work" } },
};
const pr = { number: 7, head: { sha: item.source.commit.hash }, base: { sha: item.destination.commit.hash } };

function fixture(...responses) {
  const calls = [];
  const api = bitbucket(async (...args) => {
    calls.push(args);
    const reply = responses.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  }, { owner: "team", repo: "work" });
  return { api, calls };
}

test("Bitbucket Cloud normalizes repositories and PRs and keeps paging on the same host", async () => {
  const { api, calls } = fixture(
    { full_name: "team/work", mainbranch: { name: "main" } },
    { values: [item], next: "https://elsewhere.test/" },
    { values: [{ ...item, state: "MERGED" }] }, item, { ...item, id: 8 },
  );
  assert.deepEqual(await api.info(), { full_name: "team/work", default_branch: "main" });
  const first = await api.pulls("open", 1);
  assert.equal(first.hasMore, true);
  assert.equal(first.items[0].head.label, "fork/work:topic");
  assert.equal(first.items[0].base.sha, pr.base.sha);
  assert.equal(first.items[0].user.login, "Alex");
  assert.equal(first.items[0].body, "Body");
  const other = await api.pulls("closed", 2);
  assert.equal(other.items[0].merged, true);
  assert.equal(other.items[0].state, "closed");
  assert.equal(other.hasMore, false);
  assert.deepEqual(await api.pull(7), first.items[0]);
  await assert.rejects(api.pull(7), /different/);
  await assert.rejects(api.pull(0), /Invalid/);
  assert.deepEqual(calls.map(([, url]) => url), [root, pulls + "?state=OPEN&sort=-updated_on&pagelen=50&page=1",
    pulls + "?state=MERGED&state=DECLINED&state=SUPERSEDED&sort=-updated_on&pagelen=50&page=2", path, path]);
});

test("Bitbucket Cloud pins the diff to both commits and matches hunks by filename across pages", async () => {
  const stats = { values: [
    { new: { path: "é%.js" }, status: "added", lines_added: 1 },
    { old: { path: "before" }, new: { path: "file name" }, status: "renamed", lines_removed: 1 },
    { old: { path: "gone" }, status: "removed" },
    { new: { path: "binary" }, status: "added" },
  ] };
  const raw = "diff --git a/before b/file name\nrename from before\nrename to file name\n" +
    "--- a/before\n+++ b/file name\t\n@@ -3 +4 @@\n-old\n+new\n" +
    "diff --git a/gone b/gone\n--- a/gone\n+++ /dev/null\n@@ -1 +0,0 @@\n-removed\n" +
    'diff --git "a/\\303\\251%.js" "b/\\303\\251%.js"\n--- /dev/null\n+++ "b/\\303\\251%.js"\n@@ -0,0 +1 @@\n+hello\n';
  const { api, calls } = fixture(stats, raw);
  const { items } = await api.files(pr, 2);
  const spec = pr.head.sha + ".." + pr.base.sha + "?topic=true&renames=true";
  assert.deepEqual(calls, [
    ["GET", root + "/diffstat/" + spec + "&pagelen=50&page=2"],
    ["GET", root + "/diff/" + spec, undefined, "text"],
  ]);
  assert.equal(items[0].patch, "@@ -0,0 +1 @@\n+hello\n");
  assert.equal(items[1].previous_filename, "before");
  assert.equal(items[1].patch, "@@ -3 +4 @@\n-old\n+new\n");
  assert.equal(items[2].filename, "gone");
  assert.equal(items[2].patch, "@@ -1 +0,0 @@\n-removed\n");
  assert.equal(items[3].patch, "");
  await assert.rejects(api.files({ ...pr, head: { sha: "../../.." } }), /commits/);
  assert.equal(calls.length, 2);
});

test("Bitbucket Cloud includes published inline comments and current participant decisions", async () => {
  const { api, calls } = fixture(
    { values: [{ id: 1, deleted: true }, { id: 2, inline: { path: "file", from: 4 }, content: { raw: "Note" } }],
      next: "https://elsewhere.test/" },
    { participants: [{ approved: true }, { state: "changes_requested" }, { state: null }] }, { values: [] },
  );
  const first = await api.thread(pr);
  assert.deepEqual(first.reviews.items.map(r => r.state), ["APPROVED", "CHANGES_REQUESTED"]);
  assert.equal(first.reviews.hasMore, true);
  assert.equal(first.comments.length, 1);
  assert.equal(first.comments[0].line, 4);
  assert.equal(first.comments[0].body, "Note");
  const next = await api.thread(pr, 2);
  assert.deepEqual(next, { page: 2, comments: [], reviews: { items: [], hasMore: false } });
  assert.deepEqual(calls.map(([, url]) => url), [path + "/comments?sort=-created_on&pagelen=50&page=1",
    path + "?fields=participants", path + "/comments?sort=-created_on&pagelen=50&page=2"]);
});

test("Bitbucket Cloud resolves nested replies before their parents arrive and reuses the first comments page", async () => {
  const base = { content: { raw: "Text" }, user: { display_name: "Alex" }, created_on: "2026-07-11T00:00:00Z" };
  const reply = { ...base, id: 9, parent: { id: 8 } };
  const { api, calls } = fixture(
    { values: [{ ...base, id: 10, parent: { id: 9 } }, reply], next: "https://elsewhere.test/" },
    { participants: [] },
    { values: [reply, { ...base, id: 8, inline: { path: "context", to: 6, from: 4 } },
      { ...base, id: 7, inline: { path: "deleted", from: 11 } }] },
  );
  const discussion = await api.thread(pr);
  const before = structuredClone(discussion);
  const notes = await api.lineComments(pr, discussion);
  const text = { author: "Alex", createdAt: base.created_on, body: "Text" };
  const target = { ...text, path: "context", line: 6, side: "RIGHT", old: 4, next: 6 };
  assert.deepEqual(notes, [
    { ...target, id: 10, replyTo: 9 }, { ...target, id: 9, replyTo: 8 }, { ...target, id: 8 },
    { ...text, id: 7, path: "deleted", line: 11, side: "LEFT", old: 11 },
  ]);
  assert.deepEqual(discussion, before);
  assert.deepEqual(calls.slice(2), [["GET", path + "/comments?sort=-created_on&pagelen=50&page=2"]]);
});

test("Bitbucket Cloud ignores unpublished, unanchored and outdated comments and handles parent cycles", async () => {
  const note = { content: { raw: "Text" }, inline: { path: "src", to: 3 } };
  const { api, calls } = fixture({ values: [
    { ...note, id: 1, inline: { ...note.inline, outdated: true } }, { ...note, id: 2, parent: { id: 1 } },
    { ...note, id: 3, deleted: true }, { ...note, id: 4, pending: true },
    { ...note, id: 5, inline: { path: "file" } }, { ...note, id: 6, parent: { id: 6 } },
  ] });
  assert.deepEqual(await api.lineComments(pr), []);
  assert.deepEqual(calls, [["GET", path + "/comments?sort=-created_on&pagelen=50&page=1"]]);
});

test("Bitbucket Cloud does not reuse unversioned inline positions after either branch moves", async () => {
  const { api, calls } = fixture({ values: [{ id: 1, content: { raw: "Old" }, inline: { path: "file", to: 5 } }] },
    { participants: [] }, { values: [] }, { values: [] });
  const first = await api.thread(pr);
  for (const side of ["head", "base"]) {
    const moved = { ...pr, [side]: { sha: "f".repeat(12) } };
    assert.deepEqual(await api.lineComments(moved, first), []);
  }
  assert.deepEqual(calls.slice(2), [calls[0], calls[0]]);
});

test("Bitbucket Cloud posts top-level, reply and old/new inline comments", async () => {
  const { api, calls } = fixture();
  await api.comment(pr, "Text");
  await api.comment(pr, "Text", { reply: 9, path: "src" });
  await api.comment(pr, "Text", { path: "src", side: "LEFT", line: 4 });
  await api.comment(pr, "Text", { path: "src", side: "RIGHT", line: 6 });
  await assert.rejects(api.comment(pr, " "), /comment/);
  const targets = [{}, { parent: { id: 9 } }, { inline: { path: "src", from: 4 } }, { inline: { path: "src", to: 6 } }];
  assert.deepEqual(calls, targets.map(target => ["POST", path + "/comments", { content: { raw: "Text" }, ...target }]));
});

test("Bitbucket Cloud reports partial review success without retrying or losing the published comment", async () => {
  const { api, calls } = fixture({}, {}, new Error("Forbidden"), new Error("No comment access"));
  assert.deepEqual(await api.submitReview(pr, "APPROVED"), { state: "APPROVED" });
  const partial = await api.submitReview(pr, "REQUEST_CHANGES", "Adjust this");
  assert.match(partial.message, /Comment posted.*Forbidden/);
  await assert.rejects(api.submitReview(pr, "APPROVED", "Looked good"), /No comment access/);
  assert.deepEqual(calls.map(([, url]) => url),
    [path + "/approve", path + "/comments", path + "/request-changes", path + "/comments"]);
});

test("Bitbucket Cloud distinguishes queued from completed merges and keeps the source", async () => {
  const { api, calls } = fixture(null, { state: "MERGED" });
  assert.equal((await api.merge(pr)).merged, false);
  assert.equal((await api.merge(pr)).merged, true);
  assert.deepEqual(calls[0], ["POST", path + "/merge", { close_source_branch: false }]);
});

test("Bitbucket Cloud filters branch names and creates remote branches and pull requests", async () => {
  const name = "feature/a&b", target = { hash: "ef".repeat(20) }, ref = { name, target };
  const branches = root + "/refs/branches";
  const { api, calls } = fixture({ values: [ref] }, ref, { ...ref, name: "other" }, {}, item, null);
  const { items } = await api.listBranches(1, 'a"b&');
  const branch = await api.getBranch(name);
  assert.deepEqual(items[0], branch);
  assert.equal(branch.commit.sha, target.hash);
  await assert.rejects(api.getBranch(name), /different/);
  await api.createBranch("new", branch);
  assert.equal((await api.createPull(name, "main", "Test")).number, 7);
  await api.deleteBranch(branch);
  assert.equal(new URL(calls[0][1], "https://example.test").searchParams.get("q"), 'name ~ "a\\"b&"');
  assert.equal(calls[1][1], branches + "/feature%2Fa%26b");
  assert.deepEqual(calls.slice(3), [
    ["POST", branches, { name: "new", target }],
    ["POST", pulls, { title: "Test", source: { branch: { name } }, destination: { branch: { name: "main" } } }],
    ["DELETE", branches + "/feature%2Fa%26b"],
  ]);
});
