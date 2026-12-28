import { loadProjectIcons, projectIcon } from "./project-icons.js";
// A lazy file browser for the focused pane's folder, with file previews and editable document tabs.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, home, pickFolder, readTextFile, watchFolder, theme, settings, window, checking, nextCommand, props, run, shared, setShared } from "herdr";

import { absolute, canResolve, cursorPosition, definition, grammarTokens, LanguageService, pythonProject, renderMermaid } from "./navigation.js";

import { languageOptions, pinnedServer, ServerPicker } from "./server-picker.js";
import { FileEdit, diskText, editorText, readDraft } from "./edit.js";
import { EditorMenu } from "./editor-menu.js";
import { FileFind } from "./find.js";
import { CompletionMenu } from "./completion.js";
import { SourcePreview } from "./preview.js";
import { ImagePreview, isRaster, primeImage } from "./image-preview.js";
import { fencedTokens, sourceColors } from "./syntax.js";
import { ReferencePeek } from "./references.js";
import { DocumentGit } from "./git-lines.js";
import { GitTree, byName, pathKey, strongerMark } from "./git-tree.js";
import { treeStatus } from "./tree-status.js";
import { TreeActions } from "./tree-actions.js";
import { SourceControl, reviewDocument, reviewModes, worktreeModes, selectReviewChanges } from "./source-control.js";
import { ReviewTree, reviewEnvRow } from "./review-tree.js";
import { ReviewEnv } from "./review-env.js";
import { SplitDiff, revision } from "./split-diff.js";

// Share scans between Files copies only. The stock panels don't expect ignored paths.
const scans = new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status",
            "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

// The pane id survives tab renames, moves and app restarts.
const fileIndex = () => shared("files-code.documents") ?? {};
const editors = new Set();
// The optional renderer is mounted once in the layout's command row.
const markdownProvider = () => globalThis[Symbol.for("herdr.files-code.markdown")];
const markdownTools = () => ({ fencedTokens, sourceColors, renderMermaid });
const reviewsBridge = Symbol.for("herdr.files-code.reviews");
const reviews = () => globalThis[Symbol.for("herdr.git-reviews")];
const reviewTabs = new Set();
const reviewForms = new Set();
// Files keeps the reviewed tree visible while editing. The user's choice of
// tree is independent of the view in Changes and belongs to this revision.
const fileWorktrees = new WeakSet();
const showReviewTree = session => !!session && (!session.branch || !session.worktree || !fileWorktrees.has(session));
let pendingReviewMode;
// All editor copies in a space share its jump history. A newly focused pane
// consumes the requested position once its own buffer is ready.
const jumpHistories = new Map();
let pendingJump = null;
// One-shot handoff from the tree to the new pane. File contents stay in memory.
let readyFile = null;

function languageChanged(rich) {
  return (rich.selectionKey && rich.pinned !== pinnedServer(rich.selectionKey)) ||
    (rich.envKey && rich.interpreter !== (shared("files-code.pythonEnvironments")?.[rich.envKey]?.interpreter ?? null));
}

// Replacing the preview tab destroys its view. Hand the last clean render
// to the next view only after it has read and checked the document again.
const recentPreviews = new Map();
const previewBudget = 1000000;

function rememberPreview(key, rich) {
  if (rich.source.length > 400000 || rich.lines.length > 20000) return;
  const data = rich.snapshot();
  // Budget for the row indexes and token arrays as well as the source.
  // Count spans by row length so even dense files cost one pass over rows.
  let weight = data.source.length + 16 * data.lines.length;
  for (const rows of [data.tokens, data.semantic, data.fallback, data.runCache])
    for (const row of rows) if (row) weight += 4 * row.length;
  if (weight > previewBudget) return;
  recentPreviews.delete(key);
  recentPreviews.set(key, { data, weight });
  let total = 0;
  for (const entry of recentPreviews.values()) total += entry.weight;
  for (const [oldest, entry] of recentPreviews) {
    if (recentPreviews.size <= 12 && total <= previewBudget) break;
    total -= entry.weight;
    recentPreviews.delete(oldest);
  }
}

function takePreview(key, source) {
  const cached = recentPreviews.get(key)?.data;
  if (!cached) return;
  recentPreviews.delete(key);
  if (cached.source === source && !languageChanged(cached)) return cached;
}

const inside = (path, parent) => path === parent || path.startsWith(parent + "/");
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));

function movedDocument(doc, from, to) {
  const move = path => inside(path, from) ? to + path.slice(from.length) : path;
  const root = move(doc.root), path = move(absolute(doc.root, doc.file));
  return { root, on: doc.on, file: path.startsWith(root.replace(/\/$/, "") + "/")
    ? path.slice(root.replace(/\/$/, "").length + 1) : path };
}

function activeSpace() { return spaces().find(space => space.active); }

function standIn(cwd, folders = shared("remote.folders") ?? {}) {
  const path = cwd && Object.keys(folders).find(folder => inside(cwd, folder));
  return path ? { path, ...folders[path] } : null;
}

// Changing the comparison increments session.version, but only a new
// checkout revision should invalidate working files, scans and Git diffs.
const checkoutRevision = session => session?.headSha ?? session?.version;

// The provider stays bound to the original clone. File and Git operations
// in an attached PR space must use its verified worktree, even from a diff
// tab whose props still refer to the original comparison.
function reviewLocation(session, space) {
  return session.worktree && session.branch
    ? { cwd: session.worktree, on: session.context.on ?? null, space, reviewId: session.id,
        ...(checkoutRevision(session) != null && { reviewVersion: checkoutRevision(session) }) }
    : session.context;
}

function location(previous) {
  const space = activeSpace(), f = focused();
  const review = reviews()?.mode?.(space?.id);
  if (review) return reviewLocation(review, space.id);
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const cwd = pane?.cwd || f?.cwd || space?.folder;
  const folders = shared("remote.folders") ?? {};
  const localStandIn = !space?.machine && standIn(space?.folder, folders);
  const machine = space?.machine || localStandIn?.machine;
  const document = pane?.mod === "files-code" && fileIndex()[pane.pane];
  if (machine) {
    // A file tab keeps its own host. The tree follows the space's host selection
    // even when the focused tab is an editor from the other side.
    const remoteRoot = localStandIn?.root || (document?.on === machine && document.root)
      || (f?.terminal && on === machine && cwd) || (previous?.space === space.id && previous.remoteRoot) || space.folder;
    const localBase = localStandIn?.path || Object.keys(folders).find(path =>
      folders[path].machine === machine && folders[path].root === space.folder) || home();
    const local = localStorage.getItem("tree-host:" + space.id) === "local";
    const root = local ? localStorage.getItem("tree-folder:" + space.id) || localBase : remoteRoot;
    return { cwd: root, on: local ? null : machine, space: space.id, machine, localBase, remoteRoot, standIn: Boolean(!local && localStandIn) };
  }
  if (pane?.mod === "files-code") {
    if (document) return { cwd: document.diff?.cwd ?? document.root, on: document.on, space: space?.id };
    // The focused pane is published before its document registration.
    if (previous && previous.space === space?.id)
      return { cwd: previous.cwd, on: previous.on, space: previous.space };
  }
  const remote = !on && standIn(cwd, folders);
  if (remote) return { cwd: remote.root, on: remote.machine, space: space?.id, standIn: true };
  return { cwd, on, space: space?.id };
}
function filePane(space, path, on, preferred) {
  const index = fileIndex();
  const tabs = new Map(space.tabs.map(tab => [tab.id, tab]));
  const matches = panes().filter(pane => {
    const tab = tabs.get(pane.tab), doc = index[pane.pane];
    if (pane.mod !== "files-code" || !tab || doc?.diff) return false;
    // A tab title alone cannot distinguish identical paths on the two hosts.
    if (!doc) return !space.machine && !standIn(space.folder) && !on && pathKey(tab.name) === pathKey(path);
    if ((doc.on ?? null) !== (on ?? null)) return false;
    return pathKey(absolute(doc.root, doc.file)) === pathKey(path) || (pane.pane === preferred &&
      doc.currentFile && pathKey(absolute(doc.root, doc.currentFile)) === pathKey(path));
  });
  return matches.find(pane => pane.pane === preferred) ?? matches[0];
}

function focusFile(pane) {
  run("pane.focus", { pane: pane.pane });
  run("files-code.reopen");
}

function focusTreeFile(space, pane) {
  // Keep an existing editor (including its draft) in its original tab.
  const shown = unpinnedFilePane(space.tabs.find(t => t.active));
  const replace = shown && shown.tab !== pane.tab && fileIndex()[shown.pane]?.diff;
  focusFile(pane);
  if (replace) run("tab.close", { id: shown.tab });
}

const diffName = doc => absolute(doc.root, doc.file) + " (" + revision(doc.diff) + ")";

function sourceLocation(previous) {
  const focus = focused(), doc = fileIndex()[focus?.pane];
  const review = reviews()?.mode?.(focus?.space);
  if (review) return reviewLocation(review, focus.space);
  // A comparison keeps the parent project in the panel even in a submodule.
  if (doc) return { cwd: doc.diff?.cwd ?? doc.root, on: doc.on, space: focus.space };
  return location(previous);
}

function openDiff(doc, cx, pin = false) {
  const space = activeSpace();
  if (!space) return;
  const review = reviews()?.mode?.(space.id);
  if (review && doc.diff.kind !== "review") {
    if (!worktreeFile(review, doc)) return;
    doc = { ...doc, diff: { ...doc.diff, reviewId: review.id, reviewBranch: review.branch } };
  }
  const docs = fileIndex();
  const existing = panes().find(p => {
    const d = docs[p.pane];
    return d?.diff && space.tabs.some(t => t.id === p.tab) && d.on === doc.on &&
      d.root === doc.root && d.file === doc.file && d.diff.kind === doc.diff.kind &&
      d.diff.reviewId === doc.diff.reviewId && (d.diff.commit ?? null) === (doc.diff.commit ?? null);
  });
  if (existing) {
    if (doc.diff.kind === "review")
      pendingReviewMode = { pane: existing.pane, full: !!doc.diff.full, line: doc.diff.line };
    run("pane.focus", { pane: existing.pane });
    if (pin) markTab(space.id, existing.tab, "pinned");
    run("files-code.refresh_diff");
    return;
  }
  // Leave the comparison unmarked so only the active one can be reused.
  openTab(space, { path: diffName(doc), props: doc }, { focus: true, kind: pin ? "pinned" : undefined }, cx);
}

// Local tabs can have a nested project root or an absolute navigation target.
// Only map paths on the reviewed machine and inside this checkout.
function reviewPath(session, doc) {
  if (!doc?.file || (doc.on ?? null) !== (session.context.on ?? null)) return;
  const file = pathKey(absolute(doc.root, doc.currentFile ?? doc.file));
  for (const root of [session.worktree, session.context.cwd]) {
    if (!root) continue;
    const prefix = pathKey(root).replace(/\/$/, "") + "/";
    if (!file.startsWith(prefix)) continue;
    const path = file.slice(prefix.length);
    if (!/[\x00-\x1f\\]/.test(path) && path.split("/").every(part => part && part !== ".." && part !== ".")) return path;
  }
}

const privateReviewPath = path => /^(?:\.env|\.herdr-env-[a-f0-9]+|\.herdr-(?:[a-f0-9]{16}){1,2})$/i.test(path);

function worktreeFile(session, doc) {
  if (!session?.branch || !session.worktree || doc.root !== session.worktree) return false;
  const path = reviewPath(session, doc);
  if (!path || privateReviewPath(path) || path.split("/").some(part => part.toLowerCase() === ".git")) return false;
  return pathKey(absolute(doc.root, doc.currentFile ?? doc.file)) === pathKey(absolute(session.worktree, path));
}

// Git can check the index and disk, but a hidden pane may still hold a
// newer buffer or a comment addressed to a line in the previous revision.
function canAdvance(session) {
  const root = session.worktree && pathKey(session.worktree).replace(/\/$/, "") + "/";
  const belongs = (path, on) => root && path && (on ?? null) === (session.context.on ?? null) &&
    pathKey(path).startsWith(root);
  for (const { edit } of editors) {
    if ((edit?.dirty || edit?.saving) && belongs(edit.path, edit.on)) return false;
  }
  if (root) {
    const docs = fileIndex();
    for (const { pane } of panes()) {
      const doc = docs[pane];
      if (belongs(doc?.unsaved?.path, doc?.on)) return false;
    }
  }
  for (const view of [...reviewTabs, ...reviewForms]) {
    const env = view.reviewEnv;
    if (env?.session?.id === session.id && (env.dirty || env.saving)) return false;
    if (view.diff?.doc?.diff?.reviewId === session.id && view.diff.busy) return false;
    for (const diff of [view.diff, view.snapshot?.view]) {
      if (diff?.doc?.diff?.commit === session.id && (diff.busy || diff.message?.value().trim())) return false;
    }
  }
  return true;
}

