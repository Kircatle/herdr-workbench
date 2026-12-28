import { exec, setShared, shared } from "herdr";
import { repositories } from "./project.js";

const storage = "git-reviews.origins";
const limit = 128;
const keyOf = ({ on, cwd }) => JSON.stringify([on ?? null, cwd]);
// Module state is shared by the rail and every dialog in this Herdr session.
const pending = new Map(), failed = new Set();

function entries() {
  const records = shared(storage);
  return Array.isArray(records) ? records : [];
}

function saveEntries(rows) {
  setShared(storage, rows);
  // A small signal avoids loading the entire cache on every rail render.
  setShared(storage + ".changed", (shared(storage + ".changed") ?? 0) + 1);
}

export function cachedOrigin(context) {
  if (!context?.cwd) return null;
  const key = keyOf(context);
  const item = entries().find(row => row?.key === key);
  if (!Number.isFinite(item?.updatedAt) || !Array.isArray(item.remotes) ||
      !item.remotes.every(r => typeof r?.remote === "string" && (r.parts == null ||
        (Array.isArray(r.parts) && typeof r.host === "string" && typeof r.scheme === "string")))) return null;
  const snapshot = { remotes: item.remotes, updatedAt: item.updatedAt };
  if (Number.isFinite(item.fetchedAt)) snapshot.fetchedAt = item.fetchedAt;
  return snapshot;
}

async function discover(context, key, force, batch) {
  if (batch && !batch.valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  const result = await repositories(context, force, batch);
  if (batch && !batch.valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  // Keep only the fields returned by parseRemote, never the original URL,
  // account, credentials or output from Git.
  const remotes = result.map(({ remote, scheme, host, parts }) =>
    parts ? { remote, scheme, host, parts } : { remote });
  const snapshot = { remotes, updatedAt: Date.now() };
  if (force && remotes.some(r => r.remote === "origin" && (!batch || (r.parts && batch.allowed(r)))))
    snapshot.fetchedAt = snapshot.updatedAt;
  const others = entries().filter(row => row?.key !== key);
  saveEntries([{ key, ...snapshot }, ...others.slice(0, limit - 1)]);
  failed.delete(key);
  return snapshot;
}

export async function originSnapshot(context, force = false, batch) {
  if (!context?.cwd) return { remotes: [], updatedAt: 0 };
  const key = keyOf(context);
  const running = pending.get(key);
  if (running && (!force || (running.force && (!running.batch || running.batch.valid())))) return running.job;
  if (!force) {
    const current = cachedOrigin(context);
    if (current) return current;
    if (failed.has(key)) throw new Error("Git discovery failed. Refresh to check the project again.");
  }
  // A click during initial discovery must still fetch. Queue one manual
  // refresh even if that read fails, and let further clicks join the queue.
  const job = running
    ? running.job.catch(() => {}).then(() => discover(context, key, true, batch))
    : discover(context, key, force, batch);
  pending.set(key, { job, force, batch });
  try {
    return await job;
  } catch (error) {
    // Do not retry failures when switching tabs or reopening the dialog.
    if (!batch || batch.valid()) failed.add(key);
    if (failed.size > limit) failed.delete(failed.values().next().value);
    throw error;
  } finally {
    if (pending.get(key)?.job === job) pending.delete(key);
  }
}

function usable(context) {
  const { cwd, on } = context ?? {};
  return typeof cwd === "string" && /^(?:\/|[a-z]:[\\/])/i.test(cwd) && cwd.length <= 8192 &&
    !/[\x00-\x1f\x7f]/.test(cwd) && (on == null || (typeof on === "string" &&
      !!on.trim() && on.length <= 256 && !/[\x00-\x1f\x7f]/.test(on)));
}

function configured(row, allowed) {
  if (!Array.isArray(row?.remotes)) return false;
  const origin = row.remotes.find(r => r?.remote === "origin");
  return Array.isArray(origin?.parts) && origin.parts.length >= 2 &&
    origin.parts.every(part => typeof part === "string" && !!part) &&
    typeof origin.host === "string" && !!origin.host && ["ssh", "https", "http"].includes(origin.scheme) &&
    allowed(origin);
}

// A failed Git launch cannot distinguish a deleted checkout from a permissions
// problem. Check cached local paths together, outside any project directory.
async function missingFolders(folders) {
  const probe = `
import os, sys
for path in sys.argv[1:]:
    try:
        os.stat(os.path.join(path, "."))
    except (FileNotFoundError, NotADirectoryError):
        print(path)
    except OSError:
        pass
`;
  try {
    const result = await exec("python3", ["-I", "-B", "-S", "-c", probe, ...folders], { timeout: 5000 });
    if (result.code === 0 && !result.truncated) return new Set(result.stdout.split(/\r?\n/));
  } catch { /* Fall back to ordinary Git discovery if the probe is unavailable. */ }
  return new Set();
}

export async function refreshOrigins(contexts, valid, progress, allowed) {
  const projects = new Map(), checked = new Map(), issues = [];
  const cachedLocal = new Map();
  const batch = { allowed, valid, fetches: new Map() };
  for (const context of contexts) {
    if (usable(context)) projects.set(keyOf(context), { cwd: context.cwd, on: context.on ?? null });
  }
  for (const row of entries()) {
    try {
      if (typeof row?.key !== "string" || projects.has(row.key) || !Number.isFinite(row.updatedAt)) continue;
      const [on, cwd] = JSON.parse(row.key);
      const context = { on, cwd };
      if (!usable(context) || keyOf(context) !== row.key || !configured(row, allowed)) continue;
      projects.set(row.key, context);
      if (on === null) cachedLocal.set(cwd, row);
    } catch { /* Ignore malformed entries from shared storage. */ }
  }
  if (cachedLocal.size && valid()) {
    const missing = await missingFolders(cachedLocal.keys());
    if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
    const expired = new Map();
    for (const cwd of missing) {
      const row = cachedLocal.get(cwd);
      if (!row || pending.has(row.key)) continue;
      projects.delete(row.key);
      failed.delete(row.key);
      expired.set(row.key, row.updatedAt);
    }
    // Discovery may have replaced a row while the folder check was running.
    if (expired.size) saveEntries(entries().filter(row =>
      !expired.has(row?.key) || expired.get(row.key) !== row.updatedAt));
  }
  const queue = projects.entries();
  let done = 0;
  progress(done, projects.size);
  async function worker() {
    while (valid()) {
      const next = queue.next();
      if (next.done) return;
      const [key, context] = next.value;
      try {
        const snapshot = await originSnapshot(context, true, batch);
        if (!valid()) return;
        if (snapshot.fetchedAt && configured(snapshot, allowed)) checked.set(key, snapshot);
      } catch (error) {
        if (!valid()) return;
        const name = context.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "origin";
        issues.push(name + " · " + String(error?.message ?? error).slice(0, 230));
      }
      progress(++done, projects.size);
    }
  }
  await Promise.all([worker(), worker()]);
  if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  return { issues, checked };
}

export function formatTimestamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "Never";
  const date = new Date(ms);
  const pad = n => String(n).padStart(2, "0");
  return pad(date.getDate()) + "." + pad(date.getMonth() + 1) + "." + date.getFullYear() +
    " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}
