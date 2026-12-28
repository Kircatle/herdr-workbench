import { focused, openOverlay, run, shared, setShared } from "herdr";
import { credential, readAccounts } from "./accounts.js";
import { ReviewBatch } from "./batch.js";
import { compareCommits, prCommits } from "./comparisons.js";
import { recordVersions, updatesFor } from "./updates.js";
import { commitFiles } from "./gitverse-diff.js";
import { sinceReview } from "./gitverse-timeline.js";
import { resolveRemote } from "./hosts.js";
import { refreshOrigins } from "./origins.js";
import { fetchReviewObjects, projectContext } from "./project.js";
import { provider } from "./provider.js";
import { publishedIndex } from "./published.js";
import { refreshRepositories, remoteKey } from "./refresh.js";
import { cachedPatch, preloadReviews, restoreOpenPage } from "./review-cache.js";
import { mediaPreview } from "./review-markdown.js";
import { revision } from "./review.js";
import { reviewFolder, reviewSource } from "./review-source.js";
import { ReviewMode } from "./review-mode.js";
import { restoreReview, reviewRecord, savedReviewTarget } from "./review-restore.js";
import { fastForwardWorktree, prepareWorktree } from "./review-worktree.js";

// Keep raw API responses, patches and drafts out of tab props and shared
// values. Only the separate private cache receives normalized review data.
const panels = new Map(), sessions = new Map(), selected = new Map();
const reviews = new Map();
const published = new Map(), freshLists = new Map();
const bridge = Symbol.for("herdr.files-code.reviews");
const registry = Symbol.for("herdr.git-reviews");
const scope = ctx => JSON.stringify([ctx?.space, ctx?.on ?? null, ctx?.cwd]);
const repoKey = (ctx, repo) => JSON.stringify([scope(ctx), repo.profile.site, repo.profile.api,
  repo.profile.kind, repo.profile.slot, repo.owner, repo.repo, shared("git-accounts.changed")]);
let nextId = 0;
let modes, railHost, syncing;

export function reviewContext() {
  const project = projectContext();
  const space = focused()?.space;
  return project && { ...project, space: modes?.mode(space)?.context.space ?? space };
}

export function canOpenEditor(ctx) {
  return !!(ctx?.space && ctx.cwd && globalThis[bridge] && globalThis[registry]);
}

function trim(map, limit) {
  while (map.size > limit) map.delete(map.keys().next().value);
}

export function remember(ctx, state) {
  if (!ctx?.cwd || !state.info || !state.updatedAt) return;
  recordVersions(state);
  const key = repoKey(ctx, state.repo);
  panels.delete(key);
  panels.set(key, state);
  trim(panels, 12);
  // Returning from Changes should show the most recent thread for this PR,
  // even when another request has since been selected in the picker.
  if (state.pr) for (const entry of sessions.values()) {
    if (entry.key !== key || revision(entry.state.pr) !== revision(state.pr)) continue;
    entry.state = state;
    entry.session.title = state.pr.title || entry.session.title;
    entry.session.updatedAt = Math.max(entry.session.updatedAt, state.updatedAt);
  }
}

export function remembered(ctx, repo) {
  const saved = panels.get(repoKey(ctx, repo)), fresh = freshLists.get(remoteKey(repo));
  if (!fresh || (saved && Math.max(saved.updatedAt, saved.viewedAt ?? 0) >= fresh.updatedAt)) return saved;
  // Only reuse server data. Restore drafts and the Git remote of this clone.
  return { ...fresh, repo, cards: new Map(fresh.cards), drafts: saved?.drafts, pending: saved?.pending };
}

export function forgetProject(ctx) {
  for (const [key, batch] of reviews) if (scope(batch.context) === scope(ctx)) reviews.delete(key);
  for (const [id, entry] of sessions) if (scope(entry.session.context) === scope(ctx)) {
    modes?.forget(id);
    sessions.delete(id);
  }
  for (const [key, state] of panels) if (key === repoKey(ctx, state.repo)) panels.delete(key);
  selected.delete(scope(ctx));
}

function get(id) {
  const entry = sessions.get(id);
  if (entry && entry.key === repoKey(entry.session.context, entry.state.repo)) return entry.session;
}

export function reviewState(ctx, id) {
  const session = get(id);
  if (session && scope(ctx) === scope(session.context)) return sessions.get(id).state;
}

function latest(ctx) {
  const id = selected.get(scope(ctx));
  return current(ctx) ?? (id && get(id));
}

function current(ctx) {
  const space = focused()?.space, session = modes?.mode(space);
  if (!session) return null;
  // Provider requests use the source repository. Editors and Git actions
  // within this space use the verified linked checkout instead.
  if (session.worktree && session.branch && ctx?.space === space && ctx.cwd === session.worktree &&
      (ctx.on ?? null) === (session.context.on ?? null)) return session;
  return scope(ctx) === scope(session.context) ? session : null;
}

function activate(id, active = true, full, path) {
  const session = get(id);
  if (!session || !modes) return;
  const key = scope(session.context);
  if (active) {
    if (scope(reviewContext()) !== key) return;
    const doc = shared("files-code.documents")?.[focused()?.pane];
    if (path == null && doc?.root === session.context.cwd && (doc.on ?? null) === (session.context.on ?? null) &&
        (doc.diff?.kind !== "review" || doc.diff.number === session.number))
      path = doc.currentFile ?? doc.file;
    if (full == null && doc?.diff?.full) full = true;
    modes.enter(session, sessions.get(id).state, () => activate(id, false),
      () => globalThis[bridge]?.open(session, full, path));
    selected.delete(key);
    selected.set(key, id);
  } else {
    if (current(session.context) === session) selected.set(key, id);
    modes.leave(session);
  }
  setShared("git-reviews.changed", (shared("git-reviews.changed") ?? 0) + 1);
}

