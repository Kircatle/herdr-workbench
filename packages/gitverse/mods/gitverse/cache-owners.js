import { machines, panes, shared, spaces } from "herdr";
import { resolveRemote } from "./hosts.js";
import { savedReviewTarget } from "./review-restore.js";

const rows = key => {
  const value = shared(key);
  return Array.isArray(value) ? value : [];
};
const folder = path => typeof path === "string" && path.replace(/\\/g, "/").replace(/\/$/, "");

// Only use origins already discovered by Git reviews. A parent folder may
// belong to a different checkout, especially with nested repositories.
export function cacheOwners(saved = []) {
  const ready = machines().filter(m => m.layout === "ready").map(m => m.name ?? "");
  const live = [], owners = [], tabs = new Map(), seen = new Set();
  const origins = new Map(rows("git-reviews.origins").map(row => [row?.key, row]));
  const resolved = new Map();
  const reviews = new Map(rows("git-reviews.spaces").map(row => [row?.spaceId, row]));
  const folders = shared("remote.folders") ?? {};
  const paths = Object.keys(folders).sort((a, b) => b.length - a.length);
  const documents = shared("files-code.documents");

  function add(id, on, cwd, repo) {
    if (!repo) return;
    const key = JSON.stringify([id, on, cwd, repo.remote]);
    if (seen.has(key)) return;
    seen.add(key);
    owners.push({ id, on, cwd, repo });
  }

  function project(id, on, cwd) {
    if (!cwd || typeof cwd !== "string") return;
    const key = JSON.stringify([on, cwd]);
    const row = origins.get(key);
    if (!Number.isFinite(row?.updatedAt) || !Array.isArray(row.remotes)) return;
    // Many terminal and editor tabs can share one checkout.
    if (!resolved.has(key)) resolved.set(key, row.remotes.map(remote => {
      if (typeof remote?.remote !== "string" || typeof remote.host !== "string" ||
          !["https", "http", "ssh"].includes(remote.scheme) || !Array.isArray(remote.parts) ||
          !remote.parts.every(part => typeof part === "string")) return null;
      return resolveRemote(remote, saved);
    }));
    for (const repo of resolved.get(key)) add(id, on, cwd, repo);
  }

  // Mirror projectContext for local terminals in SSH stand-in folders.
  function terminal(id, on, cwd) {
    if (!cwd) return;
    const path = !on && paths.find(p => cwd === p || cwd.startsWith(p + "/"));
    if (!path) return project(id, on, cwd);
    const entry = folders[path];
    if (entry?.machine && entry.root) project(id, entry.machine, entry.root);
  }

  for (const space of spaces()) {
    // The layout owns the space even when its editor targets a different
    // machine. Keep the ID live while a folder or origin is still unknown.
    const on = space.machine ?? null, id = JSON.stringify([on ?? "", space.id]);
    live.push(id);
    for (const tab of space.tabs ?? []) tabs.set(tab.id, { id, on });
    terminal(id, on, space.folder);
    const row = reviews.get(space.id);
    if (row?.context?.on !== on || row.context.space === space.id ||
        !row.worktree || folder(row.worktree) !== folder(space.folder)) continue;
    try {
      const { repo } = savedReviewTarget(row, saved);
      add(id, on, row.context.cwd, repo);
    } catch { /* A stale review binding cannot identify this repository. */ }
  }
  for (const pane of panes()) {
    const space = tabs.get(pane.tab);
    if (!space) continue;
    const doc = pane.mod === "files-code" && documents?.[pane.pane];
    if (doc?.root) project(space.id, doc.on ?? null, doc.diff?.cwd || doc.root);
    else terminal(space.id, space.on, pane.cwd);
  }
  return { live, ready, owners };
}