function openReviewResult(session, request, cx, navigate) {
  const { doc, space, target } = request;
  if (!worktreeFile(session, doc) || reviewPath(session, doc) !== doc.file ||
      focused()?.space !== space || reviews()?.mode?.(space) !== session) return;
  navigate(activeSpace(), { root: session.worktree, on: session.context.on, file: doc.file }, target, cx);
  run("files-code.search-focus");
}

// Open a real editor tab in the review space. Leave the immutable comparison
// and any pending line comments in their own tab.
function worktreeDocument(session, file) {
  if (session.comparison) return;
  const doc = { root: session.worktree, on: session.context.on, file: file.filename };
  if (["D", "removed", "deleted"].includes(file.status) || !worktreeFile(session, doc)) return;
  return doc;
}

// A reviewer may already have inserted lines in the editor or committed
// changes. Only relocate a jump when the reviewed line has one clear match.
function reviewJump(target, source) {
  if (target?.reviewText == null) return target;
  const { reviewText, ...position } = target;
  const lines = source.split("\n");
  if (reviewText.trim() && lines[position.line] !== reviewText) {
    const index = lines.indexOf(reviewText);
    if (index >= 0 && index === lines.lastIndexOf(reviewText)) position.line = index;
  }
  position.line = Math.min(position.line, lines.length - 1);
  return position;
}

// Review tabs use the normal comparison identity and pinning rules. Keep the
// patch out of Herdr's persisted tab props and document index.
function openReview(session, full, preferred) {
  const api = reviews(), here = activeSpace()?.id;
  if (api?.mode?.(here) !== session || api.get(session.id) !== session) return;
  const pane = focused()?.pane, current = fileIndex()[pane];
  // Refreshing an open review keeps its current presentation.
  full ??= [...reviewTabs].find(tab => tab.paneId === pane)?.diff.full ?? !!current?.diff?.full;
  run("layout.select", { stack: "work-center", child: "main" });
  run("layout.select", { stack: "panel-body", child: full ? "files" : "changes" });
  run("layout.show", { id: "panel" });
  if (full) fileWorktrees.delete(session);
  else if (session.branch) selectReviewChanges(session);
  const path = current && (current.root === session.context.cwd || current.root === session.worktree) &&
    (current.on ?? null) === (session.context.on ?? null)
    ? current.currentFile ?? current.file : null;
  const entry = session.files.find(f => f.filename === (preferred ?? path)) ?? session.files.find(f => f.patch) ?? session.files[0];
  if (entry) openDiff(reviewDocument(session, entry, full));
}

// Only dismiss new, unpinned single-file previews. A split, a pending
// comment, a terminal and anything already open before review all survive.
function dismissReview(space, before) {
  const live = panes(), marks = tabKinds();
  const remaining = new Set(space.tabs.map(t => t.id));
  for (const view of reviewTabs) {
    const pane = live.find(p => p.pane === view.paneId);
    if (!pane || remaining.size <= 1 || !remaining.has(pane.tab) || before.has(pane.tab)) continue;
    if (marks[pane.tab]?.kind === "pinned" || live.some(p => p.tab === pane.tab && p !== pane)) continue;
    if ([view.diff, view.snapshot?.view].some(diff => diff?.busy || diff?.message?.value())) continue;
    remaining.delete(pane.tab);
    run("tab.close", { id: pane.tab });
  }
}

// As in VS Code, a clicked file opens as a preview that the next click reuses;
// dragging it to the tab bar, double-clicking or editing pins it. Unmarked file
// tabs are reused only while shown. { [tab]: { space, kind } }
const tabKinds = () => shared("files-code.tabs") ?? {};
// The tree's drag in progress; the tab bar (code-tabs) drops it into a new tab.
const DRAG = Symbol.for("herdr.files-code.drag");

// Older versions pinned every comparison automatically. Clear only those
// marks once, before the tab bar starts accepting explicit pins on diffs.
function enableDiffPreviews() {
  if (shared("files-code.diff-previews")) return;
  const docs = fileIndex(), marks = { ...tabKinds() };
  for (const p of panes()) {
    if (docs[p.pane]?.diff && marks[p.tab]?.kind === "pinned") delete marks[p.tab];
  }
  setShared("files-code.tabs", marks);
  setShared("files-code.diff-previews", true);
}

function markTab(spaceId, tabId, kind) {
  const all = spaces(), next = {};
  for (const [id, mark] of Object.entries(tabKinds())) {
    if (id === tabId || (kind === "preview" && mark.kind === "preview" && mark.space === spaceId)) continue;
    const space = all.find(s => s.id === mark.space);
    // Keep marks while another machine's layout is away; drop closed tabs.
    if (space ? space.tabs.some(t => t.id === id) : mark.space.includes("/")) next[id] = mark;
  }
  next[tabId] = { space: spaceId, kind };
  setShared("files-code.tabs", next);
}

function unpinnedFilePane(tab) {
  if (!tab || tabKinds()[tab.id]?.kind === "pinned") return null;
  const own = panes().filter(p => p.tab === tab.id);
  return own.length === 1 && own[0].mod === "files-code" ? own[0] : null;
}

function reusable(space, tab) {
  const pane = unpinnedFilePane(tab);
  if (!pane) return false;
  const view = [...editors].find(v => v.paneId === pane.pane);
  if (view) return !view.edit?.dirty && !view.edit?.saving;
  const doc = fileIndex()[pane.pane];
  if (doc?.diff) return Boolean(tab.active);
  // Not mounted since the app started: a draft from an earlier session still counts.
  return !readDraft("edit-draft:" + JSON.stringify(doc ? [doc.on, absolute(doc.root, doc.file)] : [space.machine, tab.name]));
}

function previewTab(space) {
  const shown = space.tabs.find(t => t.active);
  if (reusable(space, shown)) return shown;
  const preview = space.tabs.find(t => tabKinds()[t.id]?.kind === "preview");
  return reusable(space, preview) ? preview : null;
}

// tab.new reports no id: the new tab is the one by that name its space didn't have.
function withNewTab(spaceId, name, before, cx, then, tries = 0) {
  const tab = spaces().find(s => s.id === spaceId)?.tabs.find(t => !before.has(t.id) && t.name === name);
  if (tab) then(tab);
  else if (tries < 40) cx.timer.after(25, cx => withNewTab(spaceId, name, before, cx, then, tries + 1));
}

// A file tab at `index` (1 = first), or in place of `replace`. Created before
// the old one closes: closing a space's last tab would close the space.
function openTab(space, request, { focus, replace, index, kind }, cx) {
  const before = new Set(space.tabs.map(t => t.id));
  const at = replace ? space.tabs.findIndex(t => t.id === replace.id) + 1 : index;
  run("tab.new", { space: space.id, mod: "files-code", name: request.path, props: request.props, focus });
  if (!at && !replace && !kind) return;
  withNewTab(space.id, request.path, before, cx, tab => {
    if (at) run("tab.move", { id: tab.id, index: at });
    if (replace) run("tab.close", { id: replace.id });
    if (kind) markTab(space.id, tab.id, kind);
  });
}

function dropFile(drag, spaceId, index, cx) {
  const space = spaces().find(s => s.id === spaceId);
  if (!space) return;
  const existing = filePane(space, drag.path, drag.props.on);
  if (existing) {
    focusFile(existing);
    markTab(space.id, existing.tab, "pinned");
  } else openTab(space, drag, { focus: true, index, kind: "pinned" }, cx);
}

const isSvg = path => /\.svg$/i.test(path);

// A PR can contain links pointing into the original checkout or the
// private environment copy. Only edit regular files inside this worktree.
async function checkReviewFile(root, path, on, branch = "") {
  const check = String.raw`
from pathlib import Path
import stat, subprocess, sys
root, path, branch = sys.argv[1:]
base, file = Path(root), Path(path)
parts = file.relative_to(base).parts
info = file.lstat()
if (not parts or any(p.lower() in (".git", "..") for p in parts) or parts[0].lower() == ".env" or
        file.resolve(strict=True) != file or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1):
    sys.exit(1)
if branch:
    ref = subprocess.check_output(["git", "--no-optional-locks", "symbolic-ref", "HEAD"], cwd=root)
    if ref.decode().strip() != "refs/heads/" + branch:
        sys.exit(1)
`;
  const result = await exec("python3", ["-IBS", "-c", check, root, path, branch], { on, timeout: 10000 });
  if (result.code !== 0) throw new Error("Check the file path and review branch in this worktree.");
}

async function readDocument(path, on, reviewRoot) {
  if (reviewRoot) {
    try { await checkReviewFile(reviewRoot, path, on); }
    catch { return { raw: null, blocked: true, error: "Open a regular file inside the review worktree." }; }
  }
  // Raster files bypass the UTF-8 reader. ImagePreview handles loading.
  if (isRaster(path)) return { imageOnly: true };
  try { return { raw: await readTextFile(path, { on }) }; }
  catch (error) { return { raw: null, error: String(error) }; }
}

const PER_FOLDER = 500, TOTAL = 5000;
const RECENT_TREES = 5, FOLDER_BATCH = 4;

async function directory(path, on, review = false) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) if (-not (Test-Path -LiteralPath $p -PathType Container)) { exit 3 }; @{ repo=(Test-Path -LiteralPath ([IO.Path]::Combine($p,'.git'))); entries=@(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | " + (review ? "Where-Object { -not $_.LinkType } | " : "") + "Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; target=$(if (-not $_.PSIsContainer -and $_.LinkType -and $_.Target) { [IO.Path]::GetFullPath([IO.Path]::Combine($_.DirectoryName, $_.Target[0])) }); dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) } | ConvertTo-Json -Depth 4 -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code === 3) return null;
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    return JSON.parse(r.stdout);
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  // Emit kind/name pairs followed by the file links' targets in the same
  // order. Running realpath once per link can dominate a large directory.
  const script = `
    dir=$1
    [ -d "$dir" ] || exit 3
    if [ -e "$dir/.git" ]; then printf '1\\0'; else printf '0\\0'; fi
    n=0
    links=
    for p in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
      [ -e "$p" ] || [ -L "$p" ] || continue
      name=\${p##*/}
      [ "$name" = .git ] && continue
      ${review ? '[ -L "$p" ] && continue' : ""}
      if [ -d "$p" ]; then kind=d
      elif [ -L "$p" ] && [ -f "$p" ]; then kind=l; links="$links$name/"
      else kind=f; fi
      printf '%s\\0%s\\0' "$kind" "$name"
      n=$((n+1))
      [ "$n" -gt ${PER_FOLDER} ] && break
    done
    [ -d "$dir" ] || exit 3
    printf '\\0'
    [ -n "$links" ] && command -v realpath >/dev/null || exit 0
    # Only slash separates names. Disable globbing and build argv once.
    cd "$dir" || exit 3
    set -f
    IFS=/
    set -- $links
    unset IFS
    # Keep trailing newlines with a sentinel. Fall back to individual NUL
    # records for multiline targets and realpath versions taking one path.
    if [ "$#" -gt 1 ] && targets=$(realpath -- "$@" 2>/dev/null && printf .) &&
       [ "$(printf %s "$targets" | wc -l)" -eq "$#" ]; then
      printf %s "\${targets%.}" | LC_ALL=C tr '\\n' '\\000'
    else
      for p do realpath "./$p" 2>/dev/null; printf '\\0'; done
    fi`;
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code === 3) return null;
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  let target = fields.indexOf("", 1) + 1;
  for (let i = 1; fields[i]; i += 2) {
    out.push({ name: fields[i + 1], dir: fields[i] === "d",
      target: fields[i] === "l" ? (fields[target++] ?? "").replace(/\n$/, "") : "" });
  }
  return { repo: fields[0] === "1", entries: out };
}

