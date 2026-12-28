import test from "node:test";
import assert from "node:assert/strict";
import * as packing from "../packages/gitverse/mods/gitverse/cache-data.js";
import { functionsFrom, events } from "./mod-view.mjs";
import { refreshHost } from "./review-refresh-host.mjs";

const moduleOf = name => new URL("../packages/gitverse/mods/gitverse/" + name + ".js", import.meta.url);
const { revision } = functionsFrom(moduleOf("review"), {}, ["revision"]);
const profile = { kind: "github", site: "https://github.com", api: "https://api.github.com", slot: "github-01" };
const repo = { owner: "acme", repo: "demo", profile, remote: "origin" };
const ctx = { space: 1, cwd: "/one", on: null };
const owner = { id: '["",1]', on: null, cwd: ctx.cwd, repo };
const discussion = { comments: [{ body: "published", id: 1 }], reviews: { items: [], hasMore: false }, page: 1 };
const make = number => ({ number, updated_at: "2026-11-29", state: "open", changed_files: 1,
  base: { ref: "main", sha: "a".repeat(40) }, head: { ref: "topic", sha: "b".repeat(40) } });
const files = [{ filename: "src/code", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new" }];

function fixture() {
  const store = new Map(), reads = [], writes = [];
  const model = { owners: [owner], generation: 1 };
  async function storeCache(action, { key, slot, version, versions, data }) {
    const id = JSON.stringify([slot, key]);
    if (action === "prune") { model.pruned = true; return; }
    const entry = store.get(id) ?? { files: new Map() };
    if (action === "save") {
      for (const k of entry.files.keys()) if (!versions.includes(k)) entry.files.delete(k);
      entry.data = structuredClone(data);
      store.set(id, entry);
    }
    if (action === "put") {
      writes.push(data);
      entry.files.set(version, structuredClone(data));
      return true;
    }
    if (action === "patch") return entry.files.get(version);
    return entry.data && { data: entry.data, patches: [...entry.files.keys()] };
  }
  const host = {
    ...packing, revision, storeCache, cacheOwners: () => ({ owners: model.owners, live: [], ready: [""] }),
    shared: name => name === "git-accounts.changed" ? model.generation : model.originVersion,
    setShared() {}, readAccounts: async () => ({ saved: [profile] }), machines: () => [], spaces: () => [],
    resolveRemote: () => repo, savePage: async () => {},
  };
  const restart = () => functionsFrom(moduleOf("review-cache"), { ...host },
    ["restoreOpenPage", "preloadReviews", "cachedPatch", "watchReviewCache"]);
  function job(pulls) {
    const open = new Map(pulls.map(row => [row.number, row]));
    const cards = new Map(pulls.map(pr => [pr.number, { pr, discussion, ready: true }]));
    return { data: { repo, cards, updatedAt: 1234 }, open, valid: () => true, saved: [profile],
      pages: new Map([[1, { items: pulls, hasMore: false }]]), comments: () => [],
      async load(pr) { reads.push(pr.number); return files; } };
  }
  return { host, store, reads, writes, model, restart, job };
}

test("Refresh on Closed preloads every Open page and restores an unvisited PR offline in a new session", async () => {
  const { host, store, restart } = fixture();
  const pulls = Array.from({ length: 10 }, (_, i) => make(i + 1));
  const closed = { ...make(42), state: "closed" }, seen = [];
  const list = { items: [closed], hasMore: false };
  const state = { repo, info: { full_name: "acme/demo" }, mode: "pulls", filter: "closed", list, page: 1, pr: closed };
  const api = {
    pulls(filter, page) {
      assert.equal(filter, "open");
      return { items: [pulls[page - 1]], hasMore: page < pulls.length };
    },
    pull: n => n === 42 ? closed : pulls[n - 1],
    thread: () => discussion,
    lineComments: () => [{ id: 3, path: "src/code", line: 1, side: "RIGHT", body: "line" }],
    async files(pr, page, context) { seen.push([pr.number, page, context.cwd]); return { items: files }; },
  };
  const { cx, settle } = events();
  const services = { ...host, ...refreshHost(host), ...restart(),
    refreshOrigins: async () => ({ checked: new Map([['[null,"/one"]', { remotes: [{ remote: "origin" }] }]]), issues: [] }),
    globalThis: {}, ReviewMode: class { linked() { return []; } },
  };
  // Use the actual refresh coordinator. Let the background writer finish
  // independently of the foreground result, as it does on the mounted rail.
  const workspace = functionsFrom(moduleOf("workspace"), services, ["refreshAll", "mountReviews"]);
  workspace.mountReviews({ background: task => task(cx) });
  const result = await workspace.refreshAll(state, api, ctx);
  assert.equal(result.filter, "open");
  await settle();
  assert.deepEqual(seen, pulls.map(pr => [pr.number, 1, "/one"]));
  const stored = [...store.values()][0];
  assert.equal(stored.data.cards.length, 10);
  const disk = restart(), notes = [];
  const page = await disk.restoreOpenPage(repo, state, (pr, rows) => notes.push([pr.number, rows[0].body]));
  assert.equal(page.filter, "closed");
  const first = page.pullPages.get("open/1");
  assert.equal(first.cards.get(10).discussion.comments[0].body, "published");
  assert.equal(notes.length, 10);
  const cold = functionsFrom(moduleOf("workspace"), {
    ...host, ...disk, provider: () => ({ files: assert.fail }),
  }, ["reviewProvider"]);
  const diff = await cold.reviewProvider(ctx, repo, "secret").files(pulls[9], 1, ctx);
  assert.equal(diff.items[0].patch, files[0].patch);
  assert.equal(diff.hasMore, false);
  assert.equal(disk.cachedPatch(repo, closed), undefined);
  assert.equal(disk.cachedPatch({ ...repo, profile: { ...profile, slot: "github-02" } }, pulls[0]), undefined);
});

test("Repeat refresh only loads changed revisions, retains fresh discussions and drops closed PRs", async () => {
  const { restart, job, reads, store } = fixture();
  const a = make(1), b = make(2);
  await restart().preloadReviews(null, job([a, b]));
  const repeat = job([a, b]);
  repeat.data.cards.get(1).discussion = { ...discussion, comments: [{ body: "edited" }] };
  const app = restart();
  await app.preloadReviews(null, repeat);
  const page = await restart().restoreOpenPage(repo, null, () => {});
  assert.equal(page.cards.get(1).discussion.comments[0].body, "edited");
  assert.deepEqual(reads, [1, 2]);
  const changed = { ...a, base: { ...a.base, sha: "f".repeat(40) } };
  assert.equal(app.cachedPatch(repo, changed), undefined);
  await app.preloadReviews(null, job([changed]));
  assert.deepEqual(reads, [1, 2, 1]);
  assert.equal(app.cachedPatch(repo, b), undefined);
  assert.equal([...store.values()][0].files.size, 1);
  const newer = { mode: "pulls", filter: "open", list: { items: [a] }, page: 1, cards: new Map() };
  assert.equal((await app.restoreOpenPage(repo, newer, assert.fail)).cards.size, 0);
});

test("A missing discussion does not prevent caching a diff, and a failed diff retries alone", async () => {
  const { restart, job, reads, writes } = fixture();
  const app = restart(), requests = [make(1), make(2)];
  const first = job(requests), load = first.load;
  first.data.cards.get(1).discussion = null;
  first.load = async pr => { if (pr.number === 2) throw new Error("offline"); return load(pr); };
  await app.preloadReviews(null, first);
  assert.equal(writes.length, 1);
  await app.preloadReviews(null, job(requests));
  assert.deepEqual(reads, [1, 2]);
});

test("A late refresh cannot recreate a repository after its last space or account disappears", async () => {
  const { model, restart, job, writes, store } = fixture();
  const app = restart(), first = job([make(1)]);
  first.load = async () => { model.owners = []; return files; };
  await app.preloadReviews(null, first);
  store.clear();
  await app.preloadReviews(null, job([make(1)]));
  model.owners = [owner];
  await app.preloadReviews(null, { ...job([make(2)]), valid: () => false });
  assert.equal(writes.length, 0);
  assert.equal(store.size, 0);
  const { cx, settle } = events();
  cx.sleep = async () => {};
  app.watchReviewCache(cx);
  app.watchReviewCache(cx);
  await settle();
  assert.equal(model.pruned, true);
  model.pruned = false;
  model.originVersion = 1;
  app.watchReviewCache(cx);
  await settle();
  assert.equal(model.pruned, false);
  model.owners = [];
  model.originVersion = 2;
  app.watchReviewCache(cx);
  await settle();
  assert.equal(model.pruned, true);
});
