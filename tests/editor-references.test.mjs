import { test } from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);
const load = (name, names, host = {}) => functionsFrom(new URL(name + ".js", folder), host, names);
const { pathKey } = load("git-tree", ["pathKey"]);
const { cursorPosition, absolute, definition } = load("navigation", ["cursorPosition", "absolute", "definition"]);
const { editorText } = load("edit", ["editorText"]);
const path = "/repo/src/core.py", other = "/repo/tests/core.py";
const source = 'def greet(): pass\n"😀"; greet';
const items = [
  { path, line: 0, character: 4, length: 5, sourceLine: "def greet(): pass" },
  { path, line: 1, character: 6, length: 5, sourceLine: '"😀"; greet' },
  { path: other, line: 0, character: 1, length: 5, sourceLine: "\tgreet(); greet()" },
  { path: other, line: 0, character: 10, length: 5, sourceLine: "\tgreet(); greet()" },
];

function editor({ platform = "macos", query = () => ({ items }), read = () => "\uFEFF\tgreet(); greet()\r\n" } = {}) {
  const { cx, settle } = events(), requests = [], reads = [], jumps = [], handles = [];
  const ScrollHandle = { new() {
    const handle = {
      offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ height: 600 }),
      release() { assert.ok(!this.released); this.released = true; },
      scroll_to_item(index) { assert.ok(!this.released); this.target = index; },
    };
    handles.push(handle);
    return handle;
  } };
  const { SourcePreview, widthOf } = load("preview", ["SourcePreview", "widthOf"], {
    ScrollHandle, canResolve: () => true, window: () => ({ platform }), settings: () => ({ zoom: 1 }),
  });
  const { ReferencePeek } = load("references", ["ReferencePeek"], {
    ScrollHandle, VirtualListScrollHandle: ScrollHandle, widthOf, pathKey,
  });
  const focused = { space: "s", pane: "p" };
  const space = { id: "s", active: true, tabs: [] };
  const { Files } = load("main", ["Files"], {
    View: class {}, ReferencePeek, pathKey, absolute, cursorPosition, definition, editorText,
    focused: () => focused, spaces: () => [space], shared: () => ({}), panes: () => [],
    readTextFile(file, options) { reads.push([file, options.on]); return read(); },
  });
  let focus = "editor";
  const range = { start: source.length, end: source.length };
  const document = { file: "src/core.py", root: "/repo", on: "remote" };
  const view = Object.assign(new Files(), document, {
    paneId: "p", source, document, languageReady: true,
    edit: { path, dirty: true, state: { selected_range: () => range, set_selected_range: next => Object.assign(range, next), focus() { focus = "editor"; } } },
    handle: { focus() { focus = "results"; } },
    navigate(space, doc, pos, _cx, pane) { jumps.push({ space, doc, pos, pane }); },
  });
  view.rich = Object.assign(new SourcePreview(view, source), {
    rowHeight: 23, viewSize: { width: 940, height: 600 }, pythonRoot: "/repo",
    service: { query(packet) { requests.push(packet); return query(packet); } },
  });
  const key = key => view.rich.references.key({ key, modifiers: {} }, cx);
  return { view, cx, key, settle, requests, reads, jumps, handles, focused, range, focus: () => focus };
}

test("references use the unsaved symbol at EOF and start on its exact UTF-16 location", async () => {
  const e = editor(), { view, cx } = e;
  view.jump(cx, "references");
  await e.settle();
  const peek = view.rich.references;
  assert.deepEqual({ ...e.requests[0] }, { mode: "references", line: 1, character: 6, sourceLine: '"😀"; greet', text: source });
  assert.equal(peek.selected, items[1]);
  assert.equal(peek.lines, view.rich.lines);
  assert.equal(peek.group.folder, "src");
  assert.equal(peek.end, 2);
  assert.equal(view.rich.rowTop(2), 46 + peek.height);
  assert.equal(e.focus(), "results");
  assert.equal(e.reads.length, 0);
  assert.deepEqual([...peek.highlight], [6, 11]);
  view.rich.closePeek(cx);
  assert.equal(view.rich.rowTop(2), 46);
  assert.equal(e.focus(), "editor");
  assert.equal(e.jumps.length, 0);
  assert.ok(e.handles.slice(1).every(h => h.released));
});

test("navigation previews remote references, folds files and records only an opened location in Back", async () => {
  const e = editor(), { view, cx } = e;
  view.jump(cx, "references");
  await e.settle();
  const peek = view.rich.references;
  e.key("down");
  await e.settle();
  assert.equal(peek.group.folder, "tests");
  assert.equal(peek.column, 4);
  assert.deepEqual([...peek.lines], ["\tgreet(); greet()", ""]);
  assert.deepEqual([...peek.group.ranges.get(0)], [1, 6, 10, 15]);
  e.key("left");
  assert.equal(peek.rows.length, 4);
  e.key("right");
  assert.equal(peek.rows.length, 6);
  e.key("down");
  assert.equal(peek.selected, items[3]);
  assert.deepEqual(e.reads, [[other, "remote"]]);
  assert.equal(e.jumps.length, 0);
  e.key("enter");
  assert.equal(view.rich.references, null);
  assert.deepEqual({ ...e.jumps[0].doc }, { file: "tests/core.py", root: "/repo", on: "remote", projectFile: "src/core.py" });
  assert.equal(e.jumps[0].pos, items[3]);
  view.back(cx);
  assert.equal(e.jumps[1].pane, "p");
  assert.deepEqual({ ...e.jumps[1].pos }, { line: 1, character: 11, length: 0 });
});

