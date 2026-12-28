import test from "node:test";
import assert from "node:assert/strict";
import { packCard, packFiles, packPull } from "../packages/gitverse/mods/gitverse/cache-data.js";
import { publishedIndex } from "../packages/gitverse/mods/gitverse/published.js";
import { github } from "../packages/gitverse/mods/gitverse/github.js";
import { gitlab } from "../packages/gitverse/mods/gitverse/gitlab.js";
import { bitbucket } from "../packages/gitverse/mods/gitverse/bitbucket.js";
import { bitbucketServer } from "../packages/gitverse/mods/gitverse/bitbucket-server.js";
import { history } from "./gitverse-history-host.mjs";

const from = "a".repeat(40), to = "b".repeat(40), at = "2026-12-28T14:10:00Z";
const repo = { owner: "team", repo: "app" };
const pr = { number: 7, state: "open", head: { ref: "feat/test", sha: to }, base: { ref: "main", sha: from } };
const discussion = { page: 1, comments: [], reviews: { items: [], hasMore: false } };
const card = { pr, ready: true, discussion };
const roundTrip = row => JSON.parse(JSON.stringify(row));

test("A PR without a discussion keeps distinct source and target repositories for the diff", () => {
  const row = { ...pr, base: { ...pr.base, repo: { full_name: "team/app", permissions: { push: true } } },
    head: { ...pr.head, label: "fork:feat/test", repo: { full_name: "fork/app", clone_url: "private" } } };
  const packed = packPull(roundTrip(packPull(row)));
  assert.deepEqual(packed.base.repo, { full_name: "team/app" });
  assert.deepEqual(packed.head.repo, { full_name: "fork/app" });
  assert.equal(packed.head.label, "fork:feat/test");
});

test("Published reviews, updates and inline replies survive a cache round trip without private data", () => {
  const secret = "never-persist-this";
  const user = { login: "ann", email: secret, token: secret };
  const side = { ...pr.head, repo: { full_name: "team/app", ssh_url: secret, permissions: { secret } } };
  const pending = { id: 5, state: "PENDING", body: secret };
  const review = { id: 1, user, commit_id: from, state: "APPROVED", submitted_at: at, comments_count: 2, raw: secret };
  const update = { from, to, author: "ann", force: true, at, commits: [secret] };
  const source = { ready: true, profile: { token: secret }, drafts: [secret],
    pr: { ...pr, head: side, user, title: "Задача", body: "Описание", commits: 3, changed_files: 1,
      mergeable: null, headers: secret, html_url: secret, permissions: { token: secret } },
    discussion: { page: 1, comments: [{ id: 2, body: "comment", user }, { id: 6, body: secret, pull_request_review_id: 5 }],
      reviews: { items: [pending, review], hasMore: true }, updates: [update], pending: [secret] } };
  const rows = [{ id: 20, path: "x", line: 1, side: "RIGHT", author: "ann", body: "Question", token: secret },
    { id: 21, replyTo: 20, author: "bob", body: "Reply" }, { body: secret, draft: true }, { body: secret, deleted: true }];
  const packed = packCard(source, rows);
  assert.ok(!JSON.stringify(packed).includes(secret));
  assert.deepEqual(packCard(roundTrip(packed)), packed);
  assert.equal(packed.pr.body, "Описание");
  assert.equal(packed.pr.commits, 3);
  assert.equal(packed.pr.mergeable, null);
  assert.deepEqual(packed.pr.head.repo, { full_name: "team/app" });
  assert.equal(packed.discussion.reviews.hasMore, true);
  assert.equal(packed.discussion.reviews.items.length, 1);
  assert.equal(packed.discussion.updates[0].force, true);
  assert.equal(packed.discussion.comments.length, 1);
  assert.equal(history.sinceReview(packed.pr, packed.discussion.reviews.items[0]).from, from);
  assert.deepEqual(publishedIndex(packed.comments, []).forFile("x").map(c => c.body), ["Question", "Reply"]);
  assert.equal(packCard(card).comments, undefined);
  assert.deepEqual(packCard(card, []).comments, []);
});

