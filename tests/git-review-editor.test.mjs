import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/editor/mods/files-code/", import.meta.url);
const mod = name => new URL(name + ".js", dir);

function setup(extra = {}) {
  const { cx, settle } = events();
  const space = { id: "one", active: true, tabs: [{ id: "editor" }] };
  const focus = { space: space.id, pane: "local", cwd: "/elsewhere" };
  const context = { cwd: "/project", on: "build", space: space.id };
  const called = [], actions = [], panes = [], marks = {}, docs = {};
  const session = {
    id: "review", number: 5, prefix: "PR", worktree: "/work/review", context,
    async resolveFile(filename) {
      called.push(filename);
      return { filename, status: "unchanged" };
    },
  };
  const registry = { active: session, mode(id) { return id === space.id ? this.active : undefined; } };
  const element = new Proxy({}, { get: () => () => element });
  const host = {
    [Symbol.for("herdr.git-reviews")]: registry, View: class {},
    ...functionsFrom(mod("git-tree"), {}, ["pathKey"]),
    ...functionsFrom(mod("navigation"), {}, ["absolute", "cursorPosition"]),
    ...functionsFrom(mod("source-control"), {}, ["reviewDocument"]),
    ...functionsFrom(mod("split-diff"), {}, ["revision"]),
    spaces: () => [space], focused: () => focus, panes: () => panes,
    checking: () => false, theme: () => ({}), v_flex: () => element,
    shared: key => key === "files-code.tabs" ? marks : key === "files-code.documents" ? docs : undefined,
    run: (name, args) => actions.push([name, structuredClone(args)]),
    SplitDiff: class {
      constructor(doc) { this.doc = doc; }
      render() { return this.doc; }
      close() { this.closed = true; }
    },
    ...extra,
  };
  const api = functionsFrom(mod("main"), host, ["Files", "location", "sourceLocation", "reviewPath",
    "openReviewResult", "dismissReview", "reviewTabs", "reviewJump", "canAdvance", "editors", "reviewForms"]);
  return { ...api, cx, settle, session, focus, registry, space, actions, called, panes, marks, docs };
}

test("The review bridge checks only buffers, drafts and in-flight writes belonging to the advancing checkout", () => {
  const host = {};
  const { Files, cx, session, editors, reviewTabs, reviewForms, panes, docs } = setup({
    globalThis: host, props: () => ({ searchBridge: true }), nextCommand: () => new Promise(() => {}),
  });
  const bridge = new Files();
  bridge.init(null, cx);
  const { canAdvance } = host[Symbol.for("herdr.files-code.reviews")];
  const edit = { path: "/work/review/src/app.js", on: "build", dirty: true };
  editors.add({ edit });
  assert.equal(canAdvance(session), false);
  edit.dirty = false;
  edit.saving = true;
  assert.equal(canAdvance(session), false);
  edit.on = "another";
  assert.equal(canAdvance(session), true);
  edit.on = "build";
  for (const path of ["/work/review-copy/app.js", "/project/src/app.js"]) {
    edit.path = path;
    assert.equal(canAdvance(session), true);
  }
  docs.hidden = { on: "build", unsaved: { path: "/work/review/app.js" } };
  assert.equal(canAdvance(session), true, "closed pane records do not block refresh");
  panes.push({ pane: "hidden" });
  assert.equal(canAdvance(session), false);
  delete docs.hidden.unsaved;
  const diff = { doc: { diff: { commit: session.id } }, message: { value: () => "draft" } };
  reviewTabs.add({ diff });
  assert.equal(canAdvance(session), false);
  diff.message.value = () => "";
  assert.equal(canAdvance(session), true);
  diff.busy = true;
  assert.equal(canAdvance(session), false);
  diff.doc.diff.commit = "other";
  assert.equal(canAdvance(session), true);
  const env = { session, dirty: true };
  reviewForms.add({ reviewEnv: env });
  assert.equal(canAdvance(session), false);
  env.dirty = false;
  reviewForms.add({ snapshot: { view: { ...diff, doc: { diff: { commit: session.id } } } } });
  assert.equal(canAdvance(session), false);
});