test("late preview reads cannot move another file or touch a released scroll handle", async () => {
  for (const close of [false, true]) {
    let finish;
    const e = editor({ read: () => new Promise(resolve => { finish = resolve; }) });
    e.view.jump(e.cx, "references");
    await e.settle();
    const peek = e.view.rich.references;
    e.key("down");
    e.key("down");
    assert.equal(e.reads.length, 1);
    if (close) e.view.cancelReferences();
    else { e.key("up"); e.key("up"); }
    finish("stale");
    await e.settle();
    assert.equal(peek.lines, close ? null : e.view.rich.lines);
    assert.equal(peek.error, null);
    if (close) assert.equal(e.focus(), "editor");
  }
});

test("opening during language discovery waits, and stale requests never take focus", async () => {
  for (const change of ["switch", "move", "cancel", "none"]) {
    const e = editor();
    e.view.languageReady = false;
    e.view.jump(e.cx, "references");
    assert.equal(e.requests.length, 0);
    e.view.languageReady = true;
    e.view.runLookup(e.cx);
    if (change === "switch") e.focused.pane = "other";
    if (change === "move") e.range.start = 0;
    if (change === "cancel") e.view.cancelReferences();
    await e.settle();
    assert.equal(e.focus(), change === "none" ? "results" : "editor");
    assert.equal(e.view.lookup, null);
    assert.equal(e.view.message, null);
  }
});

test("empty and failed lookups leave navigation and the original editor intact", async () => {
  const e = editor({ query(packet) {
    if (packet.mode === "definition") return items[0];
    if (e.requests.length === 1) return { items: [] };
    throw new Error("Service unavailable");
  } });
  e.view.jump(e.cx, "references");
  await e.settle();
  assert.equal(e.view.message, "No references found for greet");
  e.view.jump(e.cx, "references");
  await e.settle();
  assert.equal(e.view.message, "Service unavailable");
  assert.equal(e.focus(), "editor");
  assert.equal(e.jumps.length, 0);
  e.view.jump(e.cx);
  await e.settle();
  assert.equal(e.jumps[0].pos, items[0]);
});

test("ambiguous definitions open a picker and only the chosen destination enters navigation history", async () => {
  const e = editor({ query: () => ({ definitions: true, items: [items[0], items[2]] }) });
  e.view.jump(e.cx);
  await e.settle();
  assert.equal(e.view.rich.references.definitions, true);
  assert.equal(e.jumps.length, 0);
  e.key("down");
  await e.settle();
  e.key("enter");
  assert.equal(e.jumps[0].pos, items[2]);
  e.view.back(e.cx);
  assert.equal(e.jumps[1].pane, "p");
});

test("Cmd-click on a declaration previews its references, while Cmd-click on a use opens its definition", async () => {
  for (const platform of ["macos", "linux"]) {
    const e = editor({ platform, query: packet => packet.line === 0 ? { items } : items[0] });
    const { rich } = e.view;
    rich.cell = 8;
    rich.gutter = 30;
    rich.tokens = [[[4, 9, "function", 1]], [[6, 11, "function", 1]]];
    const cx = { ...e.cx, stop_propagation() {} };
    const point = (row, modifiers) => ({
      local_position: { x: rich.gutter + 7 * rich.cell, y: row * rich.rowHeight + 4 }, modifiers,
    });
    const click = (row, modifiers) => {
      rich.pointerDown(point(row, modifiers), cx);
      rich.drag = false; // The window release listener can run first.
      rich.pointerUp(point(row, modifiers), cx);
    };
    const command = { platform: platform === "macos", control: platform !== "macos" };
    // The terminal consumed the press before opening this tab.
    rich.pointerUp(point(0, command), cx);
    assert.equal(e.range.start, source.length);
    click(0, {});
    click(0, { platform: command.control, control: command.platform });
    assert.equal(e.requests.length, 0);
    click(0, command);
    await e.settle();
    assert.equal(e.requests[0].mode, "navigate");
    assert.equal(e.requests[0].character, 4);
    assert.equal(rich.references.selected, items[0]);
    assert.equal(e.jumps.length, 0);
    rich.closePeek(e.cx);
    e.view.back(e.cx);
    assert.equal(e.jumps.length, 0);
    click(1, command);
    await e.settle();
    assert.equal(e.requests[1].mode, "navigate");
    assert.equal(e.requests[1].character, 6);
    assert.equal(e.jumps[0].pos, items[0]);
    assert.equal(rich.references, null);
  }
});
