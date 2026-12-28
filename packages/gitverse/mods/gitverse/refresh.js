import { shared } from "herdr";
import { credential, readAccounts } from "./accounts.js";
import { resolveRemote } from "./hosts.js";
import { provider } from "./provider.js";
import { savedRepositories, savePage } from "./snapshots.js";
import { syncRepository } from "./sync.js";

// Published data belongs to an authenticated remote. Two local clones of
// that remote can share a read, but never their worktrees or pending drafts.
export const remoteKey = ({ profile, owner, repo }) => JSON.stringify([
  profile.kind, profile.site, profile.api, profile.slot, owner, repo, shared("git-accounts.changed"),
]);

async function targets(current, known, saved) {
  saved ??= (await readAccounts()).saved;
  const projects = [], byKey = new Set();
  const add = (repo, state = {}) => {
    const key = remoteKey(repo);
    if (!byKey.has(key)) {
      projects.push({ ...state, repo });
      byKey.add(key);
    }
  };
  if (current) add(current.repo, current);
  // Never take an endpoint or credential from a cached remote or an old
  // panel. An account must still exist in the current configuration.
  function addKnown(state) {
    const repo = state.repo;
    const profile = saved.find(p => p.slot === repo.profile.slot && p.kind === repo.profile.kind &&
      p.site === repo.profile.site && p.api === repo.profile.api);
    if (profile) add({ ...repo, profile }, state);
    else if (current && !repo.profile.slot && !current.repo.profile.slot && repo.profile.site === current.repo.profile.site)
      add({ ...repo, profile: current.repo.profile }, state);
  }
  for (const state of known) addKnown(state);
  for (const { repo, state } of await savedRepositories(saved)) add(repo, { ...state, needsInfo: true });
  // Only add origin-only projects and restored worktrees after Git has
  // checked their current addresses. Only the current Open list can add PRs.
  function finish(linked) {
    for (const state of linked) addKnown(state);
    const origins = shared("git-reviews.origins");
    for (const row of Array.isArray(origins) ? origins : []) {
      const origin = Array.isArray(row?.remotes) && row.remotes.find(r => r?.remote === "origin");
      if (!Array.isArray(origin?.parts) || typeof origin.host !== "string" ||
          !origin.parts.every(part => typeof part === "string")) continue;
      const repo = resolveRemote(origin, saved);
      if (repo?.profile.slot || (repo && current && !current.repo.profile.slot && repo.profile.kind === "gitverse" &&
          repo.profile.site === current.repo.profile.site && repo.profile.api === current.repo.profile.api)) add(repo);
    }
  }
  return { projects, finish };
}

export async function refreshRepositories(current, activeRequest, known, read, apply, progress,
    { saved, onPartial, onPulls, onActive, onOpen, discover, freshLists } = {}) {
  const generation = shared("git-accounts.changed");
  const valid = () => generation === shared("git-accounts.changed");
  const { projects, finish } = await targets(current, known, saved);
  if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  // Start listing known repositories while the project machines fetch.
  // A worker at the end of the queue waits for any newly discovered ones.
  const discovery = discover && discover().then(finish);
  if (!discovery) finish([]);
  const tokens = new Map(), errors = new Set();
  let active, failure, done = 0, next = 0;
  const report = () => progress(done, projects.length);
  report();
  async function worker() {
    while (valid()) {
      if (next >= projects.length && discovery) await discovery;
      if (!valid() || next >= projects.length) return;
      const index = next++, state = projects[index], { repo } = state;
      const label = repo.owner + "/" + repo.repo;
      try {
        let request = activeRequest;
        if (index || !current) {
          const slot = repo.profile.slot;
          if (!tokens.has(slot)) tokens.set(slot, credential(repo.profile));
          const token = await tokens.get(slot);
          if (!valid()) return;
          if (!token) throw new Error("Check Git accounts.");
          request = provider(repo, token);
        }
        const result = await syncRepository(request, state,
          (listed, cached) => read(repo, request, listed, cached),
          valid, data => onPartial?.(data, state),
          (count, total) => onPulls?.(done, projects.length, label, count, total),
          { discovery, previous: freshLists?.get(remoteKey(repo))?.cards });
        if (!valid()) return;
        const { cards, list, info, branches, branch, page, filter, issues } = result;
        const selected = cards.get(state.filter && state.filter !== "open" ? state.pullPages?.get("open/1")?.number : state.pr?.number);
        const pr = selected?.pr ?? list.items[0];
        const data = { repo, info, cards, list, page, filter, pr, discussion: cards.get(pr?.number)?.discussion,
          mode: state.mode === "branches" ? "branches" : "pulls", branches, branch,
          branchPage: state.branchPage, query: state.query, updatedAt: Date.now(), pullPages: new Map() };
        // Refresh has already paid for these pages, even from Closed.
        for (const [index, openList] of result.openPages) {
          if (filter === "open" && index === page) continue;
          const key = "open/" + index, number = state.pullPages?.get(key)?.number;
          data.pullPages.set(key, { list: openList, filter: "open", page: index, updatedAt: data.updatedAt,
            cards, number: openList.items.find(item => item.number === number)?.number });
        }
        for (const issue of issues) errors.add(label + " · " + issue);
        if (current && !index) active = data;
        await apply(data, state);
        if (!valid()) return;
        if (repo.profile.slot && result.open) onOpen?.(data, result.open, result.openPages, request);
        if (repo.profile.slot && !state.restoredOnly) await savePage(repo, data);
        if (valid() && current && !index) onActive?.(data);
      } catch (error) {
        if (current && !index && !active) failure = error;
        errors.add(label + " · " + String(error?.message ?? error).slice(0, 230));
      }
      done++;
      report();
    }
  }
  // Two repositories at once, with a separate limit for detail requests.
  // No late worker may overwrite the progress of the next click if
  // discovery rejects while a provider still has a request in flight.
  const jobs = await Promise.allSettled([worker(), worker(), discovery]);
  if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  for (const job of jobs) if (job.status === "rejected") throw job.reason;
  if (failure) throw failure;
  const first = errors.values().next().value;
  return { ...active, total: done, warning: first && (first + (errors.size > 1 ? " (+" + (errors.size - 1) + " more)" : "")) };
}
