import test from "node:test";
import { history } from "./gitverse-history-host.mjs";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const { getBranch } = functionsFrom(new URL("branches.js", dir), {}, ["getBranch"]);
function review(exec = assert.fail) {
  const { commitFiles } = functionsFrom(new URL("gitverse-diff.js", dir), { exec }, ["commitFiles"]);
  return functionsFrom(new URL("review.js", dir), { ...history, getBranch, commitFiles, exec, appHome: () => "/app home" },
    ["pulls", "pull", "files", "thread", "lineComments", "diffRows", "comment", "submitReview", "mergeBlock", "merge"]);
}
const { pulls, pull, files, thread, lineComments, diffRows, comment, submitReview, mergeBlock, merge } = review();
const repo = { owner: "org", repo: "app" };
const info = { full_name: "org/app", permissions: { push: true }, allow_merge_commit: true };
const base = { ref: "release/v1", sha: "a".repeat(40), repo: info };
const head = { ref: "topic/ui", sha: "b".repeat(40), repo: info };
const pr = { number: 42, state: "open", mergeable: true, base, head };
const branch = { name: base.ref, commit: { sha: base.sha }, protected: false };
const draft = { id: 15, state: "PENDING", commit_id: head.sha };

// Responses and the Git helper stay in memory. Copy arguments from the VM realm
// to check the complete request bodies, including fields that must be absent.
function api(routes = {}) {
  const table = { "GET ": info, "GET /pulls/42": pr, "GET /branches/release%2Fv1": branch, ...routes };
  const calls = [];
  async function request(...args) {
    calls.push(structuredClone(args));
    const key = args[0] + " " + args[1];
    assert.ok(Object.hasOwn(table, key), "Unexpected request " + key);
    return typeof table[key] === "function" ? table[key]() : table[key];
  }
  return { request, calls };
}

test("GitVerse paginates PRs, changed files and reviews with their own parameters", async () => {
  const page = Array.from({ length: 30 }, (_, i) => ({ number: i + 1 }));
  const changes = [{ filename: "src/main.js", patch: "@@ -1 +1 @@\n-old\n+new" }];
  const comments = [{ body: "Comment" }], reviews = [{ state: "APPROVED" }];
  const { request, calls } = api({
    "GET /pulls?state=open&sort=updated&direction=desc&per_page=30&page=2": page,
    "GET /pulls/42/files?per_page=50&page=1": changes,
    "GET /issues/42/comments": comments,
    "GET /pulls/42/reviews?limit=30&page=3": reviews,
  });
  assert.deepEqual(structuredClone(await pulls(request, "open", 2)), { items: page, hasMore: true });
  assert.deepEqual(structuredClone(await files(request, pr, 1)), { items: changes, hasMore: false });
  assert.deepEqual(calls.at(-1), ["GET", "/pulls/42"]);
  assert.deepEqual(structuredClone(await thread(request, pr, 3)),
    { comments, reviews: { items: reviews, hasMore: false }, page: 3 });
  await assert.rejects(pull(assert.fail, 0), /number/);
  await assert.rejects(pull(async () => ({ number: 43 }), 42), /different pull/);
});

test("GitVerse refresh pages through code comments and linked reviews, reusing the first discussion", async () => {
  const reviews = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, state: "COMMENTED" }));
  const reply = { id: 2, in_reply_to_id: 1, body: "Thanks", user: { login: "alex" } };
  const root = { id: 1, body: "Keep this", path: "a.js", line: 12, side: "previous",
    commit_id: head.sha, pull_request_review_id: 1, user: { login: "sam" }, created_at: "2026-10-04T09:00:00Z" };
  const pending = Array.from({ length: 29 }, (_, i) => ({ ...root, id: i + 3, pull_request_review_id: 31 }));
  const { request, calls } = api({
    "GET /issues/42/comments": [{ body: "General" }],
    "GET /issues/42/timeline?per_page=50&page=1": [],
    "GET /pulls/42/reviews?limit=30&page=1": reviews,
    "GET /pulls/42/reviews?limit=30&page=2": [{ id: 31, state: "PENDING" }],
    "GET /pulls/42/comments?per_page=30&page=1": [reply, ...pending],
    "GET /pulls/42/comments?per_page=30&page=2": [reply, root],
  });
  const discussion = await thread(request, pr);
  assert.equal(calls.length, 3);
  assert.deepEqual(structuredClone(await lineComments(request, pr, discussion)), [
    { id: 2, replyTo: 1, body: "Thanks", author: "alex", createdAt: "" },
    { id: 1, body: root.body, path: "a.js", line: 12, side: "LEFT", author: "sam", createdAt: root.created_at },
  ]);
  assert.deepEqual(calls.slice(3), [
    ["GET", "/pulls/42/comments?per_page=30&page=1"],
    ["GET", "/pulls/42/comments?per_page=30&page=2"],
    ["GET", "/pulls/42/reviews?limit=30&page=2"],
  ]);
});

