import test from "node:test";
import assert from "node:assert/strict";
import { github } from "../packages/gitverse/mods/gitverse/github.js";

const root = "/repos/org/my-app";
const path = root + "/pulls/42";
const pr = { number: 42, head: { sha: "a".repeat(40) } };

function fixture(...responses) {
  const calls = [];
  const api = github(async (...args) => {
    calls.push(args);
    assert.ok(responses.length, "Unexpected call " + args[1]);
    return responses.shift();
  }, { owner: "org", repo: "my-app" });
  return { api, calls };
}

test("GitHub distinguishes merged and declined PR summaries and loads file patches", async () => {
  const changes = [{ filename: "src/main.js", patch: "@@ -1 +1 @@\n-old\n+new" }];
  const { api, calls } = fixture([{ number: 2, merged_at: null }, { number: 3, merged_at: "2026-12-12" }],
    pr, changes, {});
  const result = await api.pulls("closed");
  assert.deepEqual(result.items.map(p => p.merged), [false, true]);
  assert.equal(await api.pull(42), pr);
  assert.deepEqual(await api.files(pr, 2), { items: changes, hasMore: false });
  assert.deepEqual(calls, [
    ["GET", root + "/pulls?state=closed&sort=updated&direction=desc&per_page=30&page=1"],
    ["GET", path], ["GET", path + "/files?per_page=50&page=2"],
  ]);
  await assert.rejects(api.pulls("open"), /list/);
});

test("GitHub uses the original thread ID even when replying to an inline reply", async () => {
  const replies = Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, in_reply_to_id: 5, path: "src/ui.js" }));
  const { api, calls } = fixture([{ id: 9, user: { login: "bob" } }], replies, [{ state: "APPROVED" }], {}, {});
  const thread = await api.thread(pr);
  assert.equal(thread.page, 1);
  assert.equal(thread.reviews.hasMore, true);
  assert.equal(thread.reviews.items[0].state, "APPROVED");
  const issue = thread.comments[0], reply = thread.comments[1];
  await api.comment(pr, "Try this", { reply: issue.id, author: issue.user.login });
  await api.comment(pr, "Agreed", { reply: reply.id, path: reply.path });
  assert.deepEqual(calls, [
    ["GET", root + "/issues/42/comments?per_page=30&page=1"],
    ["GET", path + "/comments?per_page=30&page=1"],
    ["GET", path + "/reviews?per_page=30&page=1"],
    ["POST", root + "/issues/42/comments", { body: "@bob Try this" }],
    ["POST", path + "/comments/5/replies", { body: "Agreed" }],
  ]);
  assert.throws(() => api.comment(pr, "No", { reply: "5/other", path: "file" }), /ID/);
});

test("GitHub reads only remaining inline pages and keeps distinct reply IDs without changing the discussion", async () => {
  const note = { id: 7, path: "file.js", line: 2, side: "RIGHT", body: "Question",
    created_at: "2026-02-01T10:00:00Z", user: { login: "dev" }, commit_id: pr.head.sha, original_commit_id: "old" };
  const reply = { id: 8, in_reply_to_id: 7, body: "Answer", user: { login: "reviewer" } };
  const { api, calls } = fixture([{ id: 7, body: "General" }],
    [note, { ...note, id: 9, pull_request_review_id: 99 }, ...Array(28).fill(note)],
    [{ id: 99, state: "PENDING" }], [note, reply, { ...note, id: 11, side: "LEFT", line: 10 }]);
  const discussion = await api.thread(pr);
  const before = structuredClone(discussion);
  const lines = await api.lineComments(pr, discussion);
  assert.deepEqual(lines, [
    { id: 7, path: "file.js", line: 2, side: "RIGHT", body: "Question", author: "dev", createdAt: note.created_at },
    { id: 8, replyTo: 7, path: "file.js", line: 2, side: "RIGHT", body: "Answer", author: "reviewer", createdAt: "" },
    { id: 11, path: "file.js", line: 10, side: "LEFT", body: "Question", author: "dev", createdAt: note.created_at },
  ]);
  assert.deepEqual(discussion, before);
  assert.deepEqual(calls.slice(3), [["GET", path + "/comments?per_page=30&page=2"]]);
});

test("GitHub skips historical line numbers, file-level notes and replies on stale threads", async () => {
  const note = { path: "file.js", line: 2, side: "RIGHT", body: "Text", commit_id: pr.head.sha };
  const { api, calls } = fixture([
    { ...note, id: 1, line: null, original_line: 10 }, { ...note, id: 2, in_reply_to_id: 1 },
    { ...note, id: 3, commit_id: "old" }, { ...note, id: 4, subject_type: "file" },
    { ...note, id: 5, pending: true }, { ...note, id: 6, deleted: true }, { ...note, id: 7, outdated: true },
  ]);
  assert.deepEqual(await api.lineComments(pr), []);
  assert.deepEqual(calls, [["GET", path + "/comments?per_page=30&page=1"]]);
});

