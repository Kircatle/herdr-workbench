import test from "node:test";
import assert from "node:assert/strict";
import { gitlab } from "../packages/gitverse/mods/gitverse/gitlab.js";
const repo = { owner: "team/platform", repo: "site" };
const project = "/projects/team%2Fplatform%2Fsite";
const mrs = project + "/merge_requests", mr = mrs + "/17", branches = project + "/repository/branches";
const refs = { base_sha: "a".repeat(40), start_sha: "b".repeat(40), head_sha: "c".repeat(40) };
const author = { id: 3, username: "kira", name: "Kira" };
const raw = { id: 312, iid: 17, title: "Navigation", description: "Test this", author,
  source_branch: "fix/nav", target_branch: "main", state: "opened", diff_refs: refs, sha: refs.head_sha };
const pr = { number: 17, diff_refs: refs, head: { sha: refs.head_sha } };

function mock(responses) {
  const calls = [];
  const gl = gitlab(async (...args) => {
    calls.push(structuredClone(args));
    const key = args[0] + " " + args[1];
    assert.ok(Object.hasOwn(responses, key), key);
    const result = responses[key];
    if (result instanceof Error) throw result;
    return result;
  }, repo);
  return { gl, calls };
}

test("GitLab encodes nested namespaces, uses project IIDs and distinguishes merged from closed", async () => {
  const { gl } = mock({
    ["GET " + project]: { path_with_namespace: "team/platform/site", default_branch: "main" },
    ["GET " + mrs + "?state=opened&order_by=updated_at&sort=desc&per_page=30&page=2"]: Array(30).fill(raw),
    ["GET " + mrs + "?state=merged&order_by=updated_at&sort=desc&per_page=30&page=1"]: [{ ...raw, state: "merged" }],
    ["GET " + mr]: raw,
  });
  assert.deepEqual(structuredClone(await gl.info()), { full_name: "team/platform/site", default_branch: "main" });
  assert.equal((await gl.pulls("open", 2)).hasMore, true);
  assert.equal((await gl.pulls("merged")).items[0].merged, true);
  const item = await gl.pull(17);
  assert.equal(item.number, 17);
  assert.equal(item.user.login, "kira");
  assert.equal(item.state, "open");
  assert.equal(item.base.sha, refs.start_sha);
  assert.equal(item.head.sha, refs.head_sha);
  await assert.rejects(gl.pull("../17"), /number/);
});

test("GitLab anchors renamed files, removed lines, added lines and offset context to the exact diff", async () => {
  const diff = "--- a/old\n+++ b/new\n@@ -8 +12 @@\n-old\n+new\n tail";
  const { gl, calls } = mock({
    ["GET " + mr + "/diffs?unidiff=true&per_page=50&page=1"]:
      [{ old_path: "old", new_path: "new", renamed_file: true, diff }],
    ["POST " + mr + "/discussions"]: {},
  });
  const file = (await gl.files(pr)).items[0];
  assert.deepEqual(structuredClone(file), { filename: "new", previous_filename: "old", status: "renamed",
    patch: diff, additions: 1, deletions: 1 });
  const target = { path: file.filename, previousPath: file.previous_filename };
  const pos = { position_type: "text", ...refs, old_path: "old", new_path: "new" };
  await gl.comment(pr, "restore", { ...target, side: "LEFT", line: 8 });
  await gl.comment(pr, "remove", { ...target, side: "RIGHT", line: 12, old: null });
  await gl.comment(pr, "retain", { ...target, side: "RIGHT", line: 13, old: 9 });
  assert.deepEqual(calls.slice(1).map(c => c[2]), [
    { body: "restore", position: { ...pos, old_line: 8 } },
    { body: "remove", position: { ...pos, new_line: 12 } },
    { body: "retain", position: { ...pos, old_line: 9, new_line: 13 } },
  ]);
  await assert.rejects(gl.comment({ ...pr, diff_refs: null }, "no anchor", target), /prepared/);
});

test("GitLab combines notes and reviews, excludes system notes and replies by discussion ID", async () => {
  const { gl, calls } = mock({
    ["GET " + mr + "/discussions?per_page=50&page=1"]: [{ id: "abc", notes: [
      { id: 54, author, body: "Please fix", position: { new_path: "main.js", new_line: 15 } },
      { id: 55, system: true }, { id: 56, author, body: "Done" },
    ] }],
    ["GET " + mr + "/approvals"]: { approved_by: [{ user: author }] },
    ["GET " + mr + "/reviewers"]: [{ state: "requested_changes", user: { username: "max" } }],
    ["POST " + mr + "/discussions/abc/notes"]: {}, ["POST " + mr + "/notes"]: {},
  });
  const { comments, reviews } = await gl.thread(pr);
  assert.equal(comments.length, 2);
  assert.equal(comments[1].line, 15);
  assert.deepEqual(Array.from(reviews.items, item => item.state), ["APPROVED", "CHANGES_REQUESTED"]);
  await gl.comment(pr, "reply", { reply: comments[1].id, path: comments[1].path });
  await gl.comment(pr, "general");
  assert.deepEqual(calls.slice(-2), [["POST", mr + "/discussions/abc/notes", { body: "reply" }],
    ["POST", mr + "/notes", { body: "general" }]]);
});