test("GitVerse marks historical anchors and refuses deleted, private and ambiguous coordinates", async () => {
  const item = { path: "app.js", body: "Note", side: "RIGHT", line: 4 };
  const { request } = api({
    "GET /pulls/42/comments?per_page=30&page=1": [
      { ...item, id: 1 }, { ...item, id: 2, line: null, original_line: 14 },
      { ...item, id: 3, original_commit_id: base.sha }, { ...item, id: 4, pull_request_review_id: 7 },
      { ...item, id: 5, deleted: true }, { ...item, id: 6, state: "PENDING" },
      { ...item, id: 7, line: null, position: 12 }, { ...item, id: 8, side: "bad" },
      { ...item, id: 9, line: null, new_position: 9 }, { ...item, id: 10, pending: true },
      { ...item, id: 11, pull_request_review_id: 11 }, { ...item, id: 12, subject_type: "file" },
    ],
    "GET /pulls/42/reviews?limit=30&page=1": [{ id: 7, state: "COMMENTED", stale: true }],
  });
  const rows = await lineComments(request, pr);
  assert.deepEqual(Array.from(rows, c => [c.id, c.line, !!c.outdated]),
    [[1, 4, false], [2, 14, true], [3, 4, true], [4, 4, true], [9, 9, false]]);
});

test("GitVerse distinguishes unavailable code comments, access errors and repeated pages from an empty PR", async () => {
  for (const status of [404, 405, 403]) {
    const error = Object.assign(new Error("Access denied"), { status });
    await assert.rejects(lineComments(async () => { throw error; }, pr),
      status === 403 ? error : new RegExp("unavailable.*" + status));
  }
  const page = Array.from({ length: 30 }, (_, i) => ({ id: i + 1 }));
  await assert.rejects(lineComments(async () => page, pr), /repeated/);
  assert.equal((await lineComments(async () => [], pr)).length, 0);
  await assert.rejects(lineComments(assert.fail, { number: -1 }), /number/);
});

test("GitVerse checks the revision after each API page, even after a local diff was unusable", async () => {
  const snapshot = { ...pr, changed_files: 81 };
  const moved = { ...snapshot, head: { ...head, sha: "c".repeat(40) } };
  const { files } = review(async (_, args) => {
    if (args.includes("merge-base")) return { code: 0, stdout: base.sha };
    assert.ok(args.includes("diff"));
    return { code: 0, stdout: "truncated" };
  });
  for (const page of [1, 2]) {
    const path = "/pulls/42/files?per_page=50&page=" + page;
    let latest = snapshot;
    const { request, calls } = api({
      "GET /pulls/42": () => latest,
      ["GET " + path]: async () => {
        await new Promise(resolve => setImmediate(resolve));
        latest = moved;
        return [{ filename: "app.js" }];
      },
    });
    await assert.rejects(files(request, snapshot, page, { cwd: "/app" }), /changed/);
    assert.deepEqual(calls, [["GET", path], ["GET", "/pulls/42"]]);
  }
});

test("GitVerse diff targets use old numbers on the left and new numbers on the right", () => {
  const patch = "--- a/file\r\n+++ b/file\r\n@@ -8,3 +12,4 @@ fn\r\n context\r\n-old\r\n" +
    "\\ No newline at end of file\n+new\n+\n tail\n@@ -100 +200 @@\n-last\n+end\n";
  assert.deepEqual(structuredClone(diffRows(patch)), [
    { text: "--- a/file" }, { text: "+++ b/file" }, { text: "@@ -8,3 +12,4 @@ fn" },
    { text: " context", old: 8, next: 12, side: "RIGHT", line: 12 },
    { text: "-old", old: 9, next: null, side: "LEFT", line: 9 },
    { text: "\\ No newline at end of file" },
    { text: "+new", old: null, next: 13, side: "RIGHT", line: 13 },
    { text: "+", old: null, next: 14, side: "RIGHT", line: 14 },
    { text: " tail", old: 10, next: 15, side: "RIGHT", line: 15 },
    { text: "@@ -100 +200 @@" },
    { text: "-last", old: 100, next: null, side: "LEFT", line: 100 },
    { text: "+end", old: null, next: 200, side: "RIGHT", line: 200 },
  ]);
  assert.equal(diffRows(null).length, 0);
});

