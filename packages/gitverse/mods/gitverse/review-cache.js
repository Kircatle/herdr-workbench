import { machines, shared, spaces } from "herdr";
import { readAccounts } from "./accounts.js";
import { packCard, packFiles, packPull } from "./cache-data.js";
import { cacheOwners } from "./cache-owners.js";
import { storeCache } from "./cache-store.js";
import { revision } from "./review.js";

// Disk entries belong to a configured account and remote, never to a clone.
// A new token gets a new slot. Paths, credentials and provider clients are
// obtained from the live project only, never from the saved data.
const address = ({ profile, owner, repo }) => ({ slot: profile.slot,
  key: JSON.stringify([profile.kind, profile.site, profile.api, owner, repo]) });
const idOf = repo => JSON.stringify(address(repo));
const versionOf = pr => JSON.stringify([revision(pr), pr.diff_refs?.head_sha, pr.changed_files]);
const membership = id => ({ id, on: JSON.parse(id)[0] });
const inventory = new Map(), loading = new Map();
const pending = new Map(), running = new Set();
let layoutKey, lastMembership;

async function prune(saved, force = false) {
  const { live, ready, owners } = cacheOwners(saved), groups = new Map();
  for (const { id, repo } of owners) {
    if (!repo.profile.slot) continue;
    const key = idOf(repo);
    if (!groups.has(key)) groups.set(key, { ...address(repo), owners: [] });
    groups.get(key).owners.push(membership(id));
  }
  for (const key of inventory.keys()) if (!groups.has(key)) inventory.delete(key);
  // A fetch advances the origin timestamps even when no space has moved.
  // Avoid unpacking every repository index for that case.
  const request = { live, ready, known: [...groups.values()] };
  const signature = JSON.stringify(request);
  if (!force && lastMembership === signature) return;
  await storeCache("prune", request);
  lastMembership = signature;
}

// The rail also sees closures of inactive spaces. Avoid disk access on
// ordinary redraws and wait for a short burst of layout changes to settle.
export function watchReviewCache(cx) {
  const key = JSON.stringify([machines().map(m => [m.name, m.layout]),
    spaces().map(s => [s.id, s.machine, s.folder]), shared("git-accounts.changed"), shared("git-reviews.origins.changed")]);
  if (layoutKey === key) return;
  layoutKey = key;
  cx.spawn(async cx => {
    await cx.sleep(600);
    if (key !== layoutKey) return;
    try {
      const { saved } = await readAccounts();
      if (key === layoutKey && saved.length) await prune(saved);
    } catch { /* An incomplete profile or layout cannot authorize deletion. */ }
  });
}

async function index(repo) {
  const key = idOf(repo);
  if (loading.has(key)) return loading.get(key);
  const read = storeCache("index", address(repo));
  loading.set(key, read);
  try { return await read; }
  finally { loading.delete(key); }
}

export async function restoreOpenPage(repo, state, publish) {
  if (!repo.profile.slot) return state;
  const generation = shared("git-accounts.changed"), key = idOf(repo);
  try {
    const result = await index(repo), data = result?.data;
    if (!data || generation !== shared("git-accounts.changed") || !Number.isSafeInteger(data.updatedAt) ||
        data.updatedAt <= 0 || !Array.isArray(data.cards) || !Array.isArray(data.pages)) return state;
    const cards = new Map(), notes = new Map();
    for (const raw of data.cards) {
      const { pr, discussion, comments } = raw.ready ? packCard(raw) : { pr: packPull(raw.pr) };
      if (pr.state !== "open" || pr.merged || cards.has(pr.number)) return state;
      cards.set(pr.number, { pr, discussion, ready: !!discussion });
      if (comments) notes.set(pr.number, comments);
    }
    const pullPages = new Map(state?.pullPages);
    for (const [i, page] of data.pages.slice(0, 8).entries()) {
      const items = page.numbers.map(n => cards.get(n)?.pr);
      if (!items.every(Boolean) || items.length > 200) continue;
      pullPages.set("open/" + (i + 1), { list: { items, hasMore: !!page.hasMore }, cards,
        updatedAt: data.updatedAt, page: i + 1, filter: "open", restored: true });
    }
    inventory.set(key, new Set(result.patches));
    const visible = new Map(state?.list?.items.map(item => [item.number, item]));
    const matches = (pr, row) => revision(pr) === revision(row) && pr.updated_at === row.updated_at &&
      pr.state === row.state && !row.merged;
    for (const [number, rows] of notes) {
      const { pr } = cards.get(number);
      if (!visible.has(number) || matches(pr, visible.get(number))) publish(pr, rows);
    }
    // The small snapshot owns the last selection and branch navigation.
    // Never substitute a previous revision for a newer page or a pinned PR.
    if (!state) {
      const first = pullPages.get("open/1");
      if (!first) return;
      state = { ...first, info: { full_name: repo.owner + "/" + repo.repo }, mode: "pulls",
        pr: first.list.items[0], needsInfo: true };
    }
    if (state.mode !== "pulls" || state.filter !== "open") return { ...state, pullPages };
    pullPages.delete("open/" + state.page);
    const current = new Map(state.cards);
    for (const item of state.list.items) {
      const card = cards.get(item.number);
      if (card && matches(card.pr, item)) current.set(item.number, card);
    }
    return { ...state, cards: current, pullPages };
  } catch { return state; }
}