export default class Files extends View {
  init(_props, cx) {
    const options = props();
    if (options?.reviewEnv && !checking()) {
      this.reviewEnv = new ReviewEnv(options, cx);
      reviewForms.add(this);
      cx.spawn(async cx => {
        for (;;) if (await nextCommand() === "save") this.reviewEnv.save(cx);
      });
      return;
    }
    if (options?.sourceControl || options?.diff) {
      if (checking()) return;
      enableDiffPreviews();
      loadProjectIcons(cx);
      const open = (doc, cx, line = 0, reviewText) => {
        const space = activeSpace(), session = reviews()?.mode?.(space?.id);
        if (!space) return;
        if (doc.diff?.kind === "review") {
          if (session?.id !== doc.diff.commit || !this.selected()) return;
          const entry = session.fileAt(doc.file);
          doc = entry && worktreeDocument(session, entry);
          if (!doc) return;
        }
        if (session && !worktreeFile(session, doc)) return;
        const { root, on, file } = doc;
        this.navigate(space, { root, on, file }, { line, character: 0, reviewText }, cx);
      };
      if (options.diff) {
        this.document = options;
        this.bindDocument();
        this.diff = new SplitDiff(options, open, cx, () => this.pin());
        this.diff.readOnly = () => this.reviewLocked() || !!this.activeReview()?.advancing;
        if (options.diff.kind === "review") reviewTabs.add(this);
        else if (options.diff.reviewId) {
          reviewForms.add(this);
          this.worktreeDiffVersion = checkoutRevision(this.activeReview());
        }
        cx.timer.every(5000, cx => {
          if (!options.diff.commit && !this.diff.request && this.selected() && !this.reviewLocked() && window()?.active !== false)
            this.diff.refresh(cx);
        });
      } else this.control = new SourceControl(sourceLocation, openDiff, open, cx);
      cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (this.reviewCommand(command, cx)) continue;
          if (command === "focus") (this.control ?? this.diff).handle.focus();
          if (command === "refresh_changes" && this.control) this.control.refresh(cx, true);
          if (!this.diff || !this.selected()) continue;
          if (command === "refresh_diff") {
            if (pendingReviewMode?.pane === this.paneId) {
              const { full, line } = pendingReviewMode;
              pendingReviewMode = null;
              this.diff.setFull(full, cx);
              if (line != null) this.diff.seek(line, cx);
            }
            this.diff.refresh(cx);
          }
          if (command === "next_change" || command === "previous_change") this.diff.step(command === "next_change" ? 1 : -1, cx);
        }
      });
      return;
    }
    // Project Search replaces the tree in the stack. Only this zero-height
    // copy handles its requests, even with multiple editor panes visible.
    if (props()?.searchBridge) {
      this.searchBridge = true;
      if (!checking()) this.reviewBridge = globalThis[reviewsBridge] = {
        open: openReview, dismiss: dismissReview, canAdvance, renderMermaid: payload => renderMermaid(payload),
        markdownTools,
      };
      if (!checking()) cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (command === "search-project") {
            const view = [...editors].find(v => v.selected() && !v.reviewLocked());
            const range = view?.edit?.state.selected_range();
            const query = range ? view.source.slice(range.start, range.end) : "";
            if (query && !/[\r\n]/.test(query)) setShared("project-search.toggle-ask", { query, at: Date.now() });
            run("project-search.toggle");
          }
          if (command === "search-result") {
            const request = shared("project-search.result"), space = activeSpace();
            if (!request) continue;
            setShared("project-search.result", null);
            if (space?.id !== request.space || Date.now() - request.at > 10000) continue;
            const api = reviews(), session = api?.mode?.(space.id);
            if (session) {
              openReviewResult(session, request, cx, this.navigate.bind(this));
              continue;
            }
            if (api?.isReviewFolder?.(request.doc.root, request.doc.on)) continue;
            this.navigate(space, request.doc, request.target, cx);
            // A second hit in the focused document doesn't switch tabs.
            run("files-code.search-focus");
          }
        }
      });
      return;
    }
    if (props()?.serverPicker && !checking()) { this.serverMenu = new ServerPicker(props().serverPicker, cx); return; }
    this.saved = new Map();
    this.recentTrees = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.gitTree = new GitTree();
    this.handle = cx.focus_handle();
    this.document = props()?.file ? props() : null;
    if (!this.document) this.actions = new TreeActions(this, openDiff);
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (this.reviewCommand(command, cx)) continue;
        if (command === "reopen" && this.document && this.selected() && this.file !== this.document.file) {
          this.show(this.document.file, cx);
        }
        if (command === "markdown" && this.selected() && this.canRenderMarkdown()) this.togglePreview(cx);
        if (command === "save" && this.selected()) this.edit?.save(cx);
        if ((command === "find" || command === "replace") && this.selected()) this.openFind(cx, command === "replace");
        if (command === "definition" && this.selected()) this.jump(cx);
        if (command === "references" && this.selected()) this.jump(cx, "references");
        if (command === "complete" && this.selected() && !this.rendered) this.completion?.trigger(cx);
        if (command === "back" && this.selected()) this.back(cx);
        if ((command === "next_change" || command === "previous_change") && this.selected() && this.rich && !this.plain) {
          if (this.rendered) this.togglePreview(cx);
          this.rich.stepPeek(command === "next_change" ? 1 : -1, cx);
        }
        if (command === "search-focus" && this.selected()) {
          if (this.rendered) this.handle.focus();
          else this.edit?.state.focus();
          cx.notify();
        }
        if (command === "focus") {
          const panel = this.editorMenu || this.rich?.references || (this.rendered && !this.markdown?.active);
          (panel ? this.handle : this.edit?.state ?? this.handle).focus();
        }
      }
    });
    if (this.document) {
      SourcePreview.bindKeys(cx);
      FileFind.bindKeys(cx);
      editors.add(this);
      const { root, file, on } = this.document;
      this.root = root; this.on = on;
      this.context = { cwd: root, on };
      this.bindDocument();
      const homeKey = this.keyFor(file);
      this.resumeKey = "edit-resume:" + homeKey;
      const resume = localStorage.getItem(this.resumeKey);
      const legacy = readDraft(homeKey);
      // Older versions kept a navigated file's draft under its tab's original path.
      if (legacy?.file && legacy.file !== file) {
        const key = this.keyFor(legacy.file);
        if (!readDraft(key)) localStorage.setItem(key, JSON.stringify(legacy));
        localStorage.removeItem(homeKey);
      }
      const first = resume && readDraft(this.keyFor(resume)) ? resume : legacy?.file ?? file;
      let initial;
      if (readyFile && readyFile.space === focused()?.space && readyFile.path === absolute(root, file)
          && readyFile.props.on === on) {
        if (first === file) initial = readyFile.result;
        readyFile = null;
      }
      this.show(first, cx, null, false, initial);
      cx.timer.every(5000, cx => {
        if (!this.selected() || !this.rich || this.reviewLocked()) return;
        if (!this.picture) this.refreshLanguageServer(cx);
        if (window()?.active !== false) this.refreshDocument(cx);
      });
      return;
    }
    this.reviewScroll = VirtualListScrollHandle.new();
    loadProjectIcons(cx);
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  bindDocument() {
    // Herdr mounts a tab mod when it is shown. On a reload a hidden
    // copy can also be reconstructed, so match the file before binding.
    const f = focused();
    if (!f?.pane) return;
    const pane = panes().find(p => p.pane === f.pane);
    if (pane?.mod !== "files-code") return;
    const index = fileIndex(), known = index[pane.pane];
    const { root, file, on, diff } = this.document;
    if (known) {
      if (known.root === root && known.file === file && known.on === on &&
          known.diff?.kind === diff?.kind && known.diff?.commit === diff?.commit) {
        this.paneId = pane.pane;
        this.spaceId = f.space;
      }
      return;
    }
    const tab = activeSpace()?.tabs.find(t => t.id === pane.tab);
    if (tab?.name !== (diff ? diffName(this.document) : absolute(root, file))) return;
    this.paneId = pane.pane;
    this.spaceId = f.space;
    const live = new Set(panes().map(p => p.pane));
    const next = Object.fromEntries(Object.entries(index).filter(([id]) => live.has(id)));
    const doc = { root, file, on };
    if (diff) {
      doc.diff = diff;
      if (!pane.name) run("pane.rename", { pane: pane.pane, name: "Text Diff Editor" });
    }
    if (pendingJump?.projectFile && pendingJump.space === f.space && pendingJump.on === on &&
        pendingJump.path === pathKey(absolute(root, file))) doc.projectFile = pendingJump.projectFile;
    next[pane.pane] = doc;
    setShared("files-code.documents", next);
  }

  // A checkout or another editor may change a clean file while its tab stays open.
  refreshDocument(cx) {
    const rich = this.rich, edit = this.edit;
    if (!rich || this.checkingDisk) return;
    const session = this.activeReview(), version = session?.version;
    if (session?.advancing) return;
    if (!this.picture) rich.git.refresh(cx);
    if (edit.dirty || edit.saving) return;
    this.checkingDisk = true;
    cx.spawn(async cx => {
      try {
        const result = await readDocument(edit.path, this.on, session?.worktree);
        if (session?.advancing || session?.version !== version || this.activeReview() !== session) return;
        if (this.rich !== rich || edit.dirty || edit.saving || result.error || result.raw === edit.raw) return;
        const pos = cursorPosition(this.source, edit.state.selected_range().start);
        this.show(this.file, cx, pos, false, result);
      } finally { this.checkingDisk = false; }
    });
  }

  // An in-place fast-forward keeps pane IDs and paths. Re-read clean files
  // on their next render, even on remote hosts and for deleted or binary files.
  refreshWorktree(session, cx) {
    const version = checkoutRevision(session) ?? 0;
    if (!session?.worktree || session.advancing || !this.file || this.root !== session.worktree ||
        (this.on ?? null) !== (session.context.on ?? null) || (this.loadedVersion ?? 0) === version ||
        this.loadingVersion === version || this.edit?.dirty || this.edit?.saving) return;
    this.loadingVersion = version;
    const request = this.openRequest;
    const valid = () => this.openRequest === request && this.activeReview() === session && !session.advancing &&
      (checkoutRevision(session) ?? 0) === version && !this.edit?.dirty && !this.edit?.saving;
    cx.spawn(async cx => {
      try {
        await cx.sleep(0);
        if (!valid()) return;
        const result = await readDocument(absolute(this.root, this.file), this.on, session.worktree);
        if (!valid()) return;
        if (this.edit && !result.error && result.raw === this.edit.raw) {
          this.loadedVersion = version;
          this.rich?.git.refresh(cx);
          return;
        }
        const pos = this.edit && cursorPosition(this.source, this.edit.state.selected_range().start);
        this.show(this.file, cx, pos, false, result);
      } finally {
        if (this.loadingVersion === version) this.loadingVersion = null;
        cx.notify();
      }
    });
  }

  publishFile() {
    const index = fileIndex(), doc = index[this.paneId];
    if (!doc || !this.file || (doc.currentFile ?? doc.file) === this.file) return;
    setShared("files-code.documents", { ...index, [this.paneId]: { ...doc, currentFile: this.file } });
  }

  publishLanguage() {
    const docs = fileIndex(), doc = docs[this.paneId];
    const info = this.rich?.serverInfo ?? null;
    if (doc && JSON.stringify(doc.serverInfo ?? null) !== JSON.stringify(info))
      setShared("files-code.documents", { ...docs, [this.paneId]: { ...doc, serverInfo: info } });
  }

  publishBufferMark() {
    const edit = this.edit, base = this.rich?.git?.base;
    const mark = edit?.dirty ? { path: edit.path, target: base?.path, kind: base ? (base.id === "new" ? "U" : "M") : "●" } : null;
    const signature = JSON.stringify(mark);
    if (!this.paneId || this.bufferSignature === signature) return;
    const docs = fileIndex(), doc = docs[this.paneId];
    if (!doc) return;
    this.bufferSignature = signature;
    if (JSON.stringify(doc.unsaved ?? null) === signature) return;
    const updated = { ...doc };
    if (mark) updated.unsaved = mark;
    else delete updated.unsaved;
    setShared("files-code.documents", { ...docs, [this.paneId]: updated });
  }

  unsavedEntries() {
    const tree = new GitTree(), docs = fileIndex();
    for (const pane of panes()) {
      const doc = docs[pane.pane], mark = doc?.unsaved;
      if (!mark || doc.on !== this.on) continue;
      for (const path of [mark.path, mark.target]) {
        if (path) tree.files.set(pathKey(path), mark.kind);
      }
    }
    tree.indexFolders();
    return tree;
  }

  selected() { return Boolean(this.paneId && this.paneId === focused()?.pane); }

  searchFolder(folder) {
    const f = focused(), session = this.activeReview();
    const on = (session ? session.context.on : this.on) ?? null;
    // Files can show a remote checkout while the shell runs locally.
    setShared("project-search.ask", { at: Date.now(), ...(folder ? { folder, on } : {}), tree: {
      cwd: session?.worktree ?? this.root, on, space: f?.space, pane: f?.pane, from: f?.cwd,
    } });
    run("project-search.open");
  }

  searchButton(t) {
    return h_flex().id("files-search").size(23).flex_none().items_center().justify_center().rounded(4)
      .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label("Search in Project").tooltip("Search in Project (⌘⇧F)")
      .on_click((_e, cx) => { cx.stop_propagation(); this.searchFolder(); })
      .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none());
  }

  openFile(file, cx, pin = false) {
    const context = this.context, space = activeSpace();
    if (!context?.cwd || !space || !this.current(context)) return;
    const { cwd: root, on } = context, path = absolute(root, file);
    if (context.reviewId && !worktreeFile(this.activeReview(), { root, on, file })) return;
    const key = JSON.stringify([space.id, on, path]);
    this.requestedFile = key;
    const existing = filePane(space, path, on);
    if (existing && [...editors].some(view => view.paneId === existing.pane && (view.edit || view.picture || view.fileError))) {
      focusTreeFile(space, existing);
      if (pin) markTab(space.id, existing.tab, "pinned");
      return;
    }
    this.readingFiles ??= new Map();
    const origin = focused()?.pane;
    if (this.readingFiles.has(key)) {
      const pending = this.readingFiles.get(key);
      pending.origin = origin;
      pending.context = context;
      pending.pin ||= pin;
      return;
    }
    const request = { origin, context, space: space.id, pane: existing?.pane, path, props: { root, on, file }, pin };
    this.readingFiles.set(key, request);
    cx.spawn(async cx => {
      const result = await readDocument(path, on, context.reviewId && root);
      if (this.readingFiles.get(key) !== request) return;
      request.result = result;
      this.openReadyFiles(cx);
    });
  }

  openReadyFiles(cx) {
    // Reserve earlier pinned clicks in order. Only the file about to take focus
    // needs its contents ready, so a slow background read cannot delay it.
    for (const [key, request] of this.readingFiles) {
      const wanted = this.requestedFile === key;
      if (wanted && !request.result) break;
      this.readingFiles.delete(key);
      // A later click took the preview for another file.
      if ((!wanted || !this.current(request.context)) && !request.pin) continue;
      const space = spaces().find(s => s.id === request.space);
      if (!space) continue;
      const pane = filePane(space, request.path, request.props.on);
      if (request.pane && request.pane !== pane?.pane) continue;
      const focus = wanted && space.active && focused()?.pane === request.origin && this.current(request.context);
      if (focus) {
        readyFile = request;
        // A rejected tab command or a closed pane may never consume the handoff.
        cx.timer.after(3000, () => { if (readyFile === request) readyFile = null; });
      }
      if (pane) {
        if (focus) focusTreeFile(space, pane);
        if (request.pin) markTab(space.id, pane.tab, "pinned");
      } else if (focus) {
        openTab(space, request, { focus, replace: previewTab(space), kind: request.pin ? "pinned" : "preview" }, cx);
      } else {
        run("tab.new", { space: space.id, mod: "files-code", name: request.path, props: request.props, focus });
      }
    }
  }

  pressEntry(path, dir, e, cx) {
    this.press = { path, dir, at: e.position, moved: 0, clicks: e.click_count, modifiers: e.modifiers };
    const mod = e.modifiers;
    if (!dir && this.context?.cwd && !this.context.on && e.click_count === 1 &&
        !mod?.shift && !mod?.platform && !mod?.control && !mod?.alt && (isRaster(path) || isSvg(path)))
      primeImage(absolute(this.context.cwd, path), cx);
    cx.notify(); // Attaches the window listeners that follow the drag.
  }

  // The native drag (drag_paths) starts after a few pixels and swallows that click; dragEnd makes it up.
  clickEntry(path, dir, e, cx) {
    const press = this.press ?? this.lastPress;
    if (press?.path === path) {
      if (press.drag || press.clicked) return;
      press.clicked = true;
    }
    if (this.actions.select(path, e.modifiers, cx)) return;
    if (dir) this.toggle(path, cx);
    else this.openFile(path, cx, e.click_count >= 2);
  }

  dragMove(e, cx) {
    const press = this.press, context = this.context;
    if (!press) return;
    // Released outside the window: no release event came.
    if (e.pressed_button !== "left") { this.dragEnd(cx, false); return; }
    const b = this.treeBox, p = e.position;
    if (this.target != null && (!b || p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height)) {
      this.target = null;
      cx.notify();
    }
    press.moved = Math.max(press.moved, Math.hypot(p.x - press.at.x, p.y - press.at.y));
    if (press.drag || !context?.cwd || press.moved < 6) return;
    const drag = { path: absolute(context.cwd, press.path), props: { root: context.cwd, on: context.on, file: press.path } };
    if (!press.dir) drag.open = (spaceId, index, cx) => dropFile(drag, spaceId, index, cx);
    press.drag = globalThis[DRAG] = drag;
    cx.notify();
  }

  // The folder a drag over the tree would move into: a folder row, a file's folder, "" for the root.
  dragOver(folder, cx) {
    const press = this.press;
    const target = press?.drag && parentOf(press.path) !== folder && !inside(folder, press.path) ? folder : null;
    if (target === this.target) return;
    this.target = target;
    if (target && !this.folders.has(target)) cx.timer.after(700, cx => {
      if (this.target === target && this.press?.drag && !this.folders.has(target)) this.toggle(target, cx);
    });
    cx.notify();
  }

  dragEnd(cx, released) {
    const press = this.press, target = this.target;
    this.press = null; this.lastPress = press; this.target = null;
    if (!press) return;
    if (press.drag) {
      press.drag.ended = Date.now();
      // The tab bar takes the drop on this same release, maybe after this observer.
      cx.timer.after(250, () => { if (globalThis[DRAG] === press.drag) globalThis[DRAG] = null; });
      if (released && target != null) this.actions.move(press.path, press.dir, target, cx);
    } else if (released && press.moved >= 2) {
      const context = this.context;
      cx.timer.after(30, cx => {
        if (press.clicked || !this.current(context)) return;
        press.clicked = true;
        if (this.actions.select(press.path, press.modifiers, cx)) return;
        if (press.dir) this.toggle(press.path, cx);
        else this.openFile(press.path, cx, press.clicks >= 2);
      });
    }
    cx.notify();
  }

  refreshIfDue(cx) {
    if (showReviewTree(this.activeReview())) return;
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && (this.document || JSON.stringify(location(context)) === context.key);
  }

  setListing(path, listing, context) {
    if (path && !this.folders.has(path)) return false;
    if (!listing && !path) throw new Error("Folder is no longer available");
    let entries = listing?.entries ?? [];
    if (context.reviewId && !path) entries = entries.filter(item => !privateReviewPath(item.name));
    if (listing?.repo) context.repositories.add(path);
    else context.repositories.delete(path);
    let used = 0;
    for (const [key, items] of this.entries) if (key !== path) used += items.length;
    const next = entries.slice(0, Math.min(PER_FOLDER, TOTAL - used)).sort(byName);
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    const old = this.entries.get(path);
    if (old?.length === next.length && next.every((item, i) => item.name === old[i].name
        && item.dir === old[i].dir && item.target === old[i].target)) return false;
    this.entries.set(path, next);
    return true;
  }

  async loadFolders(paths, context) {
    const { cwd, on } = context;
    const previous = paths.map(path => this.entries.get(path));
    const listings = await Promise.all(paths.map(path => directory(path ? absolute(cwd, path) : cwd, on, !!context.reviewId)));
    if (!this.current(context)) return false;
    // Apply in expansion order so the total limit doesn't depend on I/O timing.
    let changed = false;
    for (const [i, path] of paths.entries()) {
      // A collapse and re-open may already have supplied a newer listing.
      if (this.entries.get(path) !== previous[i]) continue;
      if (this.setListing(path, listings[i], context)) changed = true;
    }
    return changed;
  }

  refresh(cx) {
    if (showReviewTree(this.activeReview())) return;
    const place = location(this.context), { cwd, on } = place, next = JSON.stringify(place);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.actions?.reset();
      this.actions?.clearSelection();
      if (this.press?.drag && this.press.drag === globalThis[DRAG]) globalThis[DRAG] = null;
      this.press = this.lastPress = this.target = null;
      const cached = this.recentTrees.get(next);
      this.recentTrees.delete(next);
      if (this.context) {
        this.saved.set(this.context.key, this.folders);
        if (place.reviewId && this.context.reviewId === place.reviewId && this.context.cwd === cwd)
          this.saved.set(next, this.folders);
        this.context.watch?.pending?.cancel();
        // Keep listings and Git marks for a few recent locations. Never reuse
        // a watch or an in-flight request, even on a quick round trip.
        if (this.entries.has("") && !this.error) {
          this.recentTrees.set(this.context.key, { entries: this.entries, gitTree: this.gitTree });
          if (this.recentTrees.size > RECENT_TREES) this.recentTrees.delete(this.recentTrees.keys().next().value);
        }
      }
      this.context = { ...place, key: next, dirtyAt: 0, repositories: new Set() };
      this.root = cwd; this.on = on;
      this.entries = cached?.entries ?? new Map();
      this.gitTree = cached?.gitTree ?? new GitTree();
      this.folders = new Set(this.saved.get(next));
      this.pending = new Set(); this.error = null; this.limited = false;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting || context.catchUp,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        if (!this.current(context)) return;
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt, folders = [...this.folders];
        // Make the root usable before waiting for expanded folders or Git.
        const rootChanged = await this.loadFolders([""], context);
        if (!this.current(context)) return;
        context.listed = true;
        if (rootChanged || this.error) { this.error = null; cx.notify(); }
        let changed = false;
        for (let i = 0; i < folders.length; i += FOLDER_BATCH) {
          const batch = folders.slice(i, i + FOLDER_BATCH).filter(path => this.folders.has(path) && !this.pending.has(path));
          if (await this.loadFolders(batch, context)) changed = true;
          if (!this.current(context)) return;
        }
        if (changed) cx.notify();
        const tree = new GitTree();
        let covered = dirtyAtListing, nextPoll = Infinity, nextWatch = 0;
        // Include checkouts expanded from a parent workspace, and nested worktrees/submodules.
        const mounts = ["", ...[...context.repositories].filter(path => path && this.folders.has(path))];
        for (const mount of mounts) {
          const folder = mount ? absolute(cwd, mount) : cwd;
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on }).catch(() => null);
          if (!this.current(context)) return;
          if (top?.code !== 0) continue;
          const root = top.stdout.replace(/\n$/, "");
          let prefix = "";
          if (!mount && cwd !== root) {
            const relative = await exec("git", ["rev-parse", "--show-prefix"], { cwd, on });
            if (!this.current(context)) return;
            if (relative.code !== 0) continue;
            prefix = relative.stdout.replace(/\n$/, "");
          }
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          nextPoll = Math.min(nextPoll, pollAt);
          nextWatch = Math.max(nextWatch, watchAt);
          covered = Math.min(covered, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) tree.addStatus(status.stdout, prefix, mount, TOTAL, root);
        }
        if (!this.current(context)) return;
        tree.indexFolders();
        this.limited ||= Boolean(tree.limited);
        if (Number.isFinite(nextPoll)) context.pollAt = nextPoll;
        context.watchAt = nextWatch;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.gitTree = tree; this.error = null;
      } catch (e) {
        if (!this.current(context)) return;
        if (!context.listed) {
          this.entries.clear();
          this.gitTree = new GitTree();
        }
        this.error = String(e);
      } finally {
        if (this.context === context) { this.loading = false; cx.notify(); }
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try {
            await this.loadFolders([path], context);
            if (this.current(context) && context.repositories.has(path)) {
              context.catchUp = true;
              this.refresh(cx);
            }
          }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  keyFor(file) {
    return "edit-draft:" + JSON.stringify([this.on, absolute(this.root, file)]);
  }

  openFind(cx, replace = false) {
    if (!this.rich) return;
    this.closePreview(cx);
    this.cancelReferences();
    this.find ??= new FileFind(this);
    this.find.open(cx, replace);
  }

  releaseDocument(keepDraft) {
    this.closePreview();
    this.editorMenu = null;
    const { edit, rich, previewKey } = this;
    if (previewKey && rich && !rich.closed && edit && !edit.dirty && !edit.saving && edit.base === rich.source)
      rememberPreview(previewKey, rich);
    edit?.release(keepDraft); this.edit = null;
    rich?.release(); this.rich = null;
  }

  show(path, cx, target = null, discard = false, initial = null) {
    // A disk refresh carries a caret target even when the page was rendered.
    // Keep the tab's explicit Source choice across that refresh.
    const refreshing = this.file === path && this.edit && (initial || discard);
    const readingSize = refreshing && this.markdown?.size;
    const viewingImage = refreshing && this.picture;
    this.find?.release(); this.find = null;
    this.languageReady = false; this.server = null; this.languageError = null;
    this.completion?.dismiss(); this.completion = null;
    this.releaseDocument(!discard); this.plain = false;
    if (!refreshing) this.imageOptions = null;
    const request = this.openRequest = {};
    this.loadedVersion = checkoutRevision(this.activeReview()) ?? 0;
    this.lookup = null; this.message = null;
    this.file = path; this.fileError = null;
    this.publishBufferMark();
    this.publishFile();
    this.source = "";
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    const key = this.keyFor(path);
    const display = ({ raw, error, imageOnly, blocked }, cx) => {
      if (request !== this.openRequest || !this.current(context)) return;
      if (blocked) { this.fileError = error; cx.notify(); return; }
      let draft = readDraft(key);
      if (draft && diskText(draft.raw, draft.value) === raw) {
        localStorage.removeItem(key);
        draft = null;
      } else if (draft && typeof raw === "string" && draft.pendingRaw === raw) {
        draft.raw = raw;
      }
      if (!draft && (imageOnly || raw === null || raw.includes("\0"))) {
        // SVGs above the text editor's 1 MiB limit can still be viewed.
        if (imageOnly || isSvg(path)) {
          this.picture = new ImagePreview(absolute(root, path), on, null, cx);
          if (this.documentJump()) pendingJump = null;
          if (this.selected()) this.handle.focus();
        } else {
          this.fileError = error ? "Cannot open this file: " + error
            : raw === null ? "This file is no longer available" : "Binary file · no text preview";
        }
        cx.notify(); return;
      }
      this.edit = new FileEdit(absolute(root, path), on, raw, key, draft,
        (value, cx) => this.bufferChanged(value, cx), cx => { this.publishBufferMark(); this.enrich(cx); });
      this.edit.file = path;
      this.edit.readOnly = () => this.reviewLocked();
      const edit = this.edit;
      edit.verify = async () => {
        const session = this.activeReview();
        if (!session?.branch) return;
        const version = session.version;
        const changed = () => session.advancing || this.activeReview() !== session || session.version !== version;
        if (!changed()) await checkReviewFile(session.worktree, edit.path, edit.on, session.branch);
        if (changed()) throw new Error("Review updating. Check the file and save again.");
      };
      this.source = this.edit.state.value();
      // A new tab can open directly at the requested line. Avoid drawing the
      // beginning of the file and scheduling a second render just to jump.
      const jump = this.documentJump();
      if (jump && jump.path === pathKey(this.edit.path)) {
        target = jump.target;
        pendingJump = null;
      }
      target = reviewJump(target, this.source);
      const projectFile = /\.py[wi]?$/i.test(path)
        ? fileIndex()[this.paneId]?.projectFile ?? this.document?.file ?? path : null;
      this.previewKey = JSON.stringify([on, root, path, projectFile, settings().dark]);
      const cached = !draft && takePreview(this.previewKey, this.source);
      const linkedPage = target?.markdown && this.canRenderMarkdown();
      this.rich = new SourcePreview(this, this.source, linkedPage ? null : target, cached);
      this.rich.projectFile = projectFile;
      this.completion = new CompletionMenu(this, cx);
      this.rich.watchCaret();
      this.rich.git = new DocumentGit(this.rich, this.edit.path, on);
      this.publishBufferMark();
      if (isSvg(path) && (refreshing ? viewingImage : !target || target.markdown || target.image)) {
        this.openSvg(cx);
      } else {
        this.rich.git.refresh(cx);
        this.refreshLanguageServer(cx);
      }
      if (linkedPage || (!jump && (refreshing ? readingSize : !target) && this.canRenderMarkdown())) {
        this.openMarkdown(cx, readingSize);
        if (linkedPage) this.message = this.markdown.goTo(target.markdown, cx);
      } else if (target && !this.picture) this.message = "Line " + (target.line + 1) + ", column " + (target.character + 1);
      if (this.selected()) (this.rendered ? this.handle : this.edit.state).focus();
      cx.notify();
    };
    if (initial) display(initial, cx);
    else {
      const review = this.activeReview();
      const reviewRoot = review?.worktree ?? (reviews()?.isReviewFolder?.(root, on) ? root : null);
      cx.spawn(async cx => display(await readDocument(absolute(root, path), on, reviewRoot), cx));
    }
  }

  refreshLanguageServer(cx) {
    const rich = this.rich, path = this.edit.path;
    if (rich.readingConfig) return;
    // TextMate uses the desktop grammars. Only Python needs the project's
    // interpreter before it can start its syntax helper.
    if (!this.languageReady && !rich.python) this.highlight(cx, "tokens");
    rich.readingConfig = true;
    cx.spawn(async cx => {
      let server = null, info = null, error = null;
      try {
        if (rich.python && rich.pythonRoot === undefined)
          rich.pythonRoot = await pythonProject(this.root, this.on, rich.projectFile);
        const list = await languageOptions({ root: this.root, on: this.on, file: path, pythonRoot: rich.pythonRoot },
          rich.discoveryCache ??= {});
        rich.selectionKey = list?.key;
        rich.pinned = list?.pinned;
        if (list) {
          server = list.effective?.server ?? null;
          info = { file: this.file, pythonRoot: rich.pythonRoot ?? null, label: list.effective?.label ?? "No server" };
        }
        if (rich.pythonRoot) {
          rich.envKey = JSON.stringify([this.on ?? null, rich.pythonRoot]);
          rich.interpreter = shared("files-code.pythonEnvironments")?.[rich.envKey]?.interpreter ?? null;
          server = { ...server, pythonProject: rich.pythonRoot, pythonInterpreter: rich.interpreter };
        }
      }
      catch (e) {
        error = String(e).replace(/^Error: /, "");
        rich.selectionKey = null;
        if (canResolve(path)) info = { file: this.file, pythonRoot: rich.pythonRoot ?? null, label: "Setup error" };
      }
      rich.readingConfig = false;
      if (this.rich !== rich || rich.closed) return;
      rich.serverInfo = info;
      this.publishLanguage();
      const key = JSON.stringify([server, error]);
      if (this.languageReady && rich.configKey === key) { rich.service?.keepWarm(); return; }
      if (this.languageReady) {
        this.completion.dismiss(cx); this.lookup = null; this.message = null;
        this.cancelReferences();
        rich.dismiss(cx); rich.cache.clear();
      }
      if (rich.configKey && rich.configKey !== key) {
        rich.semantic = []; rich.runCache = []; delete rich.completed.semantic;
        if (rich.python) { rich.tokens = []; delete rich.completed.tokens; }
      }
      rich.configKey = key; rich.semanticSupported = undefined;
      this.server = server; this.languageError = error; this.languageReady = true;
      rich.canNavigate = canResolve(path) || Boolean(server);
      rich.service?.close();
      rich.service = rich.canNavigate && !error ? new LanguageService(this.root, this.on, path, server) : null;
      this.completion.enabled = rich.canNavigate || Boolean(error);
      this.completion.retryAfter = 0;
      this.completion.run(cx);
      if (this.lookup?.waiting) this.runLookup(cx);
      if (rich.python) this.highlight(cx, "tokens");
      this.highlight(cx, "semantic");
      cx.notify();
    });
  }

  bufferChanged(value, cx) {
    if (value === this.source) return;
    this.editorMenu = null;
    const previous = this.source;
    this.source = value;
    this.markdown?.update(value, cx);
    this.publishBufferMark();
    if (this.edit?.dirty) this.pin();
    this.lookup = null; this.message = null;
    if (!this.rich) return;
    const rich = this.rich;
    this.cancelReferences();
    rich.update(value, cx);
    this.find?.refresh(cx, false);
    if (!this.rendered) this.completion?.changed(previous, cx);
    this.completion?.observeCaret(cx);
    rich.git.changed(cx);
    rich.analysisDelay?.cancel();
    rich.analysisDelay = cx.timer.after(650, cx => {
      rich.analysisDelay = null;
      if (this.rich === rich) this.enrich(cx);
    });
  }

  pin() {
    const tab = this.paneId && panes().find(p => p.pane === this.paneId)?.tab;
    if (!tab || tabKinds()[tab]?.kind === "pinned") return;
    const space = spaces().find(s => s.tabs.some(t => t.id === tab));
    if (space) markTab(space.id, tab, "pinned");
  }

  enrich(cx) {
    this.highlight(cx, "tokens");
    this.highlight(cx, "semantic");
  }

  // Each layer can paint and catch up with edits while the other is busy.
  highlight(cx, layer) {
    const rich = this.rich;
    const semantic = layer === "semantic";
    if (!rich || rich.closed || (rich.python && !this.languageReady)) return;
    if (semantic && (!rich.service || rich.semanticSupported === false)) return;
    const dark = settings().dark, { root, on, file } = this;
    const configKey = semantic || rich.python ? rich.configKey : null;
    const key = JSON.stringify([layer, on, root, file, dark, configKey]);
    const snapshot = this.source;
    const pending = rich.analyses[layer];
    if (pending) {
      if (pending.snapshot !== snapshot || pending.key !== key) pending.again = true;
      return;
    }
    // The grammar helper reads a bounded prefix. LSP offsets refer to the
    // whole document, but we only display complete lines within that prefix.
    const limit = Math.max(400000, this.edit.state.selected_range().end + 2000);
    const source = snapshot.slice(0, limit), server = this.server;
    const done = rich.completed[layer];
    if (done?.key === key && done.length >= source.length && Date.now() - done.time < 60000) return;
    const dirty = this.edit.dirty, service = rich.service;
    const job = rich.analyses[layer] = { snapshot, key };
    cx.spawn(async cx => {
      try {
        const result = semantic ? await service.query({ mode: "tokens", text: snapshot })
          : await grammarTokens(root, on, file, source, dark, dirty, server);
        if (this.rich !== rich || rich.closed || this.source !== snapshot ||
            ((semantic || rich.python) && rich.configKey !== configKey)) return;
        if (semantic && result === null) rich.semanticSupported = false;
        // A missing provider is also a completed check. Avoid retrying it
        // on every tab switch or repainting an already empty layer.
        const rows = result === null ? [] : semantic ? result : result?.source === source ? result.rows : null;
        if (!rows) return;
        rich.completed[layer] = { key, length: source.length, time: Date.now() };
        if (!rows.length && !rich[layer].length) return;
        rich.setTokens(layer, rows, source);
        cx.notify();
      } catch {
        // Leave the local lexer and the other layer intact.
      } finally {
        delete rich.analyses[layer];
        if (job.again && this.rich === rich && !rich.analysisDelay) this.highlight(cx, layer);
      }
    });
  }

  reveal(target, cx) {
    target = reviewJump(target, this.source);
    if (isSvg(this.file) && (target.markdown || target.image)) {
      if (!this.picture) this.togglePreview(cx);
      return;
    }
    if (target.markdown && this.canRenderMarkdown()) {
      if (!this.markdown) this.togglePreview(cx);
      this.message = this.markdown.goTo(target.markdown, cx);
      this.handle.focus();
      cx.notify();
      return;
    }
    this.closePreview(cx);
    this.cancelReferences();
    this.completion?.dismiss(cx);
    this.rich.dismiss(cx);
    this.rich.reveal(target);
    this.edit.state.focus();
    this.message = "Line " + (target.line + 1) + ", column " + (target.character + 1);
    cx.notify();
  }

  navigate(space, doc, target, cx, preferredPane) {
    const { root, on, file, projectFile } = doc, path = absolute(root, file);
    const review = reviews()?.mode?.(space.id);
    if (review && !worktreeFile(review, doc)) return;
    pendingJump = null;
    if (this.rich && this.on === doc.on && pathKey(this.edit.path) === pathKey(path)
        && (!preferredPane || preferredPane === this.paneId)) {
      this.reveal(target, cx);
      return;
    }
    const pane = filePane(space, path, doc.on, preferredPane);
    pendingJump = { space: space.id, path: pathKey(path), pane: pane?.pane, on, projectFile, target };
    this.pin();
    if (pane) {
      markTab(space.id, pane.tab, "pinned");
      run("pane.focus", { pane: pane.pane });
    } else {
      // Draft storage is keyed by these same pane props when the tree opens a file.
      openTab(space, { path, props: { root, on, file } }, { focus: true, kind: "pinned" }, cx);
    }
  }

  documentJump() {
    const jump = pendingJump;
    if (!jump || !this.selected() || focused().space !== jump.space || this.on !== jump.on) return;
    if (jump.pane ? jump.pane !== this.paneId : pathKey(absolute(this.root, this.document.file)) !== jump.path) return;
    return jump;
  }

  receiveJump(cx) {
    const jump = this.documentJump();
    if (!jump || this.scheduledJump === jump) return;
    if (!this.rich && !this.picture && !this.fileError) return;
    // Native selection and focus can only change after render.
    this.scheduledJump = jump;
    cx.timer.after(0, cx => {
      this.scheduledJump = null;
      if (pendingJump !== jump || !this.selected() || (!this.rich && !this.picture && !this.fileError)) return;
      pendingJump = null;
      if (pathKey(absolute(this.root, this.file)) !== jump.path) {
        // A restored draft from an older version can be showing in this pane.
        this.show(this.document.file, cx, jump.target);
      } else if (this.rich) this.reveal(jump.target, cx);
    });
  }

  cancelReferences() {
    if (this.lookup && this.lookup.mode !== "definition") { this.lookup = null; this.message = null; }
    if (this.rich?.references) {
      this.rich.clearPeek();
      if (this.selected()) this.edit.state.focus();
    }
  }

  async referenceLines(path) {
    // A tab can contain unsaved code already known to the project server.
    if (pathKey(this.edit.path) === pathKey(path)) return this.rich.lines;
    const space = activeSpace(), pane = space && filePane(space, path, this.on);
    const open = pane && [...editors].find(view => view.paneId === pane.pane);
    if (open?.rich && pathKey(open.edit.path) === pathKey(path)) return open.rich.lines;
    const raw = await readTextFile(path, { on: this.on });
    if (raw == null || raw.includes("\0")) throw new Error("Preview unavailable");
    return editorText(raw).split("\n");
  }

  openLocation(origin, dest, cx) {
    const space = activeSpace();
    if (!space || !this.selected()) return;
    const { doc } = origin, prefix = pathKey(doc.root).replace(/\/$/, "") + "/";
    const path = pathKey(dest.path);
    const next = { root: doc.root, on: doc.on, file: path.startsWith(prefix) ? path.slice(prefix.length) : dest.path };
    if (this.rich.pythonRoot && /\.py[wi]?$/i.test(path)) next.projectFile = doc.projectFile ?? doc.file;
    const history = jumpHistories.get(space.id) ?? [];
    history.push(origin);
    if (history.length > 80) history.shift();
    jumpHistories.set(space.id, history);
    this.navigate(space, next, dest, cx);
  }

  jump(cx, mode = "definition") {
    if (!this.rich || this.rendered || this.lookup?.mode === "definition") return;
    this.cancelReferences();
    const { start, end } = this.edit.state.selected_range();
    this.lookup = { mode, start, end, waiting: !this.languageReady };
    this.completion?.dismiss(cx);
    this.rich.dismiss(cx);
    this.message = mode === "references" ? "Finding references…" : "Finding definition…";
    cx.notify();
    if (this.languageReady) this.runLookup(cx);
  }

  runLookup(cx) {
    const request = this.lookup, { mode, start, end } = request;
    const current = () => {
      if (this.lookup !== request || !this.selected()) return false;
      const range = this.edit.state.selected_range();
      return range.start === start && range.end === end;
    };
    if (!current()) { this.lookup = this.message = null; return; }
    request.waiting = false;
    if (!this.rich.canNavigate || this.languageError) {
      this.lookup = null;
      this.message = this.languageError || "No language service for this file";
      return;
    }
    const pos = cursorPosition(this.source, start);
    const line = this.rich.lines[pos.line];
    const before = /[\p{ID_Continue}$]+$/u.exec(line.slice(0, pos.character))?.[0] ?? "";
    const token = before + (/^[\p{ID_Continue}$]+/u.exec(line.slice(pos.character))?.[0] ?? "");
    if (!token) { this.lookup = null; this.message = "Place the cursor on a symbol"; return; }
    const space = activeSpace();
    if (!space) { this.lookup = this.message = null; return; }
    const doc = { ...this.document, file: this.file, projectFile: fileIndex()[this.paneId]?.projectFile };
    const origin = { doc, pane: this.paneId, target: { ...pos, length: end - start } };
    cx.spawn(async cx => {
      try {
        // Some servers treat the caret immediately after a name as whitespace.
        const character = pos.character - before.length;
        const dest = mode === "definition"
          ? await definition(this.rich.service, pos, line, false, this.edit.dirty ? this.source : null)
          : await this.rich.service.query({ mode, line: pos.line, character, sourceLine: line, text: this.source });
        if (this.lookup !== request) return;
        this.message = null;
        if (!current() || focused().space !== space.id) return;
        if (dest?.items) {
          if (!dest.items.length) { this.message = "No references found for " + token; return; }
          this.find?.reset();
          this.rich.showPeek(new ReferencePeek(this.rich, origin, character, token, dest, cx), cx);
          this.handle.focus();
        } else if (dest) this.openLocation(origin, dest, cx);
        else this.message = "No definition found for " + token;
      } catch (e) {
        if (this.lookup === request) this.message = current() ? String(e).replace(/^Error: /, "") : null;
      } finally {
        if (this.lookup === request) this.lookup = null;
        cx.notify();
      }
    });
  }

  canRenderMarkdown() {
    return this.edit && markdownProvider()?.supports(this.file);
  }

  openMarkdown(cx, size) {
    this.markdown = markdownProvider().create(this.edit, cx, this.handle, {
      ...markdownTools(),
      openLink: (target, offset, cx) => {
        if (!target) {
          this.message = "Unsupported link";
          cx.notify();
          return;
        }
        const doc = { ...this.document, file: this.file };
        const from = { ...cursorPosition(this.source, offset), markdown: { offset } };
        this.openLocation({ doc, pane: this.paneId, target: from }, target, cx);
      },
    });
    if (size) this.markdown.size = size;
  }

  get rendered() { return this.picture || this.markdown; }

  get previewLabel() {
    if (!this.edit) return null;
    if (this.rendered) return "Source";
    if (isSvg(this.file)) return "Preview";
    return this.canRenderMarkdown() ? markdownProvider().label(this.file) : null;
  }

  openSvg(cx) {
    this.picture = new ImagePreview(this.edit.path, this.on, this.source, cx,
      { ...this.imageOptions, fromDisk: !this.edit.dirty });
  }

  closePreview(cx) {
    const picture = this.picture;
    if (picture) this.imageOptions = { zoom: picture.zoom, light: picture.light };
    this.rendered?.release();
    this.picture = this.markdown = null;
    // Opening source, Find or a line link needs the analyses that were
    // deferred while viewing the SVG. Closing the document does not.
    if (cx && picture && this.rich) {
      this.rich.git.refresh(cx);
      this.refreshLanguageServer(cx);
    }
  }

  togglePreview(cx) {
    if (this.rendered) {
      if (!this.edit) return;
      this.closePreview(cx);
      if (!this.plain) this.rich.followSelection(true);
      this.edit.state.focus();
    } else {
      if (!this.previewLabel) return;
      this.find?.reset();
      this.lookup = this.message = null;
      this.editorMenu = null;
      this.rich.dismiss(cx);
      this.rich.clearPeek();
      this.completion?.dismiss(cx);
      if (isSvg(this.file)) this.openSvg(cx);
      else this.openMarkdown(cx);
      this.handle.focus();
    }
    cx.notify();
  }

  toggleSource(cx) {
    if (!this.rich) return;
    this.cancelReferences();
    this.completion?.dismiss(cx);
    this.plain = !this.plain;
    this.rich.dismiss(cx);
    if (!this.plain) this.rich.followSelection(true);
    this.edit.state.focus();
    cx.notify();
  }

  close() {
    reviewForms.delete(this);
    this.openRequest = null;
    if (this.reviewEnv) return this.reviewEnv.close();
    this.snapshot?.view?.close();
    this.snapshot = null;
    if (this.reviewBridge && globalThis[reviewsBridge] === this.reviewBridge) delete globalThis[reviewsBridge];
    if (this.control) { this.control.close(); return; }
    if (this.diff) { reviewTabs.delete(this); this.diff.close(); return; }
    this.reviewTree?.close();
    this.reviewScroll?.release();
    if (this.serverMenu) { this.serverMenu.close(); return; }
    this.lookup = null;
    this.find?.release();
    this.completion?.dismiss();
    editors.delete(this);
    this.actions?.reset();
    if (this.document && this.resumeKey && this.edit) {
      if (this.file !== this.document.file && this.edit.state.value() !== this.edit.base)
        localStorage.setItem(this.resumeKey, this.file);
      else localStorage.removeItem(this.resumeKey);
    }
    this.releaseDocument(true);
  }

  activeReview() {
    return reviews()?.mode?.(this.spaceId ?? focused()?.space);
  }

  reviewLocked(session = this.activeReview()) {
    if (!session) return false;
    if (!this.document) return !session.branch || !session.worktree;
    const { diff } = this.document;
    if (diff?.kind === "review" || (diff?.reviewId && diff.reviewId !== session.id)) return true;
    return !worktreeFile(session, { ...this.document, currentFile: this.file });
  }

  reviewCommand(command, cx) {
    if (!this.document) return false;
    const session = this.activeReview();
    if (!session || !this.reviewLocked(session) || this.document.diff?.commit === session.id) return false;
    const view = this.snapshot?.id === session.id && this.snapshot.view;
    if (view && this.selected()) {
      if (command === "focus") view.handle.focus();
      if (command === "next_change" || command === "previous_change") view.step(command === "next_change" ? 1 : -1, cx);
    }
    // The hidden editor keeps its selection and draft, but receives no edits.
    return true;
  }

  reviewDocumentView(session, cx) {
    const doc = this.document, path = reviewPath(session, { ...doc, currentFile: this.file });
    if (!session.comparison && path === ".env" && (session.env === "available" || session.env === "ready") && !doc.diff) {
      const t = theme();
      return v_flex().size_full().items_center().justify_center().gap(10).bg(t.background).text_color(t.muted)
        .child("The original .env stays in your project.")
        .child(div().id("review-env-open").cursor_pointer().text_color(t.accent).on_click(() => session.openEnv())
          .child(session.env === "ready" ? "Edit worktree .env" : "Copy .env to worktree…"));
    }
    if (this.snapshot?.id !== session.id || this.snapshot.path !== path ||
        (!this.snapshot.view && this.snapshot.version !== session.version)) {
      const previous = this.snapshot;
      const next = this.snapshot = { id: session.id, path, version: session.version };
      reviewForms.add(this);
      cx.spawn(async cx => {
        await cx.sleep(0);
        previous?.view?.close();
        if (this.snapshot !== next) return;
        try {
          const entry = path && await session.resolveFile(path);
          if (this.snapshot !== next) return;
          if (this.activeReview() !== session || session.version !== next.version) { this.snapshot = null; return; }
          if (entry) next.view = new SplitDiff(reviewDocument(session, entry, true), null, cx, () => this.pin());
          else next.error = "This file is outside the review snapshot.";
        } catch (error) { next.error = String(error?.message ?? error); }
        cx.notify();
      });
    }
    if (this.snapshot.view) return this.snapshot.view.render(cx);
    const t = theme();
    return v_flex().size_full().px(20).gap(10).items_center().justify_center().bg(t.background).text_color(t.muted)
      .child(session.prefix + " #" + session.number + " · Read only")
      .child(this.snapshot.error || "Opening file…")
      .when(!!this.snapshot.error, el => el.child(div().id("return-local").text_color(t.accent).cursor_pointer()
        .on_click(() => session.exit()).child("Exit " + session.prefix)));
  }

  fileModes(session, active, t) {
    const here = () => location(this.context);
    if (!active || !session.branch || !session.worktree) return reviewModes(session, active, t, here, true);
    return worktreeModes(session, showReviewTree(session), t, here, review => {
      if (review) fileWorktrees.delete(session);
      else fileWorktrees.add(session);
    });
  }

  reviewPanel(session, cx, t, dark) {
    if (this.reviewTree?.session !== session || this.reviewTree.version !== session.version) {
      const previous = this.reviewTree;
      previous?.close();
      this.reviewTree = new ReviewTree(session, this.reviewScroll, previous?.session === session ? previous : null);
      this.requestedFile = null;
      this.actions.reset();
      this.actions.clearSelection();
    }
    const current = fileIndex()[focused()?.pane];
    this.reviewTree.select(current ? reviewPath(session, current) : null, cx);
    const version = session.version;
    const active = () => version === session.version && showReviewTree(session) && reviews()?.current(location(this.context)) === session;
    return v_flex().id("files-review").size_full().min_h(0).rounded(10).overflow_hidden()
      .track_focus(this.handle).bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).tooltip(session.title).child(session.repo))
        .when(!!session.branch && !session.comparison, el => el.child(this.searchButton(t)))
        .child(div().id("files-review-changes").flex_none().text_size(12).cursor_pointer().text_color(t.accent)
          .tooltip("Open in Changes").hover(s => s.text_color(t.foreground)).child("Changes")
          .on_click(() => { if (active()) openReview(session, false); })))
      .child(this.fileModes(session, true, t))
      .child(this.reviewTree.render(cx, t, dark, (file, cx, pin) => {
        if (active()) openDiff(reviewDocument(session, file, true), cx, pin);
      }));
  }

  back(cx) {
    const space = activeSpace();
    if (!space || !this.selected()) return;
    const from = jumpHistories.get(space.id)?.pop();
    if (!from) return;
    this.cancelReferences();
    this.lookup = null;
    this.message = null;
    this.navigate(space, from.doc, from.target, cx, from.pane);
    cx.notify();
  }

  checkTreeChange(form) {
    const review = this.activeReview();
    if (review && (this.reviewLocked(review) || form.context?.reviewId !== review.id ||
        form.context.cwd !== review.worktree || !this.current(form.context)))
      throw new Error("Exit review mode to change local files.");
    if (review && (!form.parent && privateReviewPath(form.input?.value() ?? form.path?.split("/").pop()) ||
        privateReviewPath(form.path))) throw new Error("Use the review’s .env editor for this file.");
    if (form.action !== "rename" && form.action !== "move" && form.action !== "delete") return;
    const from = absolute(form.context.cwd, form.path);
    for (const view of editors) {
      if (view.on !== form.context.on || !view.file) continue;
      const affected = inside(absolute(view.root, view.file), from) || inside(absolute(view.root, view.document.file), from);
      if (affected && (view.edit?.dirty || view.edit?.saving))
        throw new Error("Save or discard the open edits in " + view.file + " first.");
    }
  }

  treeChanged(form, next, cx) {
    const { action, path, parent, context } = form;
    const active = this.current(context), moved = action === "rename" || action === "move";
    if (moved || action === "delete") {
      const from = absolute(context.cwd, path), to = moved ? absolute(context.cwd, next) : null;
      // File tabs store their opening path in immutable native pane props.
      // Reopen a renamed document with the new props so saves and future
      // sessions follow it. Closing just its pane preserves split terminals.
      const index = fileIndex(), openPanes = panes(), allSpaces = spaces();
      for (const pane of openPanes) {
        if (pane.mod !== "files-code") continue;
        const space = allSpaces.find(s => s.tabs.some(tab => tab.id === pane.tab));
        if (!space) continue;
        const tab = space.tabs.find(tab => tab.id === pane.tab);
        // Background tabs may not have mounted their editor to register yet.
        if (!index[pane.pane] && (space.machine || standIn(space.folder) || !inside(tab.name, from))) continue;
        const doc = index[pane.pane] ?? { root: context.cwd, file: tab.name, on: space.machine };
        if (doc.diff) continue;
        if (doc.on !== context.on || !inside(absolute(doc.root, doc.file), from)) continue;
        const view = [...editors].find(v => v.paneId === pane.pane);
        if (view?.edit?.dirty || view?.edit?.saving) continue;
        if (to) {
          const updated = movedDocument(doc, from, to), name = absolute(updated.root, updated.file);
          // A lone file pane keeps its tab's place and preview or pinned mark.
          if (openPanes.filter(p => p.tab === tab.id).length === 1) {
            openTab(space, { path: name, props: updated }, { focus: space.active && tab.active, replace: tab, kind: tabKinds()[tab.id]?.kind }, cx);
            continue;
          }
          run("tab.new", { mod: "files-code", name, props: updated, space: space.id, focus: space.active && pane.focused });
        }
        run("pane.close", { pane: pane.pane });
      }
      // A legacy draft may still be displayed under its original tab.
      for (const view of editors) {
        if (view.on !== context.on || !view.file || inside(absolute(view.root, view.document.file), from)) continue;
        if (inside(absolute(view.root, view.file), from))
          view.treeNavigation = to ? movedDocument({root: view.root, on: view.on, file: view.file}, from, to).file : view.document.file;
      }
    }
    if (!active) return;
    if (moved || action === "delete") {
      for (const folder of [...this.folders]) if (inside(folder, path)) {
        this.folders.delete(folder); this.entries.delete(folder);
        if (moved) this.folders.add(next + folder.slice(path.length));
      }
    }
    if (parent) this.folders.add(parent);
    if (action === "folder") this.folders.add(next);
    context.catchUp = true;
    this.refresh(cx);
    if (action === "file") this.openFile(next, cx);
  }

  rows(prefix, depth, out, t, dark, unsaved, parentIgnored = this.gitTree.ignored.has("")) {
    if (!prefix) this.visiblePaths = [];
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.gitTree.children(prefix, this.entries.get(prefix) ?? [])) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      if (this.context?.reviewId && privateReviewPath(path)) continue;
      if (!entry.ghost) this.visiblePaths.push(path);
      const full = pathKey(absolute(this.root, path)), linkedPath = entry.target && pathKey(entry.target);
      const dirty = unsaved.files.get(full) ?? unsaved.files.get(linkedPath);
      const ignored = parentIgnored || this.gitTree.ignored.has(path);
      let mark = this.gitTree.files.get(path) ?? this.gitTree.targetFiles.get(linkedPath) ?? dirty;
      if (entry.dir) {
        const children = strongerMark(this.gitTree.folders.get(path), unsaved.folders.get(full));
        mark = strongerMark(mark, children);
      }
      const review = this.reviewPaths?.has(path) && this.reviewPrefix;
      const dragging = Boolean(this.press?.drag), target = this.target;
      const row = h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).hover(s => s.bg(t.hover))
        .when(!entry.ghost && this.actions.selection?.has(path), el => el.bg(t.selected))
        .when(dragging, el => el.cursor_grabbing()).when(!dragging && (!entry.ghost || entry.dir), el => el.cursor_pointer())
        .when(dragging && this.press.path === path, el => el.opacity(0.5))
        // The folder a drop would move into, with what is shown inside it.
        .when(Boolean(target) && inside(path, target), el => el.bg(path === target ? t.selected : t.hover))
        // A native drag: the file rides on the pointer, and a terminal it is dropped on gets its path.
        // A stand-in's local agents get the remote path as text: Herdr refuses cross-machine drops.
        .when(!entry.ghost, el => el.drag_paths([absolute(this.root, path)], { on: this.context?.standIn ? null : this.on ?? null })
        .on_mouse_down("right", (_e, cx) => this.actions.openMenu(path, entry.dir, cx))
        .on_mouse_down("left", (e, cx) => this.pressEntry(path, entry.dir, e, cx))
        .on_mouse_move((e, cx) => { this.rowMove = e.position; this.dragOver(entry.dir ? path : parentOf(path), cx); })
        .on_click((e, cx) => this.clickEntry(path, entry.dir, e, cx)))
        .when(entry.ghost, el => el.on_mouse_down("right", (_e, cx) => this.actions.openMenu(path, entry.dir, cx, true))
          .when(entry.dir, folder => folder.on_click((_e, cx) => this.toggle(path, cx))))
        .child(entry.dir ? svg(`mods/files-code/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(projectIcon(path, dark, entry.dir, open)).size(16).flex_none());
      out.push(this.actions.anchor(treeStatus(row, entry, mark, t, dark, { dirty, ignored, review }), path));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, dark, unsaved, ignored);
    }
    return out;
  }

  hostSelector(t) {
    const context = this.context, local = !context.on;
    const choose = (isLocal, cx) => {
      if (local === isLocal || !this.current(context)) return;
      const key = "tree-host:" + context.space;
      if (isLocal) localStorage.setItem(key, "local");
      else localStorage.removeItem(key);
      this.refresh(cx);
      cx.notify();
    };
    const host = (id, icon, label, isLocal) => {
      const active = local === isLocal;
      return h_flex().id("files-host-" + id).min_w(0).h(24).gap(5).px(6).items_center().rounded(5)
        .cursor_pointer().text_size(12).text_color(active ? t.accent : t.muted)
        .when(active, el => el.bg(t.selected).font_semibold()).when(!active, el => el.hover(s => s.bg(t.hover)))
        .accessibility_label(label + (active ? ", selected" : "")).tooltip(isLocal ? "Browse files on this computer" : "Browse files on " + label)
        .on_click((_e, cx) => choose(isLocal, cx)).child(svg("mods/workspace-chrome/" + icon + ".svg").size(13).flex_none())
        .child(div().min_w(0).truncate().child(label));
    };
    const setFolder = (path, cx) => {
      if (!path || !this.current(context)) return;
      const key = "tree-folder:" + context.space;
      if (path === context.localBase) localStorage.removeItem(key);
      else localStorage.setItem(key, path);
      this.refresh(cx);
      cx.notify();
    };
    const button = (id, icon, label, act) => h_flex().id(id).size(23).flex_none().rounded(4).items_center().justify_center()
      .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_click((_e, cx) => act(cx)).child(svg(icon).size(14));
    return h_flex().h(32).gap(3).px(6).flex_none().items_center().border_b(1).border_color(t.border)
      .child(host("remote", "server", context.machine, false)).child(host("local", "monitor", "This computer", true))
      .when(local, el => el.child(div().flex_1())
        .when(context.cwd !== context.localBase, row => row.child(button("files-local-base", "mods/space-new/home.svg",
          "Return to " + context.localBase, cx => setFolder(context.localBase, cx))))
        .child(button("files-local-folder", "mods/workspace-chrome/folder.svg", "Choose a local folder…", cx => cx.spawn(async cx => {
          try { setFolder(await pickFolder({ prompt: "Choose a local folder to browse" }), cx); }
          catch (error) { if (this.current(context)) { this.error = String(error); cx.notify(); } }
        }))));
  }

  render(cx) {
    if (this.reviewEnv) return this.reviewEnv.render(cx);
    if (this.control) return this.control.render(cx, fileIndex()[focused()?.pane]);
    if (this.searchBridge) return div();
    if (this.serverMenu) return this.serverMenu.render(theme());
    const mode = !checking() && this.activeReview();
    if (!this.document && showReviewTree(mode)) return this.reviewPanel(mode, cx, theme(), settings().dark);
    if (this.document && mode && this.reviewLocked(mode)) {
      if (this.document.diff?.commit !== mode.id) return this.reviewDocumentView(mode, cx);
    }
    if (this.diff) {
      if (!this.paneId) this.bindDocument();
      const { diff, file } = this.document;
      if (mode && diff?.reviewId === mode.id && !diff.commit && !mode.advancing &&
          this.worktreeDiffVersion !== checkoutRevision(mode)) {
        this.worktreeDiffVersion = checkoutRevision(mode);
        this.diff.refresh(cx);
      }
      if (mode && diff?.kind === "review" && mode.id === diff.commit) {
        if (reviews()?.get(diff.commit) !== mode)
          return div().p(12).text_color(theme().muted).child(mode.worktreeError ?? "Restoring review…");
        // Restored tabs can mount before the snapshot is ready. Files outside
        // Changes are indexed lazily, when their own tab first becomes visible.
        const restored = this.restoredReview !== mode;
        this.restoredReview = mode;
        if (restored && this.diff.error && !this.diff.reviewFile) {
          const version = mode.version;
          cx.spawn(async cx => {
            await cx.sleep(0);
            if (mode.version !== version || this.diff.closed) return;
            if (!mode.fileAt(file)) {
              try { await mode.resolveFile(file); } catch { /* Show the missing file in the diff. */ }
            }
            if (this.activeReview() === mode && mode.version === version)
              this.diff?.setFull(!!diff.full || mode.fileAt(file)?.status === "unchanged", cx);
          });
        }
      }
      return this.diff.render(cx);
    }
    if (this.document && mode) this.refreshWorktree(mode, cx);
    this.edit?.configureSave(cx);
    if (this.rich && languageChanged(this.rich)) this.refreshLanguageServer(cx);
    if (this.document) {
      if (!this.paneId && !checking()) { this.bindDocument(); this.publishFile(); this.publishBufferMark(); this.publishLanguage(); }
      if (this.treeNavigation) {
        const path = this.treeNavigation; this.treeNavigation = null;
        this.show(path, cx);
      }
      if (pendingJump) this.receiveJump(cx);
    } else if (!checking()) {
      if (JSON.stringify(location(this.context)) !== this.context?.key) this.refresh(cx);
      else this.refreshIfDue(cx);
    }
    const t = theme(), font = settings();
    const api = reviews();
    const active = !this.document && this.context && api?.current(this.context);
    if (showReviewTree(active)) return this.reviewPanel(active, cx, t, font.dark);
    if (this.markedReview !== active || this.markedVersion !== active?.version) {
      this.markedReview = active;
      this.markedVersion = active?.version;
      this.reviewPaths = null;
      if (active && !active.comparison) {
        this.reviewPrefix = active.prefix;
        this.reviewPaths = new Set();
        for (const { filename } of active.files) {
          let path = filename;
          while (path && !this.reviewPaths.has(path)) {
            this.reviewPaths.add(path);
            path = parentOf(path);
          }
        }
      }
    }
    if (this.reviewTree) {
      this.reviewTree.close();
      this.reviewTree = null;
    }
    const here = this.document ? { cwd: this.root, on: this.on, space: focused()?.space } : this.context;
    const latest = here && api?.latest(here);
    const match = this.file && latest?.fileAt(this.file);
    const branch = !this.document && shared("code-status.branch");
    const showBranch = branch?.name && branch.space === activeSpace()?.id && branch.pane === focused()?.pane
      && branch.terminal === focused()?.terminal && (!this.context?.machine || (branch.on === this.on && branch.cwd
        && (branch.cwd === this.root || branch.cwd.startsWith(this.root.replace(/\/$/, "") + "/"))));
    // Native Text view hides its selection while the query has focus. Use the
    // highlighted preview for Find, leaving the tab's view preference intact.
    const references = this.rich?.references;
    const semantic = this.rich && !this.rendered && (!this.plain || this.find?.visible || references);
    const syncSelection = (event, cx) => {
      if (this.markdown?.active && event.key === "escape") return this.markdown.finish(cx);
      this.markdown?.sync(cx);
      if (semantic) this.rich?.followSelection(false, cx);
      this.completion?.observeCaret(cx);
    };
    const canGoBack = this.document && jumpHistories.get(focused()?.space)?.length > 0;
    if (this.completion?.request && !this.completion.current(this.completion.request)) this.completion.dismiss();
    this.completion?.observeCaret(cx);
    const editor = () => Editor.new(this.edit.state).font_family(font.font_family).text_size(font.font_size);
    const header = h_flex().h(42).flex_none().px(10).gap(5).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.actions), el => el.on_mouse_down("right", (_e, cx) => this.actions.openMenu("", true, cx)))
        .when(Boolean(canGoBack), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted)
          .tooltip("Go Back (Ctrl+-)").on_click((_e, cx) => this.back(cx)).child("←")))
        .when(!this.document, el => el.child(div().font_semibold().child("Files")))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim)
          .when(Boolean(this.root), el => el.tooltip(this.root)).child(this.file ?? active?.repo ?? (this.root?.split(/[\\/]/).pop() || this.root) ?? ""))
        .when(Boolean(this.actions && this.root), el => el
          .when(!latest && !!api?.available(here), row => row.child(h_flex().id("files-open-reviews").size(23)
            .flex_none().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.muted)
            .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Git reviews…")
            .on_click(() => { if (api.available(location(this.context))) api.openPicker(); })
            .child(svg("mods/gitverse/pull.svg").size(15))))
          .child(this.actions.toolbar("file", t))
          .child(this.actions.toolbar("folder", t))
          .child(this.searchButton(t)))
        .when(!!match && (match.status !== "unchanged" || mode === latest), el => el.child(div().id("file-open-review")
          .flex_none().rounded(5).px(7).py(4).text_size(12).text_color(t.accent).bg(t.raised).cursor_pointer()
          .tooltip(latest.comparison?.label ?? "Show this file with review changes").hover(s => s.bg(t.hover))
          .child(latest.prefix + " #" + latest.number).on_click((_e, cx) => {
            if (!this.selected() || reviews()?.latest(here) !== latest || latest.fileAt(match.filename) !== match) return;
            if (mode === latest && worktreeFile(mode, this.document)) {
              fileWorktrees.delete(mode);
              openDiff(reviewDocument(mode, match, true), cx);
            } else api.activate(latest.id, true, true, match.filename);
          })))
        .when(Boolean(this.edit), el => el.child(h_flex().id("open-file-find").size(24).flex_none()
          .items_center().justify_center().rounded(4).cursor_pointer().text_color(this.find?.visible ? t.accent : t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).accessibility_label("Find in file")
          .tooltip(window()?.platform === "macos" ? "Find in file (⌘F)" : "Find in file (Ctrl+F)")
          .on_click((_e, cx) => this.openFind(cx))
          .child(svg("mods/workspace-chrome/search.svg").size(15)))
          .child(this.edit.controls(cx => {
            const { start } = this.edit.state.selected_range();
            this.show(this.file, cx, cursorPosition(this.source, start), true);
            cx.notify();
          })));
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .when(Boolean(this.completion?.items), el => this.completion.bindMenu(el))
      .when(Boolean(this.press), el => el
        .on_window_mouse_move((e, cx) => this.dragMove(e, cx))
        .on_window_mouse_up("left", (_e, cx) => this.dragEnd(cx, true)))
      .on_key_down((e, cx) => {
        if (this.editorMenu) return this.editorMenu.key(e, cx);
        if (this.markdown?.active && e.key === "escape") {
          cx.stop_propagation();
          return this.markdown.finish(cx);
        }
        if (this.markdown && e.key.toLowerCase() === "a" && (window()?.platform === "macos" ? e.modifiers.platform : e.modifiers.control)) {
          cx.stop_propagation();
          return this.markdown.selectAll(cx);
        }
        if (this.find?.visible && e.key === "escape" && (this.find.focused || !this.completion?.items)) {
          cx.stop_propagation();
          return this.find.close(cx);
        }
        if (this.find?.focused) return;
        if (this.completion?.key(e, cx)) return;
        if (this.actions?.key(e, cx)) return;
        if (e.key.toLowerCase() === "f12" && this.rich?.canNavigate) {
          cx.stop_propagation(); this.jump(cx, e.modifiers.shift ? "references" : "definition");
        } else if (e.key === "escape" && this.lookup && this.lookup.mode !== "definition") {
          this.cancelReferences(); cx.stop_propagation(); cx.notify();
        } else if (references?.key(e, cx)) {
          cx.stop_propagation();
        } else if (semantic && e.key === "escape" && this.rich.card) {
          this.rich.dismiss(cx); cx.stop_propagation();
        } else if (semantic && e.key === "escape" && this.rich.peek) {
          this.rich.closePeek(cx); cx.stop_propagation();
        } else if (e.key === "left" && e.modifiers.alt && canGoBack) {
          cx.stop_propagation(); this.back(cx);
        }
      })
      .on_key_up(syncSelection)
      // Fallback for native shortcuts when macOS omits the key-up under Command.
      .on_modifiers_changed(syncSelection)
      .child(this.actions ? this.actions.anchor(header, "") : header)
      .when(!this.document && !!latest, el => el.child(this.fileModes(latest, !!active, t)))
      .when(!!active && (active.env === "available" || active.env === "ready"), el =>
        el.child(reviewEnvRow(active, t, font.dark, () => this.activeReview() === active)))
      .when(Boolean(this.actions && this.context?.machine), el => el.child(this.hostSelector(t)))
      .when(Boolean(showBranch), el => el.child(h_flex().h(26).flex_none().px(12).gap(6).items_center().border_b(1)
        .border_color(t.border).text_color(t.accent).tooltip("Git branch: " + branch.name)
        .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none())
        .child(div().min_w(0).truncate().text_size(12).font_semibold().child(branch.name))))
      .when(Boolean(this.actions?.form), el => el.child(this.actions.controls(t)))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t, settings().dark, this.unsavedEntries()))
        .when(this.target === "", el => el.bg(t.hover))
        .on_mouse_down("right", (_e, cx) => this.actions.openMenu("", true, cx))
        // Below the rows (or past a row this move already reached) is the root folder.
        .on_mouse_move((e, cx) => {
          this.treeBox = e.bounds;
          if (this.rowMove?.x !== e.position.x || this.rowMove?.y !== e.position.y) this.dragOver("", cx);
        })
        .when(Boolean(this.error) || (!this.entries.get("")?.length && !this.gitTree.deleted.get("")?.size), el => el.child(div().p(8).text_size(12).text_color(t.dim)
          .child(this.error || (this.loading && !this.entries.has("") ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(!this.file && Boolean(this.press?.drag), el => el.child(div().flex_none().px(10).py(5).border_t(1).border_color(t.border)
        .text_size(11).text_color(this.target != null ? t.foreground : t.dim).truncate()
        .child(this.target != null ? "Move to " + (this.target || this.root?.split(/[\\/]/).pop() || "the root folder")
          : this.press?.drag?.open ? "Drop on a folder to move, on the tab bar to open" : "Drop on a folder to move")))
      .when(Boolean(this.find?.visible), el => el.child(this.find.render(t)))
      .when(Boolean((this.rich || this.picture) && !this.find?.visible), el => el.child(h_flex().h(28).flex_none().px(10).gap(8).items_center()
        .when(Boolean(this.rendered), bar => bar.child(this.rendered.toolbar(t, this.source)))
        .when(Boolean(!this.rendered && this.rich?.canNavigate), bar => bar
          .child(div().id("go-definition").cursor_pointer().px(5).rounded(4).text_size(12).text_color(t.accent)
            .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.jump(cx)).child("Go to Definition"))
          .child(div().text_size(11).text_color(t.dim).child("F12"))
          .child(div().id("find-references").cursor_pointer().px(5).rounded(4).text_size(12).text_color(t.accent)
            .hover(s => s.bg(t.hover)).tooltip("Find All References (Shift+F12)")
            .on_click((_e, cx) => this.jump(cx, "references")).child("References"))
          .child(div().text_size(11).text_color(t.dim).child("Shift+F12")))
        .when(Boolean(!this.rendered && this.completion?.enabled), bar => bar.child(div().id("complete-file").cursor_pointer()
          .px(5).rounded(4).text_size(12).text_color(t.accent).hover(s => s.bg(t.hover))
          .tooltip("Show completions (Ctrl+Space)").on_click((_e, cx) => {
            this.edit.state.focus(); this.completion.trigger(cx);
          }).child("Complete")))
        .when(!this.rendered, bar => bar.child(div().flex_1()))
        .when(Boolean(this.previewLabel), bar => bar.child(div().id("preview-mode").cursor_pointer()
          .flex_none().text_color(t.accent).text_size(12).px(8).py(3).rounded(4).hover(s => s.bg(t.hover))
          .tooltip(this.rendered ? "Show source" : "Show rendered view")
          .on_click((_e, cx) => this.togglePreview(cx)).child(this.previewLabel)))
        .when(!this.rendered, bar => bar.child(div().id("source-mode").cursor_pointer()
          .text_color(t.muted).text_size(11).px(5).tooltip(this.plain ? "Show syntax colors" : "Show native editor and folding")
          .on_click((_e,cx)=>this.toggleSource(cx)).child(this.plain ? "Symbol view" : "Text view")))))
      .when(Boolean(this.edit?.notice), el => el.child(div().px(12).py(3).text_size(12)
        .text_color(this.edit.error ? t.ansi1 : t.muted).child(this.edit.notice)))
      .when(Boolean(this.message), el => el.child(div().px(12).py(2).text_size(11).text_color(t.muted).child(this.message ?? "")))
      .when(Boolean(this.completion?.notice), el => el.child(div().px(12).py(2).text_size(11)
        .text_color(t.muted).child(this.completion.notice)))
      .when(Boolean(this.markdown), el => el.child(this.markdown.render(this.source, editor(), t, cx)))
      .when(Boolean(this.picture), el => el.child(this.picture.render(t)))
      .when(Boolean(this.file && !this.rendered), el => el.child(this.edit
        ? (semantic ? this.rich.render(t, editor()) : v_flex().id("source-view").relative().flex_1().min_h(0)
          .on_size_change((size, cx) => {
            if (!this.completion) return;
            const zoom = settings().zoom || 1;
            this.completion.nativeSize = { width: size.width / zoom, height: size.height / zoom };
            if (this.completion.items) cx.notify();
          })
          .on_mouse_up("left", (_e, cx) => this.completion?.observeCaret(cx))
          .on_click((e, cx) => {
            if (window()?.platform === "macos" ? e.modifiers.platform : e.modifiers.control) this.jump(cx, "navigate");
          })
          .child(editor().flex_1().min_h(0))
          .when(Boolean(this.completion?.items), el => el.child(this.completion.popup())))
          .when(Boolean(this.edit.comment), el => el.key_context("FileComment")
            .on_action("file_comment", () => this.edit.toggleComment())
            .on_key_down((e, cx) => this.edit.commentKey(e, cx)))
          .on_mouse_down("right", (e, cx) => EditorMenu.open(this, e, semantic, cx))
          .when(Boolean(this.editorMenu), el => el.child(this.editorMenu.render(t)))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