test("Diff pages stop reading at the visible boundary and resume on the correct side of a replacement", () => {
  const first = "@@ -8,150 +12,150 @@\r\n" + " context\r\n".repeat(148) + "-old\r\n";
  const patch = first + "\\ No newline at end of file\n+new\n tail\n@@ -300 +400 @@\n-last\n+end";
  let reads = 0;
  const page = diffRows({
    length: patch.length,
    indexOf(separator, offset) {
      assert.ok(offset < first.length);
      reads++;
      return patch.indexOf(separator, offset);
    },
    slice: (start, end) => patch.slice(start, end),
  }, { limit: 150 });
  assert.equal(reads, 150);
  assert.equal(page.rows.length, 150);
  assert.equal(page.next.offset, first.length);
  assert.deepEqual(structuredClone(page.rows.at(-1)), { text: "-old", old: 156, next: null, side: "LEFT", line: 156 });
  const next = diffRows(patch, { limit: 150, cursor: page.next });
  assert.equal(next.next, null);
  assert.deepEqual(structuredClone(next.rows[1]), { text: "+new", old: null, next: 160, side: "RIGHT", line: 160 });
  assert.deepEqual(structuredClone(next.rows[2]), { text: " tail", old: 157, next: 161, side: "RIGHT", line: 161 });
  assert.equal(next.rows.at(-1).line, 400);
  assert.deepEqual([...page.rows, ...next.rows], [...diffRows(patch)]);
  assert.deepEqual(diffRows(patch, { limit: 150, cursor: page.next }), next);
});

test("Diff page boundaries preserve headers, blank lines and final lines without a phantom page", () => {
  for (const patch of [null, "", "\n", "\n\n", "@@ -1 +1 @@\n-old\n+new", "@@ -1 +1 @@\n-old\n+new\n"]) {
    const expected = diffRows(patch);
    let cursor;
    for (const row of expected) {
      const page = diffRows(patch, { limit: 1, cursor });
      assert.deepEqual([...page.rows], [row]);
      cursor = page.next;
    }
    assert.equal(cursor ?? null, null);
    const full = diffRows(patch, { limit: Math.max(1, expected.length) });
    assert.deepEqual(full.rows, expected);
    assert.equal(full.next, null);
  }
});

test("GitVerse posts discussion comments, inline comments and their replies immediately", async () => {
  const { request, calls } = api({ "POST /issues/42/comments": {}, "POST /pulls/42/comments": {} });
  const path = "src/тест.js";
  await comment(request, pr, "General\n\n**note**");
  await comment(request, pr, "Reply", { reply: 11 });
  await comment(request, pr, "Restore", { path, line: 9, side: "LEFT" });
  await comment(request, pr, "Inline reply", { path, reply: 23 });
  await assert.rejects(comment(request, pr, "\t \n"), /comment/);
  assert.deepEqual(calls, [
    ["GET", "/pulls/42"],
    ["POST", "/issues/42/comments", { body: "General\n\n**note**" }],
    ["GET", "/pulls/42"],
    ["POST", "/issues/42/comments", { body: "Reply", reply_to: 11 }],
    ["GET", "/pulls/42"],
    ["POST", "/pulls/42/comments", { body: "Restore", path, line: 9, side: "LEFT", commit_id: head.sha }],
    ["GET", "/pulls/42"],
    ["POST", "/pulls/42/comments", { body: "Inline reply", in_reply_to: 23 }],
  ]);
});

test("GitVerse approval retries the existing pending draft after submission fails", async () => {
  let attempts = 0;
  const { request, calls } = api({
    "POST /pulls/42/reviews": draft,
    "POST /pulls/42/reviews/15/events": () => {
      if (++attempts === 1) throw new Error("Connection lost");
      return { ...draft, state: "APPROVED" };
    },
  });
  const pending = new Map();
  const approve = () => submitReview(request, pr, "APPROVED", "", pending);
  await assert.rejects(approve(), /Connection lost/);
  assert.equal((await approve()).state, "APPROVED");
  assert.equal(pending.size, 0);
  assert.deepEqual(calls, [
    ["GET", "/pulls/42"],
    ["POST", "/pulls/42/reviews", { event: "PENDING", commit_id: head.sha }],
    ["POST", "/pulls/42/reviews/15/events", { event: "APPROVED" }],
    ["GET", "/pulls/42"],
    ["POST", "/pulls/42/reviews/15/events", { event: "APPROVED" }],
  ]);
});

