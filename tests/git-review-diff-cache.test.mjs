import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const { revision } = functionsFrom(new URL("review.js", dir), {}, ["revision"]);
const ctx = { space: "one", cwd: "/project", on: null };
const repo = { remote: "origin", owner: "team", repo: "project", profile: { kind: "gitverse", slot: "account" } };
const base = "a".repeat(40), head = "b".repeat(40);
const pr = { number: 8, head: { sha: head }, base: { sha: base }, changed_files: 1 };
const items = [{ filename: "a.js", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new\n" }];
const update = { kind: "update", from: base, to: head };
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(api, options = {}) {
  const workspace = functionsFrom(new URL("workspace.js", dir), {
    revision, shared: () => 1, cachedPatch() {}, provider: () => api, updatesFor: (_, __, discussion) => discussion?.updates ?? [],
    compareCommits: assert.fail, credential: assert.fail, ...options,
  }, ["reviewProvider", "comparisonFiles", "reviewCommits"]);
  return { ...workspace, request: workspace.reviewProvider(ctx, repo, "test") };
}

test("Picker and editor share reads only for the same page, account, project and revision", async () => {
  let generation = 1, calls = 0;
  const { request, reviewProvider } = setup({ async files() { calls++; await tick(); return { items }; } },
    { shared: () => generation });
  const first = request.files(pr, 1, ctx);
  const other = reviewProvider(ctx, repo, "test");
  assert.equal(await first, await other.files(pr, 1, ctx));
  assert.equal(calls, 1);
  await other.files(pr, 2, ctx);
  await other.files({ ...pr, diff_refs: { base_sha: "d".repeat(40) } }, 1, ctx);
  await other.files({ ...pr, head: { sha: "c".repeat(40) } }, 1, ctx);
  await other.files(pr, 1, { ...ctx, on: "box" });
  await reviewProvider(ctx, { ...repo, remote: undefined }, "test").files(pr, 1, ctx);
  assert.equal(calls, 6);
  const loading = other.files(pr, 3, ctx);
  generation++;
  await assert.rejects(loading, /accounts changed/);
  await reviewProvider(ctx, repo, "new").files(pr, 1, ctx);
  assert.equal(calls, 8);
});

test("Previews reuse only existing local objects and missing objects retry on explicit selection", async () => {
  let local = 0, api = 0, fetches = 0;
  const { request, comparisonFiles, reviewProvider } = setup({
    async localFiles() { local++; await tick(); return null; },
    async files() { api++; return { items }; },
  }, {
    async compareCommits(_, from, to, fetch) {
      assert.equal(from, base);
      await tick();
      if (!fetch) throw new Error("missing");
      await fetch([from]);
      return items;
    },
    async fetchReviewObjects() { fetches++; },
  });
  assert.equal(reviewProvider({ ...ctx, on: "remote" }, repo, "test").prepareDiff, undefined);
  const discussion = { updates: [update] };
  const preview = request.prepareDiff(pr, discussion);
  assert.deepEqual([local, api, fetches], [1, 0, 0]);
  const read = () => comparisonFiles(ctx, repo, pr, update, discussion);
  const [, result] = await Promise.all([preview, read(), read(), request.files(pr, 1, ctx), request.files(pr, 1, ctx)]);
  assert.equal(result.files[0].filename, "a.js");
  await read();
  await request.files(pr, 1, ctx);
  assert.deepEqual([local, api, fetches], [1, 1, 1]);
});

test("Range reuse keeps comparison labels distinct, including empty updates, and always checks membership", async () => {
  let calls = 0, logs = 0;
  const { request, comparisonFiles, reviewCommits } = setup({
    localFiles: async () => items, files: assert.fail,
  }, {
    async prCommits() { logs++; return [{ sha: head, parents: [base] }]; },
    async compareCommits() { calls++; return []; },
  });
  const updates = [update, ...["c", "d", "e"].map(char => ({ ...update, from: char.repeat(40) }))];
  const read = spec => comparisonFiles(ctx, repo, pr, spec, { updates });
  await request.prepareDiff(pr, { updates });
  assert.equal((await request.files(pr, 1, ctx)).items, items);
  for (const spec of updates) assert.equal((await read(spec)).files.length, 0);
  assert.equal((await read(update)).comparison.label, "aaaaaaaa → bbbbbbbb");
  const [commit] = await Promise.all([read({ kind: "commit", sha: head }), reviewCommits(ctx, repo, pr)]);
  assert.equal(commit.comparison.label, "Commit bbbbbbbb");
  assert.equal(logs, 1);
  assert.equal(calls, 4);
  await assert.rejects(comparisonFiles(ctx, repo, pr, update, { updates: [] }), /no longer available/);
});

test("Errors, invalid paths and oversized results do not poison the cache, and recent entries survive eviction", async () => {
  const reads = [];
  const { request } = setup({ async files(_, page) {
    reads.push(page);
    if (reads.length === 1) throw new Error("offline");
    if (reads.length === 2) return { items: [{ filename: "../bad" }] };
    if (reads.length === 3) return { items: [{ filename: "large", patch: "x".repeat(12000001) }] };
    return { items };
  } });
  const load = page => request.files(pr, page, ctx);
  await assert.rejects(load(1), /offline/);
  await load(1);
  await load(1);
  for (let page = 1; page <= 32; page++) await load(page);
  assert.equal(reads.length, 35);
  await load(1);
  await load(33);
  await load(1);
  await load(2);
  assert.deepEqual(reads.slice(-2), [33, 2]);
});