async function resume(row, valid) {
  const { state, files } = await restoreReview(row, restorePicker, cachedPatch);
  const key = repoKey(row.context, state.repo);
  const checked = await allFiles({ files: async () => ({ items: files }) }, state.pr, row.context, state.repo);
  if (!valid()) return;
  const { env, branch } = await prepareWorktree(row.context, state.repo, state.pr, { existingPath: row.worktree });
  if (!valid() || key !== repoKey(row.context, state.repo)) return;
  const session = register(row.context, state, checked, row.updatedAt, row.id);
  if (focused()?.space === row.spaceId) selected.set(scope(row.context), row.id);
  return { session, state, env, branch, leave: () => activate(row.id, false) };
}

export function mountReviews(rail) {
  railHost = rail;
  modes = rail.reviews = new ReviewMode(get, resume, () => run("gitverse.open_space"));
  // A modal can close while POSTs are in flight. Run the confirmed job on
  // the rail so dismissing the preview doesn't interrupt the request.
  rail.publishReviews = cx => {
    for (const batch of reviews.values()) {
      if (!batch.job) continue;
      const job = batch.job;
      batch.job = null;
      cx.spawn(job);
    }
  };
  const api = {
    current, latest, get, activate, leave: id => activate(id, false),
    mode: space => modes?.mode(space),
    opening: space => modes?.opening.get(space)?.session,
    spaceInfo: space => modes?.spaceInfo(space),
    isReviewFolder: (path, on) => !!modes?.isReviewFolder(path, on),
    available: ctx => !!rail.repo && scope(ctx) === scope(reviewContext()),
    openPicker: () => run("mod.open", { name: "gitverse" }),
  };
  globalThis[registry] = api;
  return () => {
    if (globalThis[registry] !== api) return;
    modes?.active.clear();
    modes?.opening.clear();
    modes?.records.clear();
    modes = null;
    railHost = null;
    delete globalThis[registry];
  };
}

// A path from another repository is only a display label. Never interpret
// traversal, an absolute path or control characters as an editor document.
function validPath(path) {
  return typeof path === "string" && path && !/[\x00-\x1f\\]|^[A-Za-z]:/.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== "..");
}

async function allFiles(request, pr, ctx, repo, firstPage) {
  const files = [], paths = new Map();
  const gitverse = repo.profile.kind === "gitverse";
  const expected = gitverse && Number.isSafeInteger(pr.changed_files) ? pr.changed_files : null;
  const inconsistent = () => new Error("GitVerse returned files inconsistent with PR #" + pr.number +
    ". Fetch the PR branch in this project and reopen the review, or open it in GitVerse.");
  let size = 0;
  for (let page = 1; ; page++) {
    const result = page === 1 && firstPage ? firstPage : await request.files(pr, page, ctx);
    for (const file of result.items) {
      const path = file?.filename;
      if (!validPath(path))
        throw new Error("Invalid file path in this review. Open the request in your browser.");
      size += file.patch?.length ?? 0;
      if (size > 12000000 || files.length >= 5000)
        throw new Error("This review is too large for the editor. Open it in your browser.");
      if (paths.has(path)) {
        if (!gitverse) throw new Error("Duplicate file path in this review. Refresh and try again.");
        // GitVerse can report a replacement as two separate entries, even
        // across page boundaries. Keep both sides and their line numbers.
        const index = paths.get(path), other = files[index];
        const [old, next] = file.status === "removed" ? [file, other] : [other, file];
        if (old.status !== "removed" || next.status !== "added") throw inconsistent();
        files[index] = { ...next, status: "modified", deletions: old.deletions,
          patch: [old.patch, next.patch].filter(Boolean).join("\n") };
        continue;
      }
      paths.set(path, files.length);
      files.push(file);
      if (expected != null && files.length > expected) throw inconsistent();
    }
    if (!result.hasMore) {
      if (expected != null && files.length !== expected) throw inconsistent();
      return files;
    }
    if (!result.items.length || page >= 150) throw new Error("Incomplete file list. Open this request in your browser.");
  }
}

function requireCurrent(session) {
  if (session.advancing) throw new Error("Review worktree is updating. Try again in a moment.");
  const active = modes?.mode(focused()?.space);
  if (get(session.id) !== session || scope(reviewContext()) !== scope(session.context) ||
      (active && active !== session))
    throw new Error("Project or Git account changed. Reopen the request from Git reviews.");
}

function requireComment(session, path, comment) {
  requireCurrent(session);
  if (!session.comments?.forFile(path)?.includes(comment))
    throw new Error("The comment changed. Reopen it from the current review.");
}

// A virtual row hands off its exact comment (including replies without an ID).
// Only opaque IDs go through overlay props. Refresh can replace the comment
// or switch revisions between the click and the dialog's first render.
export function takeComment(reviewId, commentKey) {
  const entry = sessions.get(reviewId), pending = entry?.commentPreview;
  if (!pending || pending.key !== commentKey) return null;
  delete entry.commentPreview;
  const { comment, path } = pending, { session, state } = entry;
  try { requireComment(session, path, comment); }
  catch { return null; }
  return { comment, path, repo: state.repo, pr: state.pr, context: session.context };
}

async function connection(entry) {
  requireCurrent(entry.session);
  const { repo } = entry.state;
  const token = await credential(repo.profile);
  requireCurrent(entry.session);
  return reviewProvider(entry.session.context, repo, token);
}