test("An updated checkout reloads a clean editor in place without losing edits made during the read", async () => {
  let finish, started, reads = 0;
  const reading = new Promise(resolve => { started = resolve; });
  const { Files, session, cx, settle, actions } = setup({
    isRaster: () => false, exec: async () => ({ code: 0 }),
    readTextFile(path, { on }) {
      assert.equal(path, "/work/review/src/app.js");
      assert.equal(on, "build");
      if (++reads === 1) return "updated";
      return new Promise(resolve => { finish = resolve; started(); });
    },
  });
  const shown = [], view = new Files();
  Object.assign(session, { branch: "herdr/pr-5", version: 1 });
  Object.assign(view, { root: session.worktree, on: "build", file: "src/app.js", source: "first\nsecond",
    spaceId: "one", openRequest: {}, edit: { raw: "first\nsecond", state: { selected_range: () => ({ start: 8 }) } },
    show(file, context, position, discard, result) {
      this.loadedVersion = session.version;
      shown.push([file, { ...position }, discard, result.raw]);
    } });
  view.refreshWorktree(session, cx);
  view.refreshWorktree(session, cx);
  await settle();
  assert.deepEqual(shown, [["src/app.js", { line: 1, character: 2 }, false, "updated"]]);
  session.version++;
  session.advancing = true;
  view.refreshWorktree(session, cx);
  session.advancing = false;
  view.edit.dirty = true;
  view.refreshWorktree(session, cx);
  await settle();
  assert.equal(reads, 1);
  view.edit.dirty = false;
  view.refreshWorktree(session, cx);
  await reading;
  view.edit.dirty = true;
  finish("a newer revision");
  await settle();
  assert.equal(shown.length, 1);
  assert.equal(view.loadedVersion, 1);
  assert.deepEqual(actions, []);
});

test("Selecting a commit leaves the actual worktree editor, directory and disk reads alone", async () => {
  const { Files, session, cx, settle, location, sourceLocation } = setup({ readTextFile: assert.fail, exec: assert.fail });
  Object.assign(session, { branch: "review", version: 0, headSha: "a".repeat(40) });
  const before = location(), view = new Files();
  Object.assign(view, { root: session.worktree, file: "src/app.js", on: session.context.on,
    loadedVersion: session.headSha, spaceId: "one", document: { root: session.worktree, file: "src/app.js", on: "build" } });
  session.comparison = { kind: "commit", to: "b".repeat(40), from: "c".repeat(40) };
  session.version++;
  view.refreshWorktree(session, cx);
  await settle();
  assert.deepEqual(location(), before);
  assert.deepEqual(sourceLocation(), before);
  assert.equal(view.reviewLocked(), false);
  assert.equal(view.loadedVersion, session.headSha);
});

test("Local tabs display the PR version and block editing without replacing their original buffers", async () => {
  const { Files, cx, settle, session, called, registry, location, sourceLocation } = setup();
  const view = new Files();
  view.document = { root: "/project/src", file: "app.js", on: "build" };
  view.spaceId = "one";
  view.paneId = "local";
  view.edit = { dirty: true, save: assert.fail, configureSave: assert.fail, source: "draft" };
  assert.equal(location(), session.context);
  assert.equal(sourceLocation(), session.context);
  view.render(cx);
  await settle();
  const shown = view.render(cx);
  assert.equal(shown.diff.kind, "review");
  assert.equal(shown.diff.commit, session.id);
  assert.equal(shown.diff.full, true);
  assert.equal(shown.file, "src/app.js");
  assert.deepEqual(called, ["src/app.js"]);
  for (const command of ["save", "replace", "complete", "reopen"]) assert.equal(view.reviewCommand(command, cx), true);
  assert.throws(() => view.checkTreeChange({ action: "delete" }), /Exit review/);
  view.spaceId = "other";
  assert.equal(view.reviewCommand("save", cx), false);
  view.spaceId = "one";
  registry.active = null;
  assert.equal(view.reviewCommand("save", cx), false);
  assert.equal(view.edit.source, "draft");
  assert.equal(view.edit.dirty, true);
  assert.equal(view.document.file, "app.js");
});

test("Worktree documents are editable without exposing the original clone or an unrelated tab", () => {
  const { Files, session, location, sourceLocation, cx, space, focus } = setup();
  session.branch = "herdr/pr-5";
  session.context.space = "main";
  const ctx = { cwd: session.worktree, on: "build", space: space.id, reviewId: session.id };
  assert.deepEqual(structuredClone(location()), ctx);
  assert.deepEqual(structuredClone(sourceLocation()), ctx);
  const view = new Files();
  view.context = { ...ctx, key: JSON.stringify(ctx) };
  view.spaceId = space.id;
  view.paneId = focus.pane;
  view.checkTreeChange({ action: "file", context: view.context });
  assert.throws(() => view.checkTreeChange({ action: "file", context: session.context }), /Exit review/);
  view.document = { root: session.worktree, on: "build", file: "src/app.js" };
  for (const command of ["save", "replace", "complete", "reopen"])
    assert.equal(view.reviewCommand(command, cx), false);
  assert.equal(view.reviewLocked(), false);
  view.document.diff = { kind: "working", reviewId: session.id };
  assert.equal(view.reviewLocked(), false);
  view.document.diff.reviewId = "previous";
  assert.equal(view.reviewLocked(), true);
  view.document.diff = null;
  for (const path of ["../secret", ".env", ".git/config", "/project/app.js", "/outside/file"]) {
    view.file = path;
    assert.equal(view.reviewLocked(), true);
  }
  view.file = "src/app.js";
  view.document.root = session.context.cwd;
  assert.equal(view.reviewLocked(), true);
});

