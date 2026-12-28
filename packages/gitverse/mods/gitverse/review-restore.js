import { shared } from "herdr";
import { readAccounts } from "./accounts.js";
import { validBranchName } from "./branches.js";
import { commitFiles } from "./gitverse-diff.js";
import { resolveRemote } from "./hosts.js";
import { cachedOrigin } from "./origins.js";
import { revision } from "./review.js";
import { savedPage } from "./snapshots.js";

const generation = () => shared("git-accounts.changed") ?? null;
const positive = n => Number.isSafeInteger(n) && n > 0;
const text = (s, max = 1024) => typeof s === "string" && !!s && s.length <= max && !/[\x00-\x1f\x7f]/.test(s);
const space = id => text(id, 256) || positive(id);
const absolute = path => text(path, 8192) && /^(?:\/|[a-z]:\/)/i.test(path);
const sha = value => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const count = n => Number.isSafeInteger(n) && n >= 0;

// A change detector only. The live local configuration is always the
// authority for the account, repository and endpoint.
function identity(context, { profile, owner, repo }, remote) {
  const key = JSON.stringify([context.on ?? null, context.cwd, profile.kind, profile.site, profile.api,
    profile.ssh ?? "", profile.username ?? "", profile.slot, owner, repo,
    remote.remote, remote.scheme, remote.host, remote.parts]);
  return fingerprint(key);
}

export function fingerprint(key) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ key.charCodeAt(i);
  }
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

function origin(context, name) {
  const matches = cachedOrigin(context)?.remotes.filter(r => r.remote === name);
  return matches?.length === 1 && matches[0].parts ? matches[0] : null;
}

function pull(row) {
  return { number: row.number, base: { ref: row.base, sha: row.baseSha }, head: { ref: row.head, sha: row.headSha },
    diff_refs: row.diff_refs, changed_files: row.changed_files };
}

export function validRecord(row) {
  if (!space(row?.spaceId) || !space(row.context?.space) || !absolute(row.context.cwd) ||
      !(row.context.on === null || text(row.context.on, 256)) || !absolute(row.worktree) ||
      !text(row.id, 128) || !positive(row.number) || !positive(row.updatedAt) ||
      !["gitverse", "github", "gitlab", "bitbucket", "server"].includes(row.kind) ||
      row.prefix !== (row.kind === "gitlab" ? "MR" : "PR") ||
      !text(row.repo) || !/^[\p{L}\p{N}~._-]+(?:\/[\p{L}\p{N}~._-]+)+$/u.test(row.repo) ||
      !text(row.remote) || !/^[\p{L}\p{N}._/-]+$/u.test(row.remote) ||
      !text(row.identity) || !/^[0-9a-f]{16}$/.test(row.identity) ||
      !(row.accountsChanged === null || count(row.accountsChanged)) ||
      !sha(row.baseSha) || !sha(row.headSha) || row.shortSha !== row.headSha.slice(0, 8) ||
      !text(row.head) || !validBranchName(row.head) || !text(row.base) || !validBranchName(row.base) ||
      !(row.changed_files == null || count(row.changed_files))) return false;
  const refs = row.diff_refs;
  if (refs != null && (row.kind !== "gitlab" || !sha(refs.base_sha) ||
      refs.start_sha !== row.baseSha || refs.head_sha !== row.headSha)) return false;
  return revision(pull(row)) === row.revision;
}

// Allowlist individual values. No API response, credentials, notes, title,
// environment contents or editor buffers are serialized into shared state.
export function reviewRecord(session, state, spaceId) {
  if (!session?.context || !text(session.repo) || !state?.repo?.remote || !state.pr) return null;
  const { repo, pr } = state;
  const { cwd, on, space } = session.context, context = { on: on ?? null, cwd, space };
  const raw = origin(context, repo.remote);
  if (!raw || !repo.profile || session.repo.toLowerCase() !== (repo.owner + "/" + repo.repo).toLowerCase()) return null;
  const row = { spaceId, worktree: session.worktree, context,
    id: session.id, number: session.number, prefix: session.prefix, repo: session.repo,
    kind: repo.profile.kind, remote: repo.remote, identity: identity(context, repo, raw), accountsChanged: generation(),
    head: session.head, base: session.base, headSha: session.headSha, baseSha: pr.base?.sha,
    shortSha: session.headSha?.slice(0, 8), updatedAt: session.updatedAt, revision: revision(pr) };
  if (pr.diff_refs) {
    const { base_sha, start_sha, head_sha } = pr.diff_refs;
    row.diff_refs = { base_sha, start_sha, head_sha };
  }
  const n = typeof pr.changed_files === "string" && /^\d+$/.test(pr.changed_files) ? Number(pr.changed_files) : pr.changed_files;
  if (count(n)) row.changed_files = n;
  return validRecord(row) ? row : null;
}

function resolve(row, saved) {
  const raw = origin(row.context, row.remote);
  const repo = raw && resolveRemote(raw, saved);
  if (!repo || generation() !== row.accountsChanged || repo.profile.kind !== row.kind ||
      (repo.owner + "/" + repo.repo).toLowerCase() !== row.repo.toLowerCase() ||
      identity(row.context, repo, raw) !== row.identity)
    throw new Error("The repository or Git account changed. Reopen this request from Git reviews.");
  return repo;
}

// Refresh can include an inactive PR space after a restart without
// switching to it or opening its editor tabs.
export function savedReviewTarget(row, saved) {
  if (!validRecord(row)) throw new Error("Invalid review space.");
  return { repo: resolve(row, saved), pr: pull(row) };
}

export async function restoreReview(row, hydrate, patch) {
  if (!validRecord(row) || generation() !== row.accountsChanged)
    throw new Error("This saved review is no longer available. Reopen it from Git reviews.");
  const { saved } = await readAccounts();
  const repo = resolve(row, saved);
  const pinned = pull(row);
  const savedList = await savedPage(repo);
  const page = hydrate ? await hydrate(repo, savedList) : savedList;
  const cached = await patch?.(repo, pinned);
  const files = cached?.items ?? await commitFiles(null, pinned, row.context);
  resolve(row, saved);
  if (!Array.isArray(files)) throw new Error("The saved review commits are unavailable locally. Reopen the request from Git reviews.");

  // The list may already be newer than the open editor tab. Keep its
  // ordering, revisions and timestamp independent of the pinned card.
  const pulls = page?.mode === "pulls" ? page : null;
  const match = pulls?.list.items.find(item => revision(item) === row.revision);
  const prior = pulls?.cards?.get(row.number) ?? page?.pullPages?.get("open/1")?.cards.get(row.number);
  const card = prior && revision(prior.pr) === row.revision ? prior : null;
  const pr = { title: row.head + " → " + row.base, ...match, ...card?.pr, ...pinned };
  const cards = new Map(pulls?.cards);
  cards.set(pr.number, { pr, ready: !!card, discussion: card?.discussion });
  const state = {
    repo, info: page?.info ?? { full_name: row.repo }, mode: "pulls", needsInfo: true,
    updatedAt: pulls?.updatedAt ?? row.updatedAt, restoredOnly: !pulls,
    list: pulls?.list ?? { items: [pr], hasMore: false }, page: pulls?.page ?? 1, filter: pulls?.filter ?? "open",
    pr, cards, discussion: card?.discussion, pullPages: page?.pullPages, drafts: new Map(), pending: new Map(),
  };
  return { state, files };
}