test("GitHub does not page line comments just because the general conversation has another page", async () => {
  const { api, calls } = fixture(Array(30).fill({ body: "General" }), [], []);
  const discussion = await api.thread(pr);
  assert.equal(discussion.reviews.hasMore, true);
  assert.deepEqual(await api.lineComments(pr, discussion), []);
  assert.equal(calls.length, 3);
});

test("GitHub binds review comments, decisions and merges to the reviewed source SHA", async () => {
  const { api, calls } = fixture({}, {}, {}, { merged: true }, { merged: false, message: "Blocked by policy" });
  const target = { path: "src/index.js", side: "LEFT", line: 10 };
  await api.comment(pr, "Restore", target);
  await api.submitReview(pr, "APPROVED", "");
  await api.submitReview(pr, "REQUEST_CHANGES", "Check input");
  assert.deepEqual(await api.merge(pr), { merged: true });
  assert.deepEqual(calls, [
    ["POST", path + "/comments", { ...target, commit_id: pr.head.sha, body: "Restore" }],
    ["POST", path + "/reviews", { event: "APPROVE", commit_id: pr.head.sha }],
    ["POST", path + "/reviews", { event: "REQUEST_CHANGES", commit_id: pr.head.sha, body: "Check input" }],
    ["PUT", path + "/merge", { sha: pr.head.sha }],
  ]);
  await assert.rejects(api.merge(pr), /Blocked by policy/);
});

test("GitHub posts both sides in one COMMENT review and never submits a pending review", async () => {
  const result = { state: "COMMENTED", commit_id: pr.head.sha };
  const { api, calls } = fixture(result);
  const items = [
    { body: "Restore", target: { path: "src/ui.js", line: 12, side: "LEFT", old: 12, next: null } },
    { body: "Why?", target: { path: "other.js", line: 4, side: "RIGHT", previousPath: "old.js" } },
  ];
  assert.equal(await api.commentBatch(pr, items), result);
  assert.deepEqual(calls, [["POST", path + "/reviews", {
    event: "COMMENT", commit_id: pr.head.sha, body: "2 inline comments.",
    comments: [
      { body: "Restore", path: "src/ui.js", line: 12, side: "LEFT" },
      { body: "Why?", path: "other.js", line: 4, side: "RIGHT" },
    ],
  }]]);
});

test("GitHub does not retry or publish a draft on an unexpected batch response", async () => {
  for (const response of [{ state: "PENDING", id: 3 }, { state: "COMMENTED", commit_id: "other" }, null]) {
    const { api, calls } = fixture(response);
    const item = { body: "Check", target: { path: "ui.js", line: 2, side: "RIGHT" } };
    await assert.rejects(api.commentBatch(pr, [item]), /before retrying/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], path + "/reviews");
    assert.equal(calls[0][2].body, "1 inline comment.");
  }
});

test("GitHub posts the edited review summary with the inline comments", async () => {
  const { api, calls } = fixture({ state: "COMMENTED", commit_id: pr.head.sha });
  await api.commentBatch(pr, [{ body: "Fix", target: { path: "app.js", line: 1, side: "RIGHT" } }], "Check this");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].body, "Check this");
});

test("GitHub branch filtering preserves pagination and writes use fully qualified refs", async () => {
  const topic = { name: "feat/#1", commit: { sha: pr.head.sha }, protected: false };
  const { api, calls } = fixture(Array(100).fill({ name: "other" }), [topic], topic, {}, null, pr);
  assert.deepEqual(await api.listBranches(1, "FEAT"), { items: [], hasMore: true });
  assert.deepEqual(await api.listBranches(2, "FEAT"), { items: [topic], hasMore: false });
  await api.getBranch(topic.name);
  await api.createBranch("new/ui", topic);
  await api.deleteBranch(topic);
  await api.createPull("new/ui", "main", "UI");
  assert.deepEqual(calls, [
    ["GET", root + "/branches?per_page=100&page=1"],
    ["GET", root + "/branches?per_page=100&page=2"],
    ["GET", root + "/branches/feat%2F%231"],
    ["POST", root + "/git/refs", { ref: "refs/heads/new/ui", sha: pr.head.sha }],
    ["DELETE", root + "/git/refs/heads/feat/%231"],
    ["POST", root + "/pulls", { head: "new/ui", base: "main", title: "UI" }],
  ]);
});