test("GitVerse never reuses the approval draft from an earlier revision", async () => {
  const pending = new Map();
  const first = api({
    "POST /pulls/42/reviews": draft,
    "POST /pulls/42/reviews/15/events": () => { throw new Error("Offline"); },
  });
  await assert.rejects(submitReview(first.request, pr, "APPROVED", "", pending), /Offline/);
  const updated = { ...pr, head: { ...head, sha: "c".repeat(40) } };
  const next = { ...draft, id: 16, commit_id: updated.head.sha };
  const second = api({
    "GET /pulls/42": updated,
    "POST /pulls/42/reviews": next,
    "POST /pulls/42/reviews/16/events": { ...next, state: "APPROVED" },
  });
  await submitReview(second.request, updated, "APPROVED", "Ready", pending);
  assert.deepEqual(second.calls.slice(-2), [
    ["POST", "/pulls/42/reviews", { event: "PENDING", commit_id: updated.head.sha }],
    ["POST", "/pulls/42/reviews/16/events", { event: "APPROVED", body: "Ready" }],
  ]);
});

test("GitVerse requires feedback when requesting changes and recognizes the review state", async () => {
  const { request, calls } = api({
    "POST /pulls/42/reviews": draft,
    "POST /pulls/42/reviews/15/events": { ...draft, state: "CHANGES_REQUESTED" },
  });
  await assert.rejects(submitReview(assert.fail, pr, "REQUEST_CHANGES", "  ", new Map()), /changes/);
  await submitReview(request, pr, "REQUEST_CHANGES", "Handle null", new Map());
  assert.deepEqual(calls.at(-1), ["POST", "/pulls/42/reviews/15/events",
    { event: "REQUEST_CHANGES", body: "Handle null" }]);
});

test("GitVerse refuses closed PRs and unrelated drafts before submitting a review", async () => {
  const approve = routes => submitReview(api(routes).request, pr, "APPROVED", "", new Map());
  await assert.rejects(approve({ "GET /pulls/42": { ...pr, state: "closed" } }), /closed/);
  for (const invalid of [{ ...draft, commit_id: base.sha }, { ...draft, state: "APPROVED" }, { ...draft, id: -1 }])
    await assert.rejects(approve({ "POST /pulls/42/reviews": invalid }), /pending review/);
});

test("GitVerse discards stale diffs and stops inline comments, reviews and merges on revision changes", async () => {
  for (const latest of [
    { ...pr, head: { ...head, sha: "c".repeat(40) } },
    { ...pr, base: { ...base, sha: "d".repeat(40) } },
    { ...pr, base: { ...base, ref: "main" } },
  ]) {
    const { request } = api({ "GET /pulls/42": latest, "GET /pulls/42/files?per_page=50&page=1": [] });
    await assert.rejects(files(request, pr, 1), /changed/);
    await assert.rejects(comment(request, pr, "General"), /changed/);
    await assert.rejects(comment(request, pr, "Reply", { reply: 9 }), /changed/);
    await assert.rejects(comment(request, pr, "Note", { path: "app", line: 7, side: "RIGHT" }), /changed/);
    await assert.rejects(submitReview(request, pr, "APPROVED", "", new Map()), /changed/);
    await assert.rejects(merge(request, repo, pr, "ssh"), /changed/);
  }
});

test("GitVerse merge excludes forks, conflicts, drafts and protected or moved branches", async () => {
  assert.equal(mergeBlock(pr, info), null);
  for (const change of [{ state: "closed" }, { merged: true }, { draft: true }, { mergeable: false },
    { mergeable: null }, { head: { ...head, repo: { full_name: "fork/app" } } }]) {
    assert.ok(mergeBlock({ ...pr, ...change }, info));
  }
  for (const change of [{ permissions: { push: false } }, { allow_merge_commit: false }])
    assert.ok(mergeBlock(pr, { ...info, ...change }));
  const run = routes => merge(api(routes).request, repo, pr, "ssh");
  await assert.rejects(run({ "GET /pulls/42": { ...pr, draft: true } }), /ready/);
  await assert.rejects(run({ "GET /branches/release%2Fv1": { ...branch, protected: true } }), /protected/);
  await assert.rejects(run({ "GET /branches/release%2Fv1": { ...branch, commit: { sha: head.sha } } }), /changed/);
});

test("GitVerse invokes the local helper for the exact reviewed tips and reports push failures", async () => {
  const commit = "c".repeat(40);
  const { request } = api();
  const calls = [];
  const helper = review(async (...args) => {
    calls.push(structuredClone(args));
    return { code: 0, stdout: commit + "\n" };
  });
  assert.equal(await helper.merge(request, repo, pr, "https"), commit);
  assert.deepEqual(calls, [["python3", ["-I", "/app home/mods/gitverse/merge.py", "org", "app", "42",
    base.ref, base.sha, head.ref, head.sha, "https"], { timeout: 300000 }]]);
  const failed = review(async () => ({ code: 1, stderr: "Push failed.\n" }));
  await assert.rejects(failed.merge(request, repo, pr, "ssh"), /Push failed/);
});
