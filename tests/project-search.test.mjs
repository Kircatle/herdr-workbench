import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { events, functionsFrom, view } from "./mod-view.mjs";

const mod = name => new URL(`../packages/editor/mods/${name}/main.js`, import.meta.url);
const search = functionsFrom(new URL("search.js", mod("project-search")), {}, ["pieces", "literal"]);
const layout = JSON.parse(readFileSync(new URL("../layouts/code-files.json", import.meta.url)));
const child = (parent, id) => parent.children.find(node => node.id === id);
const stack = child(child(child(layout, "work-body"), "panel"), "panel-body");
const commands = child(layout, "search-commands");

async function openSearch() {
  const { cx, settle } = events();
  // The panel uses timestamps to distinguish requests. Simulated clicks can
  // otherwise land in the same millisecond and look like the same request.
  let tick = Date.now();
  const clock = { now: () => ++tick };
  const clicks = {}, data = {}, timers = [], images = [], calls = [];
  const focus = { space: "a", pane: "b", cwd: "/local", tab: "t" };
  const state = { active: stack.active, query: "", focuses: 0 };
  cx.stop_propagation = () => {};
  cx.timer = { after: (_, fn) => timers.push(fn) };

  // Keep the handlers attached to actual rendered buttons, including .when() branches.
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, key) => (arg, cb) => {
      if (key === "id") id = arg;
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
  const panel = view(mod(block.mod), { ...host, props: () => block.props, checking: () => false });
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
  return { cx, settle, panel, state, clicks, timers, data, images, calls, findInFolder, shortcut, clock };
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
