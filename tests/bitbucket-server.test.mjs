import test from "node:test";
import assert from "node:assert/strict";
import { bitbucketServer } from "../packages/gitverse/mods/gitverse/bitbucket-server.js";

const project = { owner: "PRJ", repo: "web", username: "reviewer" };
const repo = { slug: "web", project: { key: "PRJ" }, defaultBranch: "main" };
const root = "/api/1.0/projects/PRJ/repos/web";
const utils = "/branch-utils/1.0/projects/PRJ/repos/web/branches";
const pulls = root + "/pull-requests", path = pulls + "/7";
const topic = { displayId: "feat/ui", latestCommit: "a".repeat(40), repository: repo };
const request = { id: 7, version: 0, state: "OPEN", title: "UI", description: "A change",
  author: { user: { name: "author" } }, updatedDate: 1704067200000,
  fromRef: topic, toRef: { id: "refs/heads/main", latestCommit: "b".repeat(40), repository: repo } };
const pr = { number: 7, version: 0, head: { sha: topic.latestCommit } };
const page = (...values) => ({ values, isLastPage: true });

function fixture(...responses) {
  const calls = [];
  const http = async (...args) => {
    calls.push(args);
    assert.ok(responses.length, "Unexpected request " + args[1]);
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result;
  };
  return { api: bitbucketServer(http, project), calls, http };
}

test("Data Center fetches repository defaults and PR revisions under the configured REST root", async () => {
  const { api, calls, http } = fixture(repo, request, { ...request, id: 8 },
    { project: { key: "~user" }, slug: "web" }, { id: "refs/heads/release/v2" });
  assert.deepEqual(await api.info(), { full_name: "PRJ/web", default_branch: "main" });
  assert.deepEqual(await api.pull(7), {
    number: 7, version: 0, title: "UI", body: "A change", state: "open", draft: false, merged: false,
    user: { login: "author" }, updated_at: "2024-01-01T00:00:00.000Z",
    head: { ref: "feat/ui", sha: topic.latestCommit, repo: { full_name: "PRJ/web" } },
    base: { ref: "main", sha: request.toRef.latestCommit, repo: { full_name: "PRJ/web" } },
  });
  await assert.rejects(api.pull(7), /different/);
  const personal = bitbucketServer(http, { ...project, owner: "~user" });
  assert.equal((await personal.info()).default_branch, "release/v2");
  assert.deepEqual(calls, [["GET", root], ["GET", path], ["GET", path],
    ["GET", "/api/1.0/projects/~user/repos/web"], ["GET", "/api/1.0/projects/~user/repos/web/default-branch"]]);
});

test("Data Center follows supplied page cursors and combines merged and declined PRs", async () => {
  const { api, calls } = fixture({ values: [request], isLastPage: false, nextPageStart: 9 }, page(),
    page({ ...request, state: "MERGED" }), page({ ...request, id: 8, state: "DECLINED" }));
  assert.equal((await api.pulls("open", 1)).hasMore, true);
  assert.equal((await api.pulls("open", 2)).hasMore, false);
  assert.equal(calls[1][1], pulls + "?state=OPEN&start=9&limit=30");
  assert.deepEqual((await api.pulls("closed")).items.map(p => [p.number, p.state, p.merged]),
    [[7, "closed", true], [8, "closed", false]]);
});

test("Data Center renders JSON hunks and sends the correct inline anchors for moved files", async () => {
  const hunk = { sourceLine: 12, sourceSpan: 2, destinationLine: 14, destinationSpan: 2,
    segments: ["CONTEXT", "REMOVED", "ADDED"].map(type => ({ type, lines: [{ line: type }] })) };
  const diff = { source: { toString: "old file" }, destination: { components: ["src", "новый"] }, hunks: [hunk] };
  const { api, calls } = fixture({ diffs: [diff] }, {}, {}, {}, { diffs: [diff], truncated: true });
  const file = (await api.files(pr)).items[0];
  assert.equal(file.patch, "@@ -12,2 +14,2 @@\n CONTEXT\n-REMOVED\n+ADDED");
  assert.deepEqual([file.additions, file.deletions, file.status], [1, 1, "renamed"]);
  for (const [old, next, lineType] of [[12, 14, "CONTEXT"], [13, null, "REMOVED"], [null, 15, "ADDED"]]) {
    await api.comment(pr, "Note", { path: file.filename, previousPath: file.previous_filename,
      old, next, side: next == null ? "LEFT" : "RIGHT", line: next ?? old });
    assert.deepEqual(calls.at(-1), ["POST", path + "/comments", { text: "Note", anchor: {
      diffType: "EFFECTIVE", srcPath: "old file", path: "src/новый", line: next ?? old,
      fileType: next == null ? "FROM" : "TO", lineType,
    } }]);
  }
  await assert.rejects(api.files(pr), /truncated/);
});