test("Cache rejects incomplete discussions, invalid revisions, malformed positions and partial files", () => {
  for (const bad of [{ ready: false }, { discussion: {} }, { discussion: { ...discussion, historyError: "offline" } },
    { pr: { ...pr, number: 0 } }, { pr: { ...pr, base: { ref: "--help", sha: from } } },
    { pr: { ...pr, head: { ref: "ok", sha: "HEAD~1" } } }, { pr: { ...pr, diff_refs: { head_sha: from } } },
    { comments: [{ id: 1, path: "../x", line: 1, side: "LEFT", body: "note" }] },
    { comments: [{ id: 1, path: "x", line: -1, side: "RIGHT", body: "note" }] }])
    assert.throws(() => packCard({ ...card, ...bad }));
  const file = { filename: "src/a" };
  for (const bad of [null, [file, file], [{ filename: "/root" }], [{ ...file, previous_filename: "../outside" }],
    [{ ...file, patch: {} }], [{ ...file, truncated: true }], Array(5001).fill(file)])
    assert.throws(() => packFiles(bad));
});

test("Cache preserves renames, binary files and empty comparisons without provider URLs", () => {
  const files = [{ filename: "dir/новый", previous_filename: "old", status: "renamed",
    additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-old\n+new" }, { filename: "logo.png", status: "added" }];
  const packed = packFiles(files.map(file => ({ ...file, raw_url: "signed link", token: "secret" })));
  assert.deepEqual(packFiles(roundTrip(packed)), files);
  assert.deepEqual(packFiles([]), []);
});

test("Provider discussions exclude drafts before normalization and keep reply destinations", async () => {
  const responses = (...items) => async () => items.shift();
  const gh = github(responses([], [{ id: 3, pull_request_review_id: 4, body: "draft" }],
    [{ id: 4, state: "PENDING" }]), repo);
  const refs = { base_sha: from, start_sha: from, head_sha: to };
  const gl = gitlab(responses({ iid: 7, source_branch: "feat/test", target_branch: "main", state: "opened",
    diff_refs: refs, changes_count: "1000+" }, [{ id: "thread", notes: [
      { type: "DraftNote", body: "draft" }, { body: "comment" }] }], {}, []), repo);
  const ref = (name, hash) => ({ branch: { name }, commit: { hash: hash.slice(0, 12) } });
  const bb = bitbucket(responses({ id: 7, state: "OPEN", source: ref("feat/test", to), destination: ref("main", from) },
    { values: [{ id: 2, draft: true, content: { raw: "draft" } }] }, {}), repo);
  const dc = bitbucketServer(responses({ id: 7, state: "OPEN", version: 0,
    fromRef: { id: "refs/heads/feat/test", latestCommit: to }, toRef: { id: "refs/heads/main", latestCommit: from } },
    { values: [{ comment: { id: 2, pending: true, text: "draft" } },
      { comment: { id: 1, text: "old" } }, { commentAction: "DELETED", comment: { id: 1 } }], isLastPage: true },
    { participants: [] }), repo);
  for (const provider of [gh, gl, bb, dc]) {
    const row = provider === gh ? pr : await provider.pull(7);
    const thread = await provider.thread(row);
    assert.deepEqual(thread.comments.map(c => c.body), provider === gl ? ["comment"] : []);
    const packed = packCard({ pr: row, discussion: thread, ready: true });
    assert.deepEqual(packCard(roundTrip(packed)), packed);
    assert.deepEqual(packed.discussion.reviews.items, []);
    if (provider === gl) {
      assert.deepEqual(packed.pr.diff_refs, refs);
      assert.equal(packed.pr.changed_files, "1000+");
      assert.equal(packed.discussion.comments[0].id, "thread");
    }
    if (provider === dc) assert.equal(packed.pr.version, 0);
  }
});