test("GitLab reads both context coordinates, deletion lines and note IDs without changing reply destinations", async () => {
  const pos = { ...refs, position_type: "text", old_path: "old", new_path: "new", new_line: 10, old_line: 8 };
  const first = { id: "thread", notes: [
    { id: 10, author, body: "Question", position: pos, created_at: "2026-06-01T00:00:00Z" },
    { id: 11, author, body: "Reply" }, { id: 12, system: true, body: "System" },
  ] };
  const { gl, calls } = mock({
    ["GET " + mr + "/discussions?per_page=50&page=1"]: Array(50).fill(first),
    ["GET " + mr + "/approvals"]: {}, ["GET " + mr + "/reviewers"]: [],
    ["GET " + mr + "/discussions?per_page=50&page=2"]: [first,
      { id: "removed", notes: [{ id: 14, author, body: "Deleted", position: { ...pos, new_line: null } }] }],
  });
  const discussion = await gl.thread(pr);
  const before = structuredClone(discussion);
  const lines = structuredClone(await gl.lineComments(pr, discussion));
  assert.deepEqual(lines, [
    { id: 10, path: "new", line: 10, side: "RIGHT", old: 8, next: 10, body: "Question", author: "kira", createdAt: "2026-06-01T00:00:00Z" },
    { id: 11, replyTo: 10, path: "new", line: 10, side: "RIGHT", old: 8, next: 10, body: "Reply", author: "kira", createdAt: "" },
    { id: 14, path: "new", line: 8, side: "LEFT", old: 8, body: "Deleted", author: "kira", createdAt: "" },
  ]);
  assert.deepEqual(structuredClone(discussion), before);
  assert.equal(discussion.comments[1].id, "thread");
  assert.deepEqual(calls.slice(3), [["GET", mr + "/discussions?per_page=50&page=2"]]);
});

test("GitLab skips drafts, general notes and positions from another diff without reading approvals", async () => {
  const pos = { ...refs, position_type: "text", new_path: "src", new_line: 7 };
  const invalid = [{ position: null }, { pending: true }, { deleted: true }, { draft: true }, { outdated: true },
    ...["head_sha", "start_sha", "base_sha"].map(field => ({ position: { ...pos, [field]: "old" } })),
    { position: { ...pos, position_type: "file" } }];
  const { gl, calls } = mock({
    ["GET " + mr + "/discussions?per_page=50&page=1"]: invalid.map((fields, i) =>
      ({ notes: [{ id: i + 1, author, body: "Invalid", position: pos, ...fields }] })),
  });
  assert.deepEqual(structuredClone(await gl.lineComments(pr)), []);
  assert.equal(calls.length, 1);
});

test("GitLab approves and merges only the reviewed SHA and reports a secondary note failure", async () => {
  const { gl, calls } = mock({
    ["POST " + mr + "/approve"]: {}, ["POST " + mr + "/notes"]: new Error("Lost connection"),
    ["PUT " + mr + "/merge"]: { state: "merged" },
  });
  assert.match((await gl.submitReview(pr, "APPROVED", "looks good")).message, /Approved/);
  assert.equal((await gl.merge(pr)).merged, true);
  await assert.rejects(gl.merge({ ...pr, head: { sha: refs.base_sha } }), /updating/);
  assert.deepEqual(calls, [["POST", mr + "/approve", { sha: refs.head_sha }],
    ["POST", mr + "/notes", { body: "looks good" }],
    ["PUT", mr + "/merge", { sha: refs.head_sha, should_remove_source_branch: false }]]);
});

test("GitLab requests changes without publishing unrelated drafts or claiming unconfirmed statuses", async () => {
  const responses = {
    "GET /version": { version: "19.6.1-ee" }, "GET /user": author,
    ["GET " + mr + "/draft_notes?per_page=1"]: [{ id: 18 }],
    ["POST " + mr + "/draft_notes/bulk_publish"]: null,
    ["GET " + mr + "/reviewers"]: [{ user: author, state: "reviewed" }],
  };
  const { gl, calls } = mock(responses);
  const submit = () => gl.submitReview(pr, "REQUEST_CHANGES", "Handle errors");
  await assert.rejects(submit(), /19.7/);
  responses["GET /version"] = { version: "19.7.1-ee" };
  await assert.rejects(submit(), /pending review/);
  assert.equal(calls.some(c => c[0] === "POST"), false);
  responses["GET " + mr + "/draft_notes?per_page=1"] = [];
  assert.match((await submit()).message, /did not confirm/);
  assert.deepEqual(calls.at(-2), ["POST", mr + "/draft_notes/bulk_publish",
    { ids: [], reviewer_state: "requested_changes", note: "Handle errors" }]);
  responses["GET " + mr + "/reviewers"][0].state = "requested_changes";
  assert.equal((await submit()).state, "CHANGES_REQUESTED");
});

test("GitLab branch operations use escaped names and create from the selected commit", async () => {
  const rawBranch = { name: "fix/nav", commit: { id: refs.head_sha }, protected: false };
  const { gl, calls } = mock({
    ["GET " + branches + "?search=fix%2F&per_page=50&page=1"]: [rawBranch],
    ["GET " + branches + "/fix%2Fnav"]: rawBranch, ["DELETE " + branches + "/fix%2Fnav"]: null,
    ["POST " + branches]: {}, ["POST " + mrs]: raw,
  });
  const branch = (await gl.listBranches(1, "fix/")).items[0];
  assert.equal(branch.protected, false);
  assert.deepEqual(await gl.getBranch("fix/nav"), branch);
  await gl.createBranch("test", branch);
  assert.equal((await gl.createPull(branch.name, "main", "Navigation")).number, 17);
  await gl.deleteBranch(branch);
  assert.deepEqual(calls.slice(-3), [["POST", branches, { branch: "test", ref: refs.head_sha }],
    ["POST", mrs, { source_branch: "fix/nav", target_branch: "main", title: "Navigation" }],
    ["DELETE", branches + "/fix%2Fnav"]]);
});