test("Data Center includes nested replies and current review status even without a review activity", async () => {
  const reply = { id: 2, text: "Reply" };
  const reviewer = { user: { name: "reviewer" }, status: "NEEDS_WORK", lastReviewedCommit: "c".repeat(40) };
  const { api, calls } = fixture(page(
    { action: "COMMENTED", comment: { id: 1, text: "Question", comments: [reply] }, commentAnchor: { path: "ui.js" } },
    { action: "COMMENTED", comment: reply }, { action: "APPROVED", user: reviewer.user }),
    { ...request, participants: [reviewer], reviewers: [reviewer] }, {});
  const thread = await api.thread(pr);
  assert.deepEqual(thread.comments.map(c => c.body), ["Question", "Reply"]);
  assert.equal(thread.comments[0].path, "ui.js");
  assert.equal(thread.comments[1].reply_to, 1);
  assert.deepEqual(thread.reviews.items, [{ user: { login: "reviewer" }, state: "CHANGES_REQUESTED", stale: true }]);
  await api.comment(pr, "Answer", { reply: 1, path: "ui.js" });
  assert.deepEqual(calls.at(-1), ["POST", path + "/comments", { text: "Answer", parent: { id: 1 } }]);
});

test("Data Center reads anchor sides, inherits nested reply positions and resumes the opaque activity cursor", async () => {
  const note = { id: 4, text: "Question", author: { name: "ann" }, createdDate: 1704067200000 };
  const reply = { ...note, id: 5, text: "Reply" };
  const parent = { comment: { ...note, comments: [reply] }, commentAnchor: {
    path: { components: ["dir", "app"] }, fileType: "FROM", lineType: "CONTEXT", line: 14,
  } };
  const { api, calls } = fixture(
    { values: [{ comment: reply }], nextPageStart: 19, isLastPage: false }, request,
    page(parent, parent, { comment: { ...note, id: 6, anchor: { path: "other", fileType: "TO", line: 2 } } }),
  );
  const discussion = await api.thread(pr);
  const before = structuredClone(discussion);
  const lines = await api.lineComments(pr, discussion);
  const text = { author: "ann", createdAt: "2024-01-01T00:00:00.000Z", body: "Question" };
  assert.deepEqual(lines, [
    { ...text, id: 4, path: "dir/app", line: 14, side: "LEFT" },
    { ...text, id: 5, path: "dir/app", line: 14, side: "LEFT", replyTo: 4, body: "Reply" },
    { ...text, id: 6, path: "other", line: 2, side: "RIGHT" },
  ]);
  assert.deepEqual(discussion, before);
  assert.deepEqual(calls.slice(2), [["GET", path + "/activities?start=19&limit=30"]]);
});

test("Data Center excludes removed, pending, orphaned and unrelated diff activity", async () => {
  const anchor = { path: "file", line: 3, fileType: "TO" };
  const { api, calls } = fixture(page(
    { comment: { id: 1, text: "Removed" }, commentAnchor: anchor }, { commentAction: "DELETED", comment: { id: 1 } },
    { comment: { id: 2, text: "Pending", state: "PENDING" }, commentAnchor: anchor },
    ...[{ orphaned: true }, { diffType: "RANGE" }, { toHash: "old" }, { line: null }].map((changes, i) =>
      ({ comment: { id: 3 + i, text: "Stale", comments: [{ id: 10 + i, text: "Reply" }] }, commentAnchor: { ...anchor, ...changes } })),
  ));
  assert.deepEqual(await api.lineComments(pr), []);
  assert.deepEqual(calls, [["GET", path + "/activities?start=0&limit=30"]]);
});

test("Data Center reviews update only the authenticated participant and preserve partial success", async () => {
  const { api, calls, http } = fixture({}, { author: { slug: "user" } }, {}, {}, new Error("Denied"), {});
  await api.submitReview(pr, "APPROVED", "");
  await api.submitReview(pr, "REQUEST_CHANGES", "Add tests");
  assert.deepEqual(calls, [
    ["PUT", path + "/participants/reviewer", { status: "APPROVED", lastReviewedCommit: topic.latestCommit }],
    ["POST", path + "/comments", { text: "Add tests" }],
    ["PUT", path + "/participants/user", { status: "NEEDS_WORK", lastReviewedCommit: topic.latestCommit }],
  ]);
  const result = await api.submitReview(pr, "APPROVED", "Looks good");
  assert.match(result.message, /Comment posted.*Denied/);
  await bitbucketServer(http, { ...project, username: "" }).submitReview(pr, "APPROVED", "");
  assert.deepEqual(calls.at(-1), ["POST", path + "/approve"]);
  await assert.rejects(api.submitReview(pr, "REQUEST_CHANGES", " "), /Describe/);
});

