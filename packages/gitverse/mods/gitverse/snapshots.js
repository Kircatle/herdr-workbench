import { appHome, readTextFile, writeTextFile } from "herdr";
import { repository } from "./hosts.js";

// One file per saved account in its private (0700) directory. Keep list
// metadata only. The provider, credentials and permissions always come
// from the current account, never from a restored page.
const file = profile => appHome() + "/git-hosts-private/reviews." + profile.slot + ".json";
const key = ({ profile, owner, repo }) =>
  JSON.stringify([profile.kind, profile.site, profile.api, owner, repo]);
const valid = profile => typeof profile.slot === "string" && /^[a-z0-9_-]{8,64}$/.test(profile.slot);
const positive = n => Number.isSafeInteger(n) && n > 0;
const text = value => typeof value === "string" ? value.slice(0, 1024) : undefined;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;

// Reopen the last tab visited while preserving its original refresh time.
function selectedAt(data) {
  if (!positive(data?.updatedAt)) return 0;
  return positive(data.viewedAt) ? Math.max(data.updatedAt, data.viewedAt) : data.updatedAt;
}

function pull(item) {
  if (!positive(item?.number)) throw new Error("Invalid request number");
  const side = value => ({ ref: text(value?.ref), sha: text(value?.sha), label: text(value?.label) });
  const refs = item.diff_refs;
  return { number: item.number, title: text(item.title), user: { login: text(item.user?.login ?? item.user?.name) },
    updated_at: text(item.updated_at), state: item.state === "open" ? "open" : "closed",
    draft: !!item.draft, merged: !!item.merged, head: side(item.head), base: side(item.base),
    diff_refs: refs ? { base_sha: text(refs.base_sha), start_sha: text(refs.start_sha), head_sha: text(refs.head_sha) } : undefined,
    additions: count(item.additions), deletions: count(item.deletions),
    changed_files: count(item.changed_files) ?? text(item.changed_files) };
}

function branch(item) {
  if (!item?.name || item.name !== text(item.name) || !item.commit?.sha || item.commit.sha !== text(item.commit.sha))
    throw new Error("Invalid branch");
  return { name: item.name, commit: { sha: item.commit.sha },
    protected: typeof item.protected === "boolean" ? item.protected : undefined };
}

function page(data, project) {
  const { mode, updatedAt } = data;
  if (!positive(updatedAt) || data.info?.full_name?.toLowerCase() !== project.toLowerCase())
    throw new Error("Invalid saved project");
  const info = { full_name: project, default_branch: text(data.info.default_branch) };
  const metadata = { info, mode, updatedAt };
  if (positive(data.viewedAt)) metadata.viewedAt = data.viewedAt;
  const list = (source, normalize) => {
    if (!Array.isArray(source?.items) || source.items.length > 200) throw new Error("Invalid saved page");
    return { items: source.items.map(normalize), hasMore: !!source.hasMore };
  };
  if (mode === "branches" && positive(data.branchPage)) {
    const branches = list(data.branches, branch);
    return { ...metadata, branches, branchPage: data.branchPage, query: text(data.query) ?? "",
      branch: branches.items.find(b => b.name === data.branch?.name) ?? branches.items[0] };
  }
  if (mode !== "pulls" || !positive(data.page) || !["open", "closed", "merged"].includes(data.filter))
    throw new Error("Invalid saved filter");
  // GitLab's list can omit the diff refs. Save the exact revision of a
  // loaded card, still passing it through the same metadata allowlist.
  const pulls = list(data.list, item => {
    const card = data.cards?.get?.(item.number);
    return pull(card?.ready && card.pr?.number === item.number ? card.pr : item);
  });
  const pr = pulls.items.find(p => p.number === data.pr?.number) ?? pulls.items[0];
  return { ...metadata, list: pulls, page: data.page, filter: data.filter, pr };
}

function entries(raw) {
  try {
    const data = JSON.parse(raw);
    if (data?.version === 1 && Array.isArray(data.pages)) return data.pages;
  } catch { /* No usable snapshot. A successful read can replace it. */ }
  return [];
}

export async function savedPage(repo) {
  if (!valid(repo.profile)) return null;
  try {
    const pages = entries(await readTextFile(file(repo.profile)));
    const found = pages.find(p => p?.key === key(repo));
    return found ? page(found, repo.owner + "/" + repo.repo) : null;
  } catch { return null; }
}

export async function savedRepositories(profiles) {
  const result = [], slots = new Set();
  for (const profile of profiles) {
    if (!profile || !valid(profile) || slots.has(profile.slot)) continue;
    slots.add(profile.slot);
    let pages;
    try { pages = entries(await readTextFile(file(profile))); }
    catch { continue; }
    const seen = new Set();
    for (const saved of pages) {
      if (typeof saved?.key !== "string" || seen.has(saved.key)) continue;
      try {
        const parts = JSON.parse(saved.key);
        if (!Array.isArray(parts) || parts.length !== 5) continue;
        const [, , , owner, name] = parts;
        if (typeof owner !== "string" || typeof name !== "string") continue;
        const repo = { profile, owner, repo: name };
        // Match the complete key against today's account before using the cached path.
        if (key(repo) !== saved.key || !repository([...owner.split("/"), name], profile)) continue;
        result.push({ repo, state: page(saved, owner + "/" + name) });
        seen.add(saved.key);
      } catch { /* A damaged entry does not invalidate the rest of the account. */ }
    }
  }
  return result;
}

export async function savePage(repo, state) {
  if (!valid(repo.profile)) return;
  const path = file(repo.profile);
  const next = { key: key(repo), ...page(state, repo.owner + "/" + repo.repo) };
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await readTextFile(path);
    const prior = entries(before);
    const old = prior.find(p => p?.key === next.key);
    if (selectedAt(old) > selectedAt(next) || JSON.stringify(old) === JSON.stringify(next)) return;
    const pages = [next, ...prior.filter(p => p?.key && p.key !== next.key).slice(0, 15)];
    // Herdr reads at most 1 MiB. One UTF-16 code unit needs at most three
    // UTF-8 bytes, including when every title is non-ASCII.
    let after;
    while ((after = JSON.stringify({ version: 1, pages })).length > 340000) {
      if (pages.length === 1) throw new Error("Review page too large to save");
      pages.pop();
    }
    try { await writeTextFile(path, after, before); return; }
    catch (error) { if (attempt === 2) throw error; }
  }
}