test("Edit follows a unique line in the current buffer and leaves ambiguous jumps at the original number", () => {
  const { reviewJump } = setup();
  const target = { line: 1, character: 0, reviewText: "  return value;" };
  const shifted = "first\ninserted\n  return value;\nend";
  assert.deepEqual({ ...reviewJump(target, shifted) }, { line: 2, character: 0 });
  assert.equal(reviewJump(target, shifted + "\n  return value;").line, 1);
  assert.equal(reviewJump(target, "short").line, 0);
  assert.equal(target.line, 1);
});

test("Saving a review file checks the branch and rejects private paths and links", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "review edit ")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "checkout"), branch = "herdr/pr-42";
  const env = { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "" };
  const run = (cmd, args) => spawnSync(cmd, args, { env, cwd: home, encoding: "utf8" }).status;
  assert.equal(run("git", ["init", "-q", "-b", branch, root]), 0);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/file"), "hello");
  writeFileSync(join(root, ".env"), "demo");
  const outside = join(home, "outside");
  writeFileSync(outside, "untouched");
  symlinkSync(outside, join(root, "link"));
  linkSync(outside, join(root, "hardlink"));
  const { checkReviewFile } = functionsFrom(mod("main"), {
    View: class {},
    exec(cmd, args, { on }) {
      assert.equal(on, "build");
      return { code: run(cmd, args) };
    },
  }, ["checkReviewFile"]);
  const check = path => checkReviewFile(root, join(root, path), "build", branch);
  await check("src/file");
  for (const path of [".env", ".git/HEAD", "../outside", "link", "hardlink", "src"])
    await assert.rejects(check(path), /file path/);
  assert.equal(run("git", ["-C", root, "symbolic-ref", "HEAD", "refs/heads/other"]), 0);
  await assert.rejects(check("src/file"), /review branch/);
});

test("Search hits open editable worktree files and reject stale, unrelated and private paths", () => {
  const { session, cx, registry, openReviewResult, actions } = setup();
  session.branch = "herdr/pr-5";
  const doc = { root: session.worktree, on: "build", file: "unchanged.txt" };
  const request = { space: "one", doc, target: { line: 27, character: 2 } };
  const navigate = (space, file, target) => actions.push([space.id, structuredClone(file), target]);
  for (const change of [{ root: "/project" }, { file: "/etc/hosts" }, { file: "/project/app.js" },
      { file: "../notes" }, { on: null }, { file: ".env" }, { file: ".GIT/config" }]) {
    openReviewResult(session, { ...request, doc: { ...doc, ...change } }, cx, navigate);
  }
  registry.active = null;
  openReviewResult(session, request, cx, navigate);
  assert.deepEqual(actions, []);
  registry.active = session;
  openReviewResult(session, request, cx, navigate);
  assert.deepEqual(actions, [["one", doc, request.target], ["files-code.search-focus", undefined]]);
});

test("Exit only dismisses new, unpinned review previews without drafts or other panes", () => {
  const { reviewTabs, dismissReview, space, panes, marks, actions } = setup();
  for (const id of ["preview", "pinned", "old", "draft", "split", "sending", "other-space"]) {
    if (id !== "other-space") space.tabs.push({ id });
    panes.push({ pane: id, tab: id });
    reviewTabs.add({ paneId: id, diff: { busy: id === "sending", message: { value: () => id === "draft" ? "hello" : "" } } });
  }
  panes.push({ pane: "shell", tab: "split" });
  marks.pinned = { kind: "pinned" };
  dismissReview(space, new Set(["old", "editor"]));
  assert.deepEqual(actions, [["tab.close", { id: "preview" }]]);
});

test("A restored tab loads an unchanged file once after its dedicated review is available", async () => {
  const { Files, cx, settle, session, called, registry } = setup();
  const opened = [];
  const view = new Files();
  view.document = { root: "/project", file: "docs/README", on: "build",
    diff: { kind: "review", commit: session.id, entry: { status: "" }, full: true } };
  view.spaceId = "one";
  view.paneId = "saved";
  view.diff = { error: "Review expired", render() {}, setFull(full) { opened.push(full); } };
  session.fileAt = () => undefined;
  registry.get = id => id === session.id ? session : null;
  view.render(cx);
  view.render(cx);
  assert.deepEqual(opened, []);
  await settle();
  assert.deepEqual(called, ["docs/README"]);
  assert.deepEqual(opened, [true]);
});
