import { shared, setShared } from "herdr";
import { remoteKey } from "./refresh.js";
import { fingerprint } from "./review-restore.js";

// The same PR can be open in multiple clones and at different revisions.
// Track the provider's head independently of any pinned review checkout.
const store = "git-reviews.versions";
const oid = s => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const valid = e => oid(e?.from) && oid(e.to) && e.from.length === e.to.length && e.from !== e.to;
const prefix = repo => fingerprint(remoteKey(repo)) + "-";
const limit = 32;
const details = new Map();
let index;

function versions() {
  if (index) return index;
  index = new Map();
  const saved = shared(store);
  if (Array.isArray(saved)) for (const row of saved.slice(-512)) {
    if (!/^[0-9a-f]{16}-[1-9][0-9]*$/.test(row?.id) || !oid(row.head) || !Array.isArray(row.events)) continue;
    const events = row.events.filter(e => valid(e) && typeof e.at === "string" && e.at.length <= 32)
      .slice(0, limit).map(({ from, to, at }) => ({ from, to, at }));
    index.set(row.id, { id: row.id, head: row.head, events });
  }
  return index;
}

// Keep the author and other provider data in memory. Prefer the server's
// timestamp to the time Herdr first observed the same pair of commits.
function combine(...groups) {
  const pairs = new Map();
  for (const rows of groups) for (const row of rows ?? []) {
    if (!valid(row)) continue;
    const pair = row.from + "/" + row.to;
    if (!pairs.has(pair)) pairs.set(pair, row);
  }
  return [...pairs.values()].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).slice(0, limit);
}

export function updatesFor(repo, pr, discussion) {
  const id = prefix(repo) + pr.number;
  return combine(discussion?.updates, details.get(id), versions().get(id)?.events);
}

function cards(state) {
  const result = new Map((state?.list?.items ?? []).map(pr => [pr.number, { pr }]));
  for (const [number, card] of state?.cards ?? []) if (card.pr?.head?.sha) result.set(number, card);
  if (state?.pr && !result.has(state.pr.number)) result.set(state.pr.number, state);
  return result;
}

// Opening an older picker or resuming a worktree may seed missing metadata.
// Only a successful server refresh can advance an already observed head.
export function recordVersions(state, previous) {
  const rows = versions(), before = cards(previous), project = prefix(state.repo);
  let dirty = false;
  // A list row can be newer than a detail read that failed validation.
  // Advance only verified cards when Refresh has supplied a card map.
  const current = previous && state.cards ? state.cards : cards(state);
  for (const [number, card] of current) {
    const head = card.pr?.head?.sha;
    if (!Number.isSafeInteger(number) || number <= 0 || !oid(head)) continue;
    const id = project + number, old = rows.get(id);
    const from = old?.head ?? before.get(number)?.pr?.head?.sha;
    const source = card.discussion?.updates ?? (state.pr?.number === number && state.discussion?.updates);
    if (source?.length) details.set(id, combine(source, details.get(id)));
    const moved = previous && from !== head && oid(from);
    if (old && !moved && !source?.length) continue;
    const observed = moved ? [{ from, to: head, at: new Date(state.updatedAt).toISOString() }] : [];
    const events = combine(details.get(id), observed, old?.events).map(({ from, to, at }) => ({ from, to, at }));
    const next = { id, head: previous ? head : old?.head ?? head, events };
    if (old && JSON.stringify(old) === JSON.stringify(next)) continue;
    rows.delete(id);
    rows.set(id, next);
    dirty = true;
  }
  if (!dirty) return;
  // Bound both the number of requests and total retained history. Shared
  // storage contains only opaque keys, commit IDs and timestamps.
  while (rows.size > 512) {
    const first = rows.keys().next().value;
    rows.delete(first);
    details.delete(first);
  }
  let remaining = 768;
  const saved = [...rows.values()];
  for (let i = saved.length - 1; i >= 0; i--) {
    const row = saved[i];
    if (row.events.length > remaining) row.events = row.events.slice(0, remaining);
    remaining -= row.events.length;
  }
  setShared(store, saved);
}
