import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom, view } from "./mod-view.mjs";

const mod = name => new URL(`../packages/editor/mods/${name}/main.js`, import.meta.url);
const search = functionsFrom(new URL("search.js", mod("project-search")), {}, ["pieces", "literal", "args"]);
const layout = JSON.parse(readFileSync(new URL("../layouts/code-files.json", import.meta.url)));
const child = (parent, id) => parent.children.find(node => node.id === id);
const stack = child(child(child(layout, "work-body"), "panel"), "panel-body");
const commands = child(layout, "search-commands");

async function openSearch(extra = {}) {
  const { cx, settle } = events();
  // The panel uses timestamps to distinguish requests. Simulated clicks can
  // otherwise land in the same millisecond and look like the same request.
  let tick = Date.now();
  const clock = { now: () => ++tick };
  const clicks = {}, data = {}, timers = [], images = [], calls = [], labels = [];
  const focus = { space: "a", pane: "b", cwd: "/local", tab: "t" };
  const state = { active: stack.active, query: "", focuses: 0 };
  cx.stop_propagation = () => {};
  cx.timer = { after: (_, fn) => timers.push(fn) };

  // Keep the handlers attached to actual rendered buttons, including .when() branches.
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, key) => (arg, cb) => {
      if (key === "id") id = arg;
      if (key === "child" && typeof arg === "string") labels.push(arg);
      if (key === "on_click") clicks[id] = arg;
      if (key === "on_key_down" && id === "project-search") state.key = arg;
      if (key === "when" && arg) cb(node);
      return node;
    } });
    return node;
  }
  const host = {
    Date: clock,
    checking: () => true, focused: () => focus,
    localStorage: { setItem(_key, text) {
      state.kept = JSON.parse(text);
      state.saved = state.kept.query;
    } },
    spaces: () => [{ active: true, id: focus.space, tabs: [{ id: focus.tab, active: true }] }],
    panes: () => [{ tab: focus.tab, pane: focus.pane, terminal: "term", cwd: focus.cwd }],
    theme: () => ({}), settings: () => ({ dark: true }),
    div: element, v_flex: element, h_flex: element, svg: element,
    image(path) { images.push(path); return element(); },
    projectIcon: (path, dark) => `${dark ? "dark" : "light"}/${path}`,
    shared: key => data[key], setShared: (key, value) => data[key] = value,
    layout: () => layout, home: () => "/home", fieldKeys: { watch() {} },
    search, ops: {
      waiting: () => false, under: (root, path) => root + "/" + path,
      base: path => path.split("/").pop(), parent: path => path.split("/").slice(0, -1).join("/"),
    },
    run(command, args) {
      calls.push(command);
      if (command === "project-search.open") keys.summon(listener.props.show);
      if (command === "layout.select") {
        assert.equal(args.stack, stack.id);
        assert.ok(child(stack, args.child));
        state.active = args.child;
      }
    },
  };
  const files = view(mod(child(stack, "files").content.mod), host);
  Object.assign(files, {
    root: "/remote/project", on: "remote", actions: { toolbar: element, anchor: x => x },
    rows: () => [], unsavedEntries: () => [], entries: new Map(), gitTree: { deleted: new Map() },
  });
  const listener = child(commands, "search-keys").content;
  assert.equal(listener.props.keys, true);
  const keys = view(mod(listener.mod), host);
  const block = child(stack, "search").content;
  const panel = view(mod(block.mod), { ...host, Input: { new: element }, props: () => block.props, checking: () => false, ...extra });
  Object.assign(panel, {
    back: block.props.back, query: {
      value: () => state.query, set_value: s => state.query = s,
      focus: () => state.focuses++, set_selected_range() {},
    },
    handle: { is_focused: () => false }, placing: 0, held: new Map(), turn: 0,
    form: element, status: element, top: async cwd => cwd,
    opt: { details: false }, to: { value: () => "" }, exclude: { value: () => "" },
    include: { value: () => state.include ?? "", set_value: value => state.include = value },
    history: [], folded: new Set(), limit: 100,
  });

  files.render(cx);
  assert.equal(state.active, "files");
  clicks["files-search"]({}, cx);
  assert.equal(state.active, "search");
  panel.render(cx);
  await settle();
  assert.equal(panel.ctx.root, files.root);
  assert.equal(panel.ctx.on, files.on);
  async function findInFolder(path) {
    files.searchFolder(files.root + "/" + path);
    panel.render(cx);
    await settle();
  }
  async function shortcut() {
    keys.toggle(listener.props.show, cx);
    panel.render(cx);
    await settle();
  }
  return { cx, settle, panel, state, clicks, timers, data, images, calls, findInFolder, shortcut, clock, labels, ops: host.ops, focus };
}