// A miss costs no I/O. Leave the ordinary in-memory LRU in charge of hits
// and in-flight reads, including foreground clicks during preloading.
export function cachedPatch(repo, pr) {
  if (!repo.profile.slot) return;
  const have = inventory.get(idOf(repo)), version = versionOf(pr);
  if (!have?.has(version)) return;
  return storeCache("patch", { ...address(repo), version }).then(raw => {
    const files = packFiles(raw);
    if (Number.isSafeInteger(pr.changed_files) && files.length !== pr.changed_files)
      throw new Error("Incomplete patch");
    return { items: files, hasMore: false };
  }).catch(() => { have.delete(version); });
}

async function warm(job, key) {
  const { data, open, pages, saved, valid, comments, load } = job;
  const { repo, updatedAt } = data;
  const current = () => valid() && !pending.has(key);
  const matches = () => cacheOwners(saved).owners.filter(row => idOf(row.repo) === key);
  if (!current()) return;
  const owners = matches();
  if (!owners.length) return;
  const cards = [], versions = [];
  for (const [number, summary] of open) {
    const card = data.cards.get(number);
    const pr = card?.pr ?? summary;
    if (pr.state !== "open" || pr.merged) continue;
    try {
      // Missing history or a failed discussion endpoint should not prevent
      // reading the exact diff of a request with two known revisions.
      let packed;
      try { packed = packCard(card, comments(repo, pr)); }
      catch { packed = { pr: packPull(pr), ready: false }; }
      cards.push(packed);
      versions.push(versionOf(packed.pr));
    } catch { /* Unsupported summaries remain available through the ordinary picker. */ }
  }
  const result = await storeCache("save", { ...address(repo), versions,
    owners: [...new Set(owners.map(row => row.id))].map(membership),
    data: { updatedAt, cards, pages: [...pages.values()].map(page => ({
      numbers: page.items.map(item => item.number), hasMore: !!page.hasMore })) } });
  if (!current()) return;
  // The last space could have disappeared during the atomic save.
  if (!matches().length) return prune(saved, true);
  const have = new Set(result.patches);
  inventory.set(key, have);
  for (const { pr } of cards) {
    const version = versionOf(pr);
    if (have.has(version)) continue;
    if (!current()) return;
    const active = matches();
    if (!active.length) return;
    try {
      const files = await load(pr, active, current);
      if (!current() || !matches().length) return;
      if (await storeCache("put", { ...address(repo), version, data: packFiles(files) })) have.add(version);
    } catch { /* A missing or oversized diff can retry independently on the next refresh. */ }
  }
}

// Two repositories at most. Each repository has one writer and only its
// newest pending refresh survives. Keep slow diffs off the Refresh path.
export function preloadReviews(cx, job) {
  const key = idOf(job.data.repo);
  pending.set(key, job);
  if (running.has(key) || running.size >= 2) return;
  running.add(key);
  const worker = async () => {
    let next = key;
    while (next) {
      const item = pending.get(next);
      pending.delete(next);
      try { await warm(item, next); }
      catch { /* Caching is optional. Keep the verified in-memory result. */ }
      finally { running.delete(next); }
      next = [...pending.keys()].find(id => !running.has(id));
      if (next) running.add(next);
    }
  };
  if (cx) cx.spawn(worker);
  else return worker();
}