test("Data Center merges with the reviewed version and creates same-repository PRs", async () => {
  const { api, calls } = fixture({ state: "MERGED" }, request);
  assert.deepEqual(await api.merge(pr), { merged: true });
  assert.deepEqual(calls[0], ["POST", path + "/merge?version=0", { version: 0 }]);
  assert.equal((await api.createPull("feat/ui", "main", "UI")).number, 7);
  const repository = { project: { key: "PRJ" }, slug: "web" };
  assert.deepEqual(calls[1], ["POST", pulls, { title: "UI", fromRef: { id: "refs/heads/feat/ui", repository },
    toRef: { id: "refs/heads/main", repository } }]);
  await assert.rejects(api.merge({ ...pr, version: undefined }), /version/);
});

test("Data Center matches the exact branch and pins both branch operations to a commit", async () => {
  const { api, calls } = fixture(page({ ...topic, displayId: "feat/ui2" }, topic), {}, null);
  const selected = await api.getBranch("feat/ui");
  assert.equal(selected.name, "feat/ui");
  await api.createBranch("new/topic", selected);
  await api.deleteBranch(selected);
  assert.deepEqual(calls, [
    ["GET", root + "/branches?boostMatches=true&filterText=feat%2Fui&start=0&limit=50"],
    ["POST", utils, { name: "new/topic", startPoint: topic.latestCommit }],
    ["DELETE", utils, { name: "refs/heads/feat/ui", endPoint: topic.latestCommit, dryRun: false }],
  ]);
});

test("Data Center exposes real source updates and reuses activity pagination during Refresh", async () => {
  const a = "a".repeat(40), b = "b".repeat(40), c = "c".repeat(40);
  const change = { action: "RESCOPED", user: { displayName: "Reviewer" }, createdDate: 1704067200000,
    previousFromHash: b, fromHash: a, added: { total: 1 }, removed: { total: 5 } };
  const { api, calls } = fixture({ values: [change, { ...change, previousFromHash: a },
    { ...change, previousFromHash: "not-a-commit" }], isLastPage: false, nextPageStart: 7 }, request,
    page({ ...change, previousFromHash: c, fromHash: b, createdDate: 1704067100000 }));
  const discussion = await api.thread(pr);
  assert.deepEqual(discussion.updates, [{ from: b, to: a, at: "2024-01-01T00:00:00.000Z",
    added: 1, removed: 5, author: "Reviewer" }]);
  assert.deepEqual(await api.lineComments(pr, discussion), []);
  assert.equal(discussion.updates.length, 2);
  assert.equal(discussion.updates[1].from, c);
  assert.deepEqual(calls.slice(2), [["GET", path + "/activities?start=7&limit=30"]]);
});

test("Data Center fallback compares two precise endpoints and distinguishes no changes from a bad diff", async () => {
  const from = "c".repeat(40), to = "a".repeat(40);
  const { api, calls } = fixture({ diffs: [], fromHash: from, toHash: to },
    { diffs: [], fromHash: to }, { diffs: [], truncated: true }, {});
  assert.deepEqual(await api.compareCommits(from, to), []);
  assert.deepEqual(calls[0], ["GET", root + "/diff?since=" + from + "&until=" + to]);
  await assert.rejects(api.compareCommits(from, to), /different/);
  await assert.rejects(api.compareCommits(from, to), /truncated/);
  await assert.rejects(api.compareCommits(from, to), /different/);
  await assert.rejects(api.compareCommits("tag?query", to), /Invalid/);
  assert.equal(calls.length, 4);
});

test("Bitbucket commit fallback follows the saved range and server page cursor", async () => {
  const head = "a".repeat(40), parent = "b".repeat(40), base = "c".repeat(40);
  const first = { id: head, parents: [{id:parent}], author: { name: "dev" }, authorTimestamp: 1704067200000, message: "test" };
  const { api, calls } = fixture({ values: [first], isLastPage: false, nextPageStart: 17 },
    page({ ...first, id: parent, parents: [{id:base}] }), page({ ...first, parents: undefined }));
  const pr = { head: { sha: head }, base: { sha: base } };
  const rows = await api.prCommits(pr);
  assert.deepEqual(rows.map(c => c.sha), [head, parent]);
  assert.deepEqual(rows[0], { sha: head, parents: [parent], author: "dev", date: "2024-01-01T00:00:00.000Z", message: "test" });
  assert.deepEqual(calls[1], ["GET", root + "/commits?since=" + base + "&until=" + head + "&start=17&limit=100"]);
  await assert.rejects(api.prCommits(pr), /Incomplete/);
});