for (const exit of ["escape", "×"]) {
  test(`Find in Folder → ${exit} → Cmd+Shift+F starts without the folder restriction`, async () => {
    const { cx, state, panel, clicks, findInFolder, shortcut, timers } = await openSearch();
    await findInFolder("packages");
    assert.equal(panel.options().include, "./packages");
    if (exit === "escape") state.key({ key: "escape" }, cx);
    else clicks["ps-clear"]({}, cx);
    assert.equal(state.active, "files");
    timers.splice(0).forEach(fn => fn(cx));
    assert.equal(state.kept.include, "");
    await shortcut();
    assert.equal(state.active, "search");
    assert.equal(panel.include.value(), "");
    assert.equal(panel.options().include, "");
    assert.equal(panel.opt.details, false);
  });
}

test("temporary folders preserve manual filters and never replace them in storage", async () => {
  const { cx, state, panel, findInFolder } = await openSearch();
  panel.opt.details = true;
  panel.include.set_value("*.ts");
  await findInFolder("src");
  await findInFolder("docs");
  assert.equal(panel.options().include, "./docs");
  assert.equal(state.kept.include, "*.ts");
  state.key({ key: "escape" }, cx);
  assert.equal(panel.options().include, "*.ts");
  await findInFolder("tests");
  panel.include.set_value("*.py");
  panel.edited("include", cx);
  state.key({ key: "escape" }, cx);
  assert.equal(state.kept.include, "*.py");
  assert.equal(panel.options().include, "*.py");
});

for (const query of ["functionsFrom", ""]) {
  test(`closing search with ${query ? "a query" : "an empty field"} restores Files without stealing focus`, async () => {
    const { cx, settle, panel, state, clicks, timers, data, clock } = await openSearch();
    state.query = query;
    panel.result = { files: [], count: 0 };
    panel.render(cx);
    const before = state.focuses;
    clicks["ps-clear"]({}, cx);
    await settle();
    assert.equal(state.active, "files");
    assert.equal(state.query, "");
    assert.equal(state.saved, "");
    assert.equal(panel.result, null);
    timers.splice(0).forEach(fn => fn(cx));
    assert.equal(state.focuses, before);

    // Keyboard search should use the current terminal again.
    data["project-search.ask"] = { at: clock.now() };
    panel.render(cx);
    await settle();
    assert.equal(panel.ctx.root, "/local");
    assert.equal(panel.ctx.on, null);
  });
}

for (const field of ["query", "to", "include", "exclude", null]) {
  test(`Esc in ${field ? `the "${field}" input` : "the results"} returns to Files and cancels delayed focus`, async () => {
    const { cx, panel, state, timers, calls } = await openSearch();
    state.query = field === "query" ? "" : "sample";
    panel.result = { files: [], count: 0 };
    panel.field = field;
    if (field) {
      panel[field] ??= {};
      panel[field].blur = () => { panel.field = null; };
    } else panel.handle.is_focused = () => true;
    const before = state.focuses;
    let stopped = false;
    cx.stop_propagation = () => { stopped = true; };
    state.key({ key: "escape" }, cx);
    assert.equal(stopped, true);
    assert.equal(state.active, "files");
    assert.equal(state.saved, "");
    assert.equal(panel.result, null);
    assert.equal(panel.field, null);
    if (!field) assert.equal(calls.at(-1), "pane.focus");
    timers.forEach(fn => fn(cx));
    assert.equal(state.focuses, before);
  });
}

test("Esc in a standalone search leaves its query intact", async () => {
  const { cx, panel, state, calls } = await openSearch();
  panel.back = null;
  state.query = "sample";
  state.key({ key: "escape" }, cx);
  assert.equal(state.query, "sample");
  assert.equal(state.active, "search");
  assert.equal(calls.at(-1), "pane.focus");
});

test("result groups use project icons and route the selected range to files-code", async () => {
  const { cx, panel, state, clicks, images, data, calls } = await openSearch();
  const bridge = child(commands, "search-editor").content;
  assert.equal(bridge.mod, "files-code");
  assert.equal(bridge.props.searchBridge, true);
  state.query = "Skillshare";
  const match = { id: "hit", line: 107, start: 3, end: 13, body: "## Skillshare", hit: state.query, lead: 0 };
  const file = "docs/README.md";
  panel.result = { ...panel.ctx, files: [{ path: file, matches: [match] }], count: 1 };
  panel.render(cx);
  assert.deepEqual(images, ["dark/" + file]);
  clicks["ps-m-hit"]({}, cx);
  assert.equal(calls.at(-1), "files-code.search-result");
  const request = structuredClone(data["project-search.result"]);
  assert.equal(request.space, "a");
  assert.deepEqual(request.doc, { root: "/remote/project", file, on: "remote" });
  assert.deepEqual(request.target, { line: 106, character: 3, length: 10 });
});