function discussionBody(pr, body, target) {
  // Use a code span long enough to quote a path containing backticks.
  const fence = "`".repeat(1 + Math.max(0, ...(target.path.match(/`+/g) ?? []).map(s => s.length)));
  const side = target.side === "LEFT" ? "old" : "new";
  return fence + " " + target.path + ":" + target.line + " " + fence + " · " + side +
    " · head `" + pr.head.sha.slice(0, 12) + "`\n\n" + body;
}

function validateLine(entry, body, target) {
  requireCurrent(entry.session);
  if (entry.session.comparison) throw new Error("Return to all changes to comment on this request.");
  const file = entry.session.fileAt(target?.path);
  if (!file || target.reply || !Number.isSafeInteger(target.line) || target.line < 1 ||
      !["LEFT", "RIGHT"].includes(target.side) ||
      (file.status === "unchanged" && (target.side !== "RIGHT" ||
        target.line > (entry.unchangedLines.get(file) ?? 0))))
    throw new Error("Select a line in this review.");
  if (!body.trim()) throw new Error("Write a comment first.");
}

async function postLine(entry, body, target, discussion = false) {
  validateLine(entry, body, target);
  const request = await connection(entry), { pr } = entry.state;
  validateLine(entry, body, target);
  // The adapter verifies the exact head and base again before publishing.
  if (discussion) await request.comment(pr, discussionBody(pr, body, target));
  else await request.comment(pr, body, target);
  await reloadThread(entry.key, request, pr);
}

async function reloadThread(key, request, pr, openCard) {
  // A failed thread reload must never invite a duplicate comment.
  let discussion;
  try { discussion = await request.thread(pr, 1); }
  catch { discussion = null; }
  const update = card => {
    if (card?.pr && revision(card.pr) === revision(pr)) card.discussion = discussion;
  };
  update(openCard);
  const updateState = state => { update(state); update(state?.cards?.get(pr.number)); };
  updateState(panels.get(key));
  for (const entry of sessions.values()) if (entry.key === key) updateState(entry.state);
}

const reviewKey = (ctx, repo, pr) => JSON.stringify([repoKey(ctx, repo), revision(pr)]);

export function pendingReview(ctx, repo, pr) {
  shared("git-reviews.batch");
  return reviews.get(reviewKey(ctx, repo, pr));
}

export function reviewById(id) {
  return [...reviews.values()].find(batch => batch.id === id);
}

export function startReview(ctx, repo, pr) {
  const key = reviewKey(ctx, repo, pr), project = repoKey(ctx, repo);
  const current = reviews.get(key);
  if (current) { current.editable(); return current; }
  if (scope(ctx) !== scope(reviewContext()) || !pr.head?.sha || !pr.base?.sha || pr.merged || pr.state === "closed")
    throw new Error("Reopen the current request to start a review.");
  const batch = new ReviewBatch(repo, pr, () => {
    if (reviews.get(key) !== batch || key !== reviewKey(reviewContext(), repo, pr))
      throw new Error("Project, revision or Git account changed. Reopen this review.");
  }, () => {
    if (!batch.active && reviews.get(key) === batch) reviews.delete(key);
    setShared("git-reviews.batch", (shared("git-reviews.batch") ?? 0) + 1);
  });
  batch.context = ctx;
  batch.id = Date.now().toString(36) + "-" + (++nextId);
  batch.open = card => {
    batch.check();
    batch.card = card;
    openOverlay({ mod: "gitverse", kind: "dialog", width: 680, height: 0.76, props: { batchId: batch.id } });
  };
  batch.discuss = item => {
    if (item.target?.line && batch.rejected.has(item.id))
      batch.update(item, discussionBody(pr, item.body, item.target), null);
  };
  batch.submit = cx => {
    batch.prepare();
    const job = () => batch.publish(async () => reviewProvider(ctx, repo, await credential(repo.profile)),
      request => reloadThread(project, request, pr, batch.card));
    if (modes) {
      batch.job = job;
      run("gitverse.submit_review");
    } else {
      // Standalone installs have no rail. Closing the dialog cancels its
      // tasks and may leave the last write unconfirmed.
      batch.interrupt = () => {
        batch.error = "Sending interrupted. Check the server before resubmitting.";
        batch.finish();
      };
      cx.spawn(job);
    }
  };
  reviews.set(key, batch);
  batch.notify();
  return batch;
}

function editorReview(entry) {
  const { session } = entry;
  const pending = () => pendingReview(session.context, entry.state.repo, entry.state.pr);
  return {
    get active() { return !!pending(); },
    get sending() { return !!pending()?.sending; },
    get items() { return pending()?.items ?? []; },
    start() {
      requireCurrent(session);
      if (session.comparison) throw new Error("Return to all changes to start a review.");
      startReview(session.context, entry.state.repo, entry.state.pr);
    },
    add(body, target) {
      validateLine(entry, body, target);
      startReview(session.context, entry.state.repo, entry.state.pr).add(body, target);
    },
    open() {
      requireCurrent(session);
      pending()?.open();
    },
  };
}

const publicationKey = (repo, pr) => remoteKey(repo) + ":" + pr.number;
function publishedRows(repo, pr) {
  const page = published.get(publicationKey(repo, pr));
  return page?.revision === revision(pr) ? page.rows : undefined;
}

export function publishedCount(repo, pr) {
  shared("git-reviews.comments");
  const page = published.get(publicationKey(repo, pr));
  if (page?.revision !== revision(pr)) return 0;
  return page.total ??= publishedIndex(page.rows, []).total;
}

function showComments(repo, pr, rows) {
  published.set(publicationKey(repo, pr), { revision: revision(pr), rows });
  let changed = false;
  for (const entry of sessions.values()) {
    if (entry.key !== repoKey(entry.session.context, repo) || revision(entry.state.pr) !== revision(pr)) continue;
    if (entry.fullFiles) entry.comments = publishedIndex(rows, entry.fullFiles);
    changed = true;
  }
  if (changed || !syncing) setShared("git-reviews.comments", (shared("git-reviews.comments") ?? 0) + 1);
}

export function restorePicker(repo, state) {
  return restoreOpenPage(repo, state, (pr, rows) => {
    // A different clone may already have newer comments from a live refresh.
    if (!published.has(publicationKey(repo, pr))) showComments(repo, pr, rows);
  });
}

// Some GitVerse installations expose POST but no list of inline comments.
// Keep confirmed posts in this runtime, including successful parts of a batch.
// A successful server refresh replaces this cache, including edits/deletions.
export function reviewProvider(ctx, repo, token) {
  const source = provider(repo, token);
  const api = source.files ? { ...source,
    files: (pr, page, context) => diffPage(context, repo, pr, page, () => source.files(pr, page, context)),
    ...(source.localFiles && ctx?.cwd && !ctx.on && {
      // Only the selected request, only objects already on this computer.
      // Missing commits and server fallbacks require an explicit click.
      async prepareDiff(pr, discussion) {
        const update = updatesFor(repo, pr, discussion)[0];
        const jobs = [];
        if (update) jobs.push(comparisonFiles(ctx, repo, pr, { ...update, kind: "update" }, discussion, true));
        if (pr.base?.sha !== pr.head?.sha && !(pr.changed_files > 5000))
          jobs.push(diffPage(ctx, repo, pr, 1, async () => {
            const items = await source.localFiles(pr, ctx);
            return items && { items, hasMore: false };
          }, true));
        await Promise.allSettled(jobs);
      },
    }),
  } : source;
  if (repo.profile.kind !== "gitverse" || !api.comment) return api;
  const project = repoKey(ctx, repo);
  return { ...api, async comment(pr, body, target, requireOpen) {
    const result = await api.comment(pr, body, target, requireOpen);
    if (target?.line && !target.reply && Number.isSafeInteger(result?.id) && result.id > 0 &&
        !result.pending && !result.draft && !result.deleted && result.state !== "PENDING" &&
        (!result.commit_id || result.commit_id === pr.head.sha) && project === repoKey(ctx, repo)) {
      const rows = publishedRows(repo, pr) ?? [];
      const note = { id: result.id, body, author: result.user?.login || result.user?.name || "You",
        createdAt: result.created_at, path: target.path, side: target.side, line: target.line };
      // Updating the view must never turn a confirmed POST into a retry.
      try { showComments(repo, pr, [...rows.filter(item => item.id !== note.id), note]); }
      catch { /* Refresh the review manually. */ }
    }
    return result;
  } };
}

// Both explicit refresh buttons read the same conversation. Opening a tab,
// selecting a PR or browsing Discussion never pages through line comments.
async function refreshDetails(repo, request, listed, cached) {
  if (request.refreshPull) return request.refreshPull(listed.number, listed, cached);
  const project = remoteKey(repo);
  const pr = await request.pull(listed.number);
  if (pr.number !== listed.number) throw new Error("The server returned a different request.");
  if (pr.state === "closed" || pr.merged) return { pr };
  const discussion = await request.thread(pr, 1);
  const details = { pr, discussion };
  if (!request.lineComments || !pr.head?.sha || !pr.base?.sha) return details;
  let rows;
  try {
    rows = await request.lineComments(pr, discussion);
    if (!Array.isArray(rows)) throw new Error("Incomplete comment list.");
  } catch (error) {
    details.warning = "Could not update code comments. " + String(error?.message ?? error).slice(0, 300);
    return details;
  }
  // Line endpoints are addressed by PR number. A push while paging must
  // not move comments to another version of the same file.
  if (rows.length && revision(await request.pull(pr.number)) !== revision(pr))
    throw new Error("The request changed. Refresh again.");
  if (project !== remoteKey(repo)) throw new Error("Git account changed. Reopen Git reviews.");
  showComments(repo, pr, rows);
  return details;
}

function applyFresh(data, partial) {
  if (!partial) updateCachedPages(data);
  for (const entry of sessions.values()) {
    const { session, state } = entry;
    if (entry.key !== repoKey(session.context, data.repo)) continue;
    const card = data.cards.get(session.number);
    // New comparisons must wait until the corresponding checkout is ready.
    if (!card || revision(card.pr) !== revision(state.pr)) continue;
    entry.state = refreshedState(state, data, card);
    session.updatedAt = data.updatedAt;
    session.title = card.pr.title || session.title;
  }
}

function refreshedState(state, data, card) {
  return { ...state, ...data, mode: "pulls", repo: state.repo, cards: new Map(data.cards),
    pr: card.pr, discussion: card.discussion, needsInfo: false, restoredOnly: false };
}

function updateCachedPages(data) {
  const key = remoteKey(data.repo);
  freshLists.set(key, data);
  // Two refreshes can finish in the same millisecond. Replace the previous
  // page explicitly while preserving the selection and drafts of each clone.
  for (const [id, cached] of panels) {
    if (remoteKey(cached.repo) !== key) continue;
    const card = data.cards.get(cached.pr?.number);
    panels.set(id, { ...data, repo: cached.repo, cards: new Map(data.cards),
      drafts: cached.drafts, pending: cached.pending,
      ...(card && data.mode === "pulls" && { pr: card.pr, discussion: card.discussion }) });
  }
}

export function refreshStatus() {
  shared("git-reviews.sync");
  return syncing;
}

// Prepare the comparison before moving anything on disk. Keep the live
// session and document IDs so tabs stay in their original PR space.
async function advanceReview(target, data, card, valid) {
  const { spaceId, worktree, context, row } = target;
  const session = target.session ?? await modes?.restoreSpace(row);
  const entry = session && sessions.get(session.id);
  const { pr: previous, repo } = target, { pr } = card;
  const before = revision(previous);
  function check() {
    if (!valid() || !entry || get(session.id) !== session || !session.branch || session.preparing ||
        session.advancing || session.worktree !== worktree || revision(entry.state.pr) !== before ||
        !modes?.linked().some(t => t.spaceId === spaceId && t.session === session))
      throw new Error("The review space changed. Refresh again.");
    const { drafts, pending } = target.picker ?? panels.get(entry.key) ?? entry.state;
    if (pendingReview(context, repo, previous) || drafts?.get(before)?.text || pending?.has(before) || target.typing?.(before))
      throw new Error("Worktree unchanged. Finish the pending review or clear draft comments first.");
    if (globalThis[bridge]?.canAdvance?.(session) === false)
      throw new Error("Worktree unchanged. Finish editing files or inline comments before refreshing.");
  }
  check();
  if (!pr.head?.sha || pr.head.ref !== previous.head.ref || !pr.base?.sha)
    throw new Error("The request branch changed or is unavailable. Check the request.");
  const files = await commitFiles(null, pr, context);
  if (!files) throw new Error("New commits or diff unavailable locally. Check the request branch and refresh.");
  const checked = await allFiles({ files: async () => ({ items: files }) }, pr, context, repo);
  const state = refreshedState(entry.state, data, card);
  const metadata = { head: pr.head.ref, base: pr.base.ref, headSha: pr.head.sha, shortSha: pr.head.sha.slice(0, 8),
    title: pr.title || session.title, updatedAt: data.updatedAt };
  const record = reviewRecord({ ...session, ...metadata }, state, spaceId);
  if (!record || (row && (row.identity !== record.identity || row.accountsChanged !== record.accountsChanged)))
    throw new Error("The repository or Git account changed. Reopen this request from Git reviews.");
  const rows = publishedRows(repo, pr);
  const comments = rows && publishedIndex(rows, checked);
  const old = { head: session.head, shortSha: session.shortSha, number: session.number, prefix: session.prefix };
  check();
  session.advancing = true;
  try {
    setShared("git-reviews.changed", (shared("git-reviews.changed") ?? 0) + 1);
    const { env } = await fastForwardWorktree(context, repo, previous, pr, { existingPath: worktree, branch: session.branch });
    entry.state = state;
    entry.fullFiles = checked;
    entry.comments = comments;
    setView(entry, null);
    Object.assign(session, metadata, { env });
    modes?.advanced(spaceId, session, state, record, old);
    setShared("git-reviews.comments", (shared("git-reviews.comments") ?? 0) + 1);
  } finally {
    session.advancing = false;
    setShared("git-reviews.changed", (shared("git-reviews.changed") ?? 0) + 1);
  }
}

export async function refreshAll(state, request, context, typing, onActive) {
  if (syncing) throw new Error("Repositories are already refreshing.");
  const generation = shared("git-accounts.changed");
  const valid = () => generation === shared("git-accounts.changed");
  const account = state && remoteKey(state.repo);
  const status = value => {
    if (syncing === value) return;
    syncing = value;
    setShared("git-reviews.sync", (shared("git-reviews.sync") ?? 0) + 1);
  };
  const known = [...panels.values()].reverse();
  for (const entry of sessions.values()) if (get(entry.session.id)) known.push(entry.state);
  for (const [key, data] of freshLists) if (remoteKey(data.repo) === key) known.push(data);
  status("Refreshing repositories…");
  const job = async cx => {
    try {
      const { saved } = await readAccounts();
      if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
      const linked = modes?.linked() ?? [];
      const contexts = linked.filter(t => (t.row?.remote ?? sessions.get(t.session.id)?.state.repo.remote) === "origin")
        .map(t => t.context);
      if (context?.cwd && (!state || state.repo.remote === "origin")) contexts.unshift(context);
      const allowed = raw => {
        const repo = resolveRemote(raw, saved);
        return !!repo && (!!repo.profile.slot || remoteKey(repo) === account ||
          (state && !state.repo.profile.slot && repo.profile.kind === "gitverse" &&
            repo.profile.site === state.repo.profile.site && repo.profile.api === state.repo.profile.api));
      };
      let origins;
      const targets = [], warnings = [];
      const discover = async () => {
        origins = await refreshOrigins(contexts, valid,
          (done, total) => status("Fetching origins… " + done + " / " + total), allowed);
        if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
        // Resolve saved spaces after fetch. Their source folder can have
        // fallen out of the bounded origin cache while they were inactive.
        const pinnedReviews = [];
        for (const target of linked) {
          try {
            const pinned = target.session ? sessions.get(target.session.id)?.state : savedReviewTarget(target.row, saved);
            if (!pinned) continue;
            pinnedReviews.push(pinned);
            const picker = typing && remoteKey(pinned.repo) === account && scope(target.context) === scope(context) ? state : null;
            targets.push({ ...target, repo: pinned.repo, pr: pinned.pr, picker, typing: picker && typing });
          } catch (error) {
            warnings.push(target.row.repo + " #" + target.row.number + " · " + error.message);
          }
        }
        return pinnedReviews;
      };
      let advanced = 0;
      const apply = async (data, previous, partial = false) => {
        recordVersions(data, previous);
        applyFresh(data, partial);
        for (const target of targets) {
          const { repo, pr, context } = target;
          if (!valid() || remoteKey(repo) !== remoteKey(data.repo)) continue;
          const card = data.cards.get(pr.number);
          if (!card || revision(card.pr) === revision(pr)) continue;
          try {
            const snapshot = origins.checked.get(JSON.stringify([context.on ?? null, context.cwd]));
            const raw = snapshot?.remotes.find(r => r.remote === "origin");
            const origin = raw && resolveRemote(raw, saved);
            if (repo.remote !== "origin" || !origin || remoteKey(origin) !== remoteKey(repo))
              throw new Error("Worktree unchanged. Check the project origin and Git fetch.");
            await advanceReview(target, data, card, valid);
            if (pr.head.sha !== card.pr.head.sha) advanced++;
          } catch (error) {
            warnings.push(repo.owner + "/" + repo.repo + " #" + pr.number + " · " + error.message);
          }
        }
      };
      const progress = (done, total, label, count, size) => {
        const detail = size ? " · " + label + " · PRs " + count + " / " + size : "";
        status("Refreshing repositories… " + done + " / " + total + detail);
      };
      const onOpen = (data, open, pages, api) => {
        const { repo } = data;
        preloadReviews(cx, { data, open, pages, saved, valid, comments: publishedRows,
          async load(pr, owners, current) {
            // Only let Git read a checkout whose origin this refresh verified.
            // Restored lists have no remote binding of their own.
            const verified = owners.filter(row => {
              const checked = origins.checked.get(JSON.stringify([row.on, row.cwd]));
              const origin = checked?.remotes.find(r => r.remote === "origin");
              const match = origin && resolveRemote(origin, saved);
              return match && remoteKey(match) === remoteKey(repo);
            });
            const owner = verified.find(row => !row.on) ?? verified[0];
            const ctx = owner && { space: JSON.parse(owner.id)[1], on: owner.on, cwd: owner.cwd };
            if (ctx && !repo.remote) {
              const local = await commitFiles(null, pr, ctx);
              if (local) return allFiles({ files: async () => ({ items: local }) }, pr, ctx, repo);
            }
            return allFiles({ files: (pr, page) => {
              if (!current()) throw new Error("Refresh superseded.");
              return api.files(pr, page, ctx);
            } }, pr, ctx, repo);
          },
        });
      };
      const result = await refreshRepositories(state, request, known, refreshDetails, apply, progress,
        { saved, discover, freshLists, onActive, onOpen, onPulls: progress,
          onPartial: (data, previous) => apply(data, previous, true) });
      warnings.push(...origins.issues);
      if (result.warning) warnings.push(result.warning);
      return { ...result, advanced, warning: warnings.length ? warnings.join(" · ") : undefined };
    } finally { status(null); }
  };
  return railHost?.background ? railHost.background(job) : job();
}

async function refreshReview(entry) {
  const request = await connection(entry);
  const { session, state } = entry;
  const { pr, warning, ...data } = await refreshAll(state, request, session.context);
  // A linked checkout was updated in place or deliberately skipped. Never
  // create a second space as a side effect of Refresh.
  if (session.worktree) {
    if (warning) throw new Error(warning);
    return;
  }
  if (pr?.number !== state.pr.number) {
    if (warning) throw new Error(warning);
    return;
  }
  const same = revision(pr) === revision(state.pr);
  // A comparison is immutable for a given pair of commits. Keep the tab,
  // selection, scroll position and any draft when that pair didn't change.
  const files = same ? session.files : await allFiles(request, pr, session.context, state.repo);
  requireCurrent(session);
  if (current(session.context) !== session) return;
  const next = { ...state, ...data, pr, cards: new Map(data.cards), needsInfo: false, restoredOnly: false };
  if (!same) present(session.context, next, files);
  remember(session.context, next);
  if (warning) throw new Error(warning);
}

// Share immutable patches across the picker and editor in this runtime.
// Bound both entry count and retained patch text. A short history of small
// updates shouldn't evict the full diff after two clicks.
const patches = new Map(), loadingPatches = new Map();
const commitLists = new Map(), loadingCommits = new Map();
let patchSize = 0;

async function patchRead(key, load, localOnly) {
  const hit = patches.get(key);
  if (hit) {
    patches.delete(key);
    patches.set(key, hit);
    return hit.page;
  }
  const pending = loadingPatches.get(key);
  if (pending) {
    const page = await pending;
    if (page || localOnly) return page;
    // The local preview missed. Join any foreground retry already started.
    return patchRead(key, load, false);
  }
  const task = (async () => {
    let page;
    try { page = await load(); }
    catch (error) { if (!localOnly) throw error; }
    if (!Array.isArray(page?.items) || page.items.length > 5000 ||
        page.items.some(file => !validPath(file?.filename))) return page;
    const size = page.items.reduce((n, file) => n + 128 + (file?.patch?.length ?? 0) +
      (file?.filename?.length ?? 0), 0);
    if (size <= 12000000) {
      patches.set(key, { size, page });
      patchSize += size;
      while (patches.size > 32 || patchSize > 12000000) {
        const first = patches.keys().next().value;
        patchSize -= patches.get(first).size;
        patches.delete(first);
      }
    }
    return page;
  })();
  loadingPatches.set(key, task);
  try { return await task; }
  finally { loadingPatches.delete(key); }
}

async function diffPage(ctx, repo, pr, page, load, localOnly = false) {
  if (!pr.base?.sha || !pr.head?.sha) return localOnly ? null : load();
  const key = reviewKey(ctx, repo, pr);
  const id = JSON.stringify(["page", key, repo.remote, pr.changed_files, pr.diff_refs?.head_sha, page]);
  const result = await patchRead(id, () => {
    const disk = page === 1 && cachedPatch(repo, pr);
    return disk ? disk.then(cached => cached ?? load()) : load();
  }, localOnly);
  if (key !== reviewKey(ctx, repo, pr)) throw new Error("Git accounts changed. Reopen Git reviews.");
  return result;
}

async function historyRead(ctx, repo, local, remote) {
  const key = repoKey(ctx, repo);
  const check = () => {
    if (key !== repoKey(ctx, repo)) throw new Error("Git accounts changed. Reopen Git reviews.");
  };
  let result;
  try {
    if (!ctx?.cwd || !repo.remote) throw new Error("Open the matching project to read its commit history.");
    result = await local();
  } catch (error) {
    if (!remote) throw error;
    check();
    const token = await credential(repo.profile);
    check();
    if (!token) throw new Error("Check your Git account.");
    result = await remote(provider(repo, token));
  }
  check();
  return result;
}

export async function reviewCommits(ctx, repo, pr) {
  const key = JSON.stringify([reviewKey(ctx, repo, pr), repo.remote, pr.merged, pr.changed_files]);
  if (commitLists.has(key)) return commitLists.get(key);
  if (loadingCommits.has(key)) return loadingCommits.get(key);
  const gitverse = repo.profile.kind === "gitverse";
  const task = historyRead(ctx, repo, async () => {
    // GitVerse returns today's target tip, including after a fast-forward.
    // Once it contains the PR, base..head no longer describes that request.
    const local = await prCommits(ctx, pr);
    if (gitverse && !local.length && (pr.merged || pr.changed_files > 0))
      throw new Error("The target already contains this request.");
    return local;
  }, (gitverse || repo.profile.kind === "server") && (api => api.prCommits(pr)));
  loadingCommits.set(key, task);
  try {
    const rows = await task;
    commitLists.set(key, rows);
    trim(commitLists, 8);
    return rows;
  } finally { loadingCommits.delete(key); }
}

export function reviewUpdates(ctx, repo, pr, discussion) {
  return updatesFor(repo, pr, discussion);
}

export async function comparisonFiles(ctx, repo, pr, spec, discussion, localOnly = false) {
  const key = reviewKey(ctx, repo, pr);
  let from, to, label;
  if (spec?.kind === "commit") {
    const commit = (await reviewCommits(ctx, repo, pr)).find(item => item.sha === spec.sha);
    if (!commit) throw new Error("That commit is not in this request.");
    from = commit.parents[0] ?? "";
    to = commit.sha;
    label = "Commit " + to.slice(0, 8);
  } else if (spec?.kind === "update") {
    const update = updatesFor(repo, pr, discussion).find(row => row.from === spec.from && row.to === spec.to);
    if (!update) throw new Error("This update is no longer available. Refresh the review.");
    ({ from, to } = update);
    label = from.slice(0, 8) + " → " + to.slice(0, 8);
  } else if (spec?.kind === "review" && repo.profile.kind === "gitverse") {
    const pair = discussion?.reviews?.items.map(row => sinceReview(pr, row))
      .find(row => row && row.from === spec.from && row.to === spec.to);
    if (!pair) throw new Error("That review is no longer available. Refresh the request.");
    ({ from, to } = pair);
    label = "Since review · " + from.slice(0, 8) + " → " + to.slice(0, 8);
  } else throw new Error("Select a commit or a review update.");
  // Authorize every selection above, even when a commit and an update
  // share the same ordered endpoints. Only the patch is common to both.
  const id = JSON.stringify(["range", repoKey(ctx, repo), repo.remote, pr.number, from, to]);
  const valid = () => key === reviewKey(ctx, repo, pr);
  const result = await patchRead(id, async () => {
    const fetchMissing = !localOnly && repo.profile.kind === "gitverse" && repo.remote === "origin" &&
      (ids => fetchReviewObjects(ctx, repo, ids, valid));
    const items = await historyRead(ctx, repo, () => compareCommits(ctx, from, to, fetchMissing),
      !localOnly && repo.profile.kind === "server" && from && (api => api.compareCommits(from, to)));
    // The provider's changed_files count describes the whole request.
    const files = await allFiles({ files: async () => ({ items }) }, { number: pr.number }, ctx, repo);
    return { items: files };
  }, localOnly);
  if (!valid()) throw new Error("Git accounts changed. Reopen Git reviews.");
  if (result) return { files: result.items, comparison: { kind: spec.kind, from, to, label } };
}

function setView(entry, view) {
  const { session } = entry;
  const { files, comparison } = view ?? { files: entry.fullFiles, comparison: null };
  entry.paths.clear();
  for (const file of files) entry.paths.set(file.filename, file);
  entry.unchangedLines = new WeakMap();
  // Deleted files come from the actual old endpoint even across rewrites.
  entry.viewPr = comparison && { head: { sha: comparison.to }, base: { sha: comparison.from },
    diff_refs: { head_sha: comparison.to, base_sha: comparison.from } };
  Object.assign(session, { files, comparison, version: session.version + 1 });
}

async function switchView(entry, spec, pickerRequest, firstPage, pickerState) {
  const { session, state } = entry;
  const version = session.version;
  const request = ++entry.choice;
  const check = () => {
    if (!pickerRequest) requireCurrent(session);
    if (get(session.id) !== session || session.version !== version || request !== entry.choice ||
        session.advancing || scope(reviewContext()) !== scope(session.context))
      throw new Error("Review changed. Select the comparison again.");
    if (globalThis[bridge]?.canAdvance?.(session) === false)
      throw new Error("Finish editing files or inline comments before changing comparisons.");
  };
  if (!spec && !session.comparison) return;
  check();
  // The picker may have loaded a newer discussion than the open editor.
  const source = pickerState ?? state;
  const view = spec && await comparisonFiles(session.context, source.repo, source.pr, spec, source.discussion);
  // Opening a single commit must not wait for the entire PR (or for a
  // potentially unavailable provider). Load it on the first return only.
  if (!spec && !entry.fullFiles) {
    const api = pickerRequest ?? await connection(entry);
    const files = await allFiles(api, state.pr, session.context, state.repo, firstPage);
    check();
    const rows = publishedRows(state.repo, state.pr);
    entry.fullFiles = files;
    entry.comments = rows && publishedIndex(rows, files);
  }
  check();
  setView(entry, view);
  setShared("git-reviews.changed", (shared("git-reviews.changed") ?? 0) + 1);
}

function register(ctx, state, fullFiles, updatedAt, id) {
  const { repo, pr } = state, files = fullFiles ?? [];
  recordVersions(state);
  // Keep the tree index private to this revision. Unchanged files can
  // receive comments in Files without appearing in the Changes list.
  const paths = new Map(files.map(file => [file.filename, file]));
  function requireProject() {
    requireCurrent(session);
    if (!entry.state.repo.remote)
      throw new Error("This repository has no matching project remote. Use Split to review the diff.");
  }
  const session = {
    id, context: ctx, number: pr.number, prefix: repo.profile.kind === "gitlab" ? "MR" : "PR",
    repo: state.info.full_name, base: pr.base.ref, head: pr.head.ref, title: pr.title || "#" + pr.number,
    updatedAt, files, version: 0, comparison: null,
    get updates() { return reviewUpdates(ctx, repo, entry.state.pr, entry.state.discussion); },
    async commits() {
      requireCurrent(session);
      const version = session.version;
      const rows = await reviewCommits(ctx, repo, entry.state.pr);
      requireCurrent(session);
      if (session.version !== version) throw new Error("Review updated. Reopen Commits.");
      return rows;
    },
    compare: spec => switchView(entry, spec),
    openReview() {
      requireCurrent(session);
      openOverlay({ mod: "gitverse", kind: "dialog", width: 1180, height: 0.9, props: { reviewId: id } });
    },
    mediaPreview(body) { return mediaPreview(body); },
    openComment(path, comment) {
      requireComment(session, path, comment);
      const key = Date.now().toString(36) + "-" + (++nextId);
      entry.commentPreview = { key, path, comment };
      openOverlay({ mod: "gitverse", kind: "dialog", width: 860, height: 0.8,
        props: { reviewId: id, commentKey: key } });
    },
    fileAt: path => paths.get(path),
    async resolveFile(path) {
      if (!paths.has(path)) {
        const slash = path.lastIndexOf("/");
        await session.folder(slash < 0 ? "" : path.slice(0, slash));
      }
      return paths.get(path);
    },
    async folder(path = "") {
      requireProject();
      const version = session.version;
      const children = await reviewFolder(ctx, entry.viewPr ?? entry.state.pr, path);
      requireProject();
      if (session.version !== version) throw new Error("Review updated. Reopen this folder.");
      for (const child of children) {
        if (child.dir) continue;
        const filename = path ? path + "/" + child.name : child.name;
        if (!paths.has(filename)) paths.set(filename, { filename, status: "unchanged" });
      }
      return children;
    },
    async source(file) {
      requireProject();
      if (!file || paths.get(file.filename) !== file) throw new Error("Select a file from this review.");
      const version = session.version;
      const source = await reviewSource(ctx, entry.viewPr ?? entry.state.pr, file);
      requireProject();
      if (session.version !== version) throw new Error("Review updated. Reopen this file.");
      if (file.status === "unchanged") {
        // Keep only the bounds of the verified Git blob, never its contents.
        let lines = source && !source.endsWith("\n") ? 1 : 0;
        for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) lines++;
        entry.unchangedLines.set(file, lines);
      }
      return source;
    },
    comment: (body, target) => postLine(entry, body, target),
    discussLine: (body, target) => postLine(entry, body, target, true),
    refresh: () => entry.refreshing ??= refreshReview(entry).finally(() => { entry.refreshing = null; }),
  };
  const entry = { session, paths, fullFiles, choice: 0, key: repoKey(ctx, repo), state, unchangedLines: new WeakMap() };
  const cached = publishedRows(repo, pr);
  if (cached && fullFiles) entry.comments = publishedIndex(cached, fullFiles);
  Object.defineProperty(session, "comments", { get() {
    shared("git-reviews.comments");
    return session.comparison ? undefined : entry.comments;
  } });
  const batch = editorReview(entry);
  Object.defineProperty(session, "batch", { get() {
    const { pr } = entry.state;
    if (session.comparison || (!batch.active && (pr.state === "closed" || pr.merged))) return null;
    return batch;
  } });
  id ??= modes.savedId(session, state) ?? (Date.now().toString(36) + "-" + (++nextId));
  session.id = id;
  sessions.set(id, entry);
  return session;
}

function present(ctx, state, files, full, view, path) {
  if (!canOpenEditor(ctx) || scope(reviewContext()) !== scope(ctx)) throw new Error("Switch back to the original project.");
  const { id } = register(ctx, state, files, state.updatedAt);
  if (view) setView(sessions.get(id), view);
  activate(id, true, full, path);
  // Keep every space's active review, even when another space is busy.
  for (const key of sessions.keys()) {
    if (sessions.size <= 8) break;
    if (!modes?.has(key) && key !== id) sessions.delete(key);
  }
  for (const [key, id] of selected) if (!sessions.has(id)) selected.delete(key);
}

export async function showInChanges(ctx, state, request, full = false, spec = null, { path, firstPage } = {}) {
  const key = repoKey(ctx, state.repo);
  recordVersions(state);
  const matches = [...sessions.values()].reverse().filter(entry => entry.key === key && entry.session.number === state.pr.number);
  // A force push can prevent a fast-forward. Its update is still viewable
  // inside the existing worktree without changing that worktree's revision.
  const entry = matches.find(item => revision(item.state.pr) === revision(state.pr)) ??
    ((spec?.kind === "update" || spec?.kind === "review") && matches.find(item => item.session.worktree));
  if (entry) {
    if (scope(reviewContext()) !== scope(ctx)) throw new Error("Switch back to the original project.");
    await switchView(entry, spec, request, firstPage, state);
    activate(entry.session.id, true, full, path);
    return;
  }
  const view = spec && await comparisonFiles(ctx, state.repo, state.pr, spec, state.discussion);
  const files = view && (!firstPage || firstPage.hasMore) ? null :
    await allFiles(request, state.pr, ctx, state.repo, firstPage);
  if (repoKey(ctx, state.repo) !== key) throw new Error("Git accounts changed. Reopen Git reviews.");
  present(ctx, state, files, full, view, path);
}