async function reviewSearch(machine = "build") {
  const finds = [], writes = [], overlays = [];
  const sessions = new Map(), worktree = "/reviews/42";
  const session = { id: "review-42", prefix: "MR", number: 42, branch: "review/42", worktree, context: { on: machine } };
  const bridge = {
    mode: space => sessions.get(space),
    isReviewFolder: (path, on) => on === machine && (path === worktree || path.startsWith(worktree + "/")),
  };
  const host = await openSearch({
    globalThis: { [Symbol.for("herdr.git-reviews")]: bridge },
    openOverlay: overlay => overlays.push(overlay.props), notify() {},
  });
  const { panel, state, clicks, labels, cx, settle, ops } = host;
  delete panel.form;
  delete panel.status;
  state.to = "after";
  Object.assign(panel, { panelId: "test", revision: 0, undos: new Map(),
    to: { value: () => state.to, set_value: s => state.to = s } });
  panel.opt.replacing = true;
  state.query = "before";
  Object.assign(ops, {
    token: () => "test", stop: async () => {},
    async find(root, on, o) {
      finds.push({ root, on, replacing: o.replacing, to: o.to });
      const m = { id: "hit", line: 4, start: 0, end: 6, body: "before", hit: "before", lead: 0, to: o.to };
      return { files: [{ path: "file.js", matches: [m] }], count: 1 };
    },
    async replace(root, on, plan) {
      writes.push(["replace", root, on]);
      const changed = plan.map(({ path, edits }) => ({
        path, abs: ops.under(root, path), before: edits[0].hit, after: edits[0].to, count: edits.length,
      }));
      return { changed, missed: [] };
    },
    async restore(on, files) { writes.push(["undo", files[0].abs, on]); return { restored: 1, missed: [] }; },
  });
  async function draw() {
    panel.render(cx);
    await settle();
    for (const key of Object.keys(clicks)) delete clicks[key];
    labels.length = 0;
    panel.hot = "hit";
    panel.render(cx);
  }
  return { ...host, finds, writes, overlays, sessions, session, worktree, draw };
}

test("review search waits for the worktree, uses the review machine and opens only live results", async () => {
  const { panel, sessions, session, worktree, draw, clicks, labels, finds, data, cx } = await reviewSearch();
  panel.fixed = { cwd: "/pinned", on: null };
  sessions.set("a", session);
  session.worktree = null;
  await draw();
  assert.equal(panel.ctx, null);
  assert.ok(labels.some(label => label.includes("review worktree")));
  assert.equal(clicks["ps-replacing"], undefined);
  panel.go(cx);
  assert.deepEqual(finds, []);
  session.worktreeError = "Unable to check out this review.";
  await draw();
  assert.ok(labels.includes(session.worktreeError));
  session.worktree = worktree;
  await draw();
  assert.deepEqual(finds, [{ root: worktree, on: "build", replacing: true, to: "after" }]);
  assert.ok(labels.includes("build: MR #42"));
  const click = clicks["ps-m-hit"];
  click({}, cx);
  assert.deepEqual(structuredClone(data["project-search.result"].doc), { root: worktree, on: "build", file: "file.js" });
  assert.deepEqual(structuredClone(data["project-search.result"].target), { line: 3, character: 0, length: 6 });
  data["project-search.result"] = null;
  sessions.delete("a");
  click({}, cx);
  await draw();
  click({}, cx);
  assert.equal(data["project-search.result"], null);
  assert.deepEqual(finds.at(-1), { root: "/pinned", on: null, replacing: true, to: "after" });
});

test("replace and undo cannot cross a review boundary through commands, menus or old buttons", async () => {
  const { panel, sessions, session, worktree, draw, clicks, cx, settle, writes, overlays, data, clock } = await reviewSearch();
  panel.undos.set(panel.ctx.key, { count: 1, on: "remote", files: [{ abs: "/remote/project/file.js" }] });
  panel.go(cx);
  await draw();
  const replace = clicks["ps-r-hit"], undo = clicks["ps-undo"];
  clicks["ps-all"]({}, cx);
  const request = overlays.pop().confirm.request;
  session.worktree = null;
  sessions.set("a", session);
  replace({}, cx);
  undo({}, cx);
  panel.act(request, cx);
  data["project-search.ask"] = { at: clock.now(), to: "ignored", tree: { cwd: worktree, on: "build", space: "a", pane: "b", from: "/local" } };
  await draw();
  for (const id of ["ps-replacing", "ps-all", "ps-r-hit", "ps-undo"]) assert.equal(clicks[id], undefined);
  assert.equal(panel.to.value(), "after");
  panel.command("undo", cx);
  panel.askAll();
  assert.deepEqual(overlays, []);
  session.worktree = worktree;
  await draw();
  replace({}, cx);
  undo({}, cx);
  panel.act(request, cx);
  const f = panel.result.files[0];
  panel.menu(f, f.matches[0]);
  const menu = overlays.pop().menu;
  assert.equal(menu.replace, true);
  const reviewReplace = clicks["ps-r-hit"];
  panel.askAll();
  const reviewRequest = overlays.pop().confirm.request;
  sessions.delete("a");
  await draw();
  reviewReplace({}, cx);
  replace({}, cx);
  undo({}, cx);
  panel.act(request, cx);
  panel.act(reviewRequest, cx);
  panel.act({ ...menu, op: "replace" }, cx);
  await settle();
  assert.deepEqual(writes, []);
  assert.equal(panel.ctx.root, "/remote/project");
  clicks["ps-undo"]({}, cx);
  await settle();
  await draw();
  clicks["ps-r-hit"]({}, cx);
  await settle();
  assert.deepEqual(writes, [["undo", "/remote/project/file.js", "remote"], ["replace", "/remote/project", "remote"]]);
});

for (const on of [null, "build"]) {
  test(`replace and undo stay in the active ${on ?? "local"} review worktree`, async () => {
    const { panel, session, sessions, worktree, draw, data, clock, cx, settle, clicks, overlays, writes } = await reviewSearch(on);
    sessions.set("a", session);
    data["project-search.ask"] = { at: clock.now(), to: "updated", folder: worktree + "/src", on };
    await draw();
    assert.equal(panel.options().include, "./src");
    assert.equal(panel.result.o.to, "updated");
    assert.ok(clicks["ps-replacing"]);
    clicks["ps-all"]({}, cx);
    const request = overlays.pop().confirm.request;
    assert.equal(request.root, worktree);
    assert.equal(request.on, on);
    panel.act(request, cx);
    await settle();
    await draw();
    const undo = clicks["ps-undo"];
    assert.ok(undo);
    sessions.delete("a");
    await draw();
    assert.equal(clicks["ps-undo"], undefined);
    undo({}, cx);
    sessions.set("a", session);
    await draw();
    clicks["ps-undo"]({}, cx);
    await settle();
    assert.deepEqual(writes, [["replace", worktree, on], ["undo", worktree + "/file.js", on]]);
  });
}

test("review filters exclude root credentials and Git metadata even with explicit includes and ignored files", async () => {
  const { panel, sessions, session, draw, ops, cx, settle, clicks, images, worktree } = await reviewSearch();
  sessions.set("a", session);
  panel.opt.details = panel.opt.ignored = true;
  panel.include.set_value(".env, .git, *.js");
  panel.exclude.value = () => "dist";
  const find = ops.find;
  ops.find = async (...args) => {
    const result = await find(...args);
    for (const path of [".env", ".ENV", ".herdr-env-temp", ".herdr-" + "a".repeat(16), ".herdr-" + "b".repeat(32),
      ".git", ".git/config", "../file.js", "/file.js", "./.env", "dir/../.env"]) {
      result.files.push({ ...result.files[0], path });
      result.count++;
    }
    return result;
  };
  await draw();
  const args = search.args(panel.result.o);
  assert.ok(args.includes("--no-ignore"));
  assert.ok(args.includes("!**/dist"));
  for (const name of [".env", ".git"]) {
    assert.ok(args.includes("**/" + name));
    assert.ok(args.indexOf("!/" + name) > args.indexOf("**/" + name));
  }
  assert.deepEqual(images, ["dark/file.js"]);
  assert.equal(panel.result.count, 1);
  assert.equal(panel.plan().length, 1);
  assert.equal(panel.plan()[0].path, "file.js");
  assert.equal(clicks["ps-f-.env"], undefined);
  clicks["ps-r-hit"]({}, cx);
  await settle();
  assert.equal(panel.undos.get(panel.ctx.key).files[0].abs, worktree + "/file.js");
});

test("ripgrep skips review symlinks, .env and private temporary files even with --follow configured", t => {
  if (process.platform === "win32" || spawnSync("rg", ["--version"]).error?.code === "ENOENT")
    return t.skip("Requires ripgrep and POSIX symlinks");
  const fixture = mkdtempSync(join(tmpdir(), "review-rg-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const root = join(fixture, "worktree"), outside = join(fixture, "outside"), config = join(fixture, "rg.conf");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(config, "--follow\n");
  writeFileSync(join(outside, "other.js"), "needle\n");
  for (const file of ["file.js", ".git", ".env", ".herdr-env-save", ".herdr-" + "f".repeat(16), ".herdr-" + "A".repeat(32)])
    writeFileSync(join(root, file), "needle\n");
  symlinkSync(".env", join(root, "linked.js"));
  symlinkSync(outside, join(root, "folder"));
  const options = { ignored: true, include: "*", query: "needle" };
  assert.ok(!search.args(options).includes("--no-config"));
  const result = spawnSync("rg", search.args({ ...options, worktree: true }), {
    cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, HOME: fixture, RIPGREP_CONFIG_PATH: config },
  });
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.type === "match").map(row => row.data.path.text), ["./file.js"]);
});

test("switching reviews invalidates queued writes, delayed searches and stale result links", async () => {
  const { panel, session, sessions, draw, cx, settle, ops, writes, data, clicks, focus } = await reviewSearch();
  sessions.set("a", session);
  await draw();
  const delayed = [], queue = { ...cx, spawn: fn => delayed.push(fn) };
  const first = panel.ctx.key;
  panel.undos.set(first, { count: 1, on: "build", files: [{ path: "file.js", abs: session.worktree + "/file.js" }] });
  panel.replace(null, null, queue);
  const click = clicks["ps-m-hit"];
  sessions.set("b", session);
  focus.space = "b";
  click({}, cx);
  assert.equal(data["project-search.result"], undefined);
  await delayed.pop()(cx);
  focus.space = "a";
  panel.unreplace(queue);
  const next = { ...session, id: "review-43", number: 43, worktree: "/reviews/43" };
  sessions.set("a", next);
  await delayed.pop()(cx);
  assert.deepEqual(writes, []);
  await draw();
  assert.notEqual(panel.ctx.key, first);
  assert.equal(clicks["ps-undo"], undefined);
  const before = panel.result;
  let finish;
  ops.find = () => new Promise(resolve => { finish = resolve; });
  panel.go(cx);
  next.worktree = null;
  finish({ files: [], count: 0 });
  await settle();
  assert.equal(panel.result, before);
  assert.equal(panel.canReplace(), false);
  await draw();
  assert.equal(panel.ctx, null);
  assert.equal(panel.result, null);
});

test("a known review folder stays read-only outside PR mode only on its own machine", async () => {
  const { panel, worktree, draw, clicks } = await reviewSearch();
  panel.fixed = { cwd: worktree + "/src", on: "build" };
  await draw();
  assert.equal(clicks["ps-replacing"], undefined);
  assert.equal(panel.canReplace(), false);
  panel.fixed = { cwd: worktree + "/src", on: "other" };
  await draw();
  assert.equal(panel.canReplace(), true);
  assert.ok(clicks["ps-all"]);
});

test("a mode switch discards queued writes and late matches, even before the panel redraws", async () => {
  const { panel, sessions, session, cx, settle, writes, ops, overlays, data } = await reviewSearch();
  panel.go(cx);
  await settle();
  data["git-reviews.changed"] = 1;
  panel.askAll();
  const request = overlays.pop().confirm.request;
  // The hidden panel missed the entire review and sees the same project again.
  data["git-reviews.changed"] = 3;
  panel.act(request, cx);
  await settle();
  assert.deepEqual(writes, []);
  const delayed = [];
  const queue = { ...cx, spawn: fn => delayed.push(fn) };
  panel.undos.set(panel.ctx.key, { count: 1, on: "remote", files: [{ abs: "/remote/project/file.js" }] });
  for (const act of [() => panel.replace(null, null, queue), () => panel.unreplace(queue)]) {
    act();
    sessions.set("a", session);
    await delayed.pop()(cx);
    sessions.clear();
    assert.equal(panel.busy, null);
    assert.equal(panel.undos.size, 1);
    assert.deepEqual(writes, []);
  }
  let finish;
  ops.find = () => new Promise(resolve => { finish = resolve; });
  const before = panel.result;
  panel.go(cx);
  sessions.set("a", session);
  finish({ files: [], count: 0 });
  await settle();
  assert.equal(panel.result, before);
  assert.equal(panel.canReplace(), false);
});
