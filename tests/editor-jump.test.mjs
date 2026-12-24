import { test } from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);

test("only the matching tab takes the destination on its first paint", () => {
  const target = { line: 106, character: 3, length: 10 };
  const doc = { root: "/project", file: "sample.md", on: null };
  const space = { id: "space", tabs: [] };
  const { Files } = functionsFrom(new URL("main.js", folder), {
    View: class {}, focused: () => ({ space: space.id, pane: "selected" }),
    panes: () => [], spaces: () => [space], shared: () => ({}), readDraft: () => null, settings: () => ({ dark: true }),
    absolute: (base, file) => base + "/" + file, pathKey: path => path,
    run: command => assert.equal(command, "tab.new"),
    FileEdit: class {
      constructor(path, on, raw) { this.path = path; this.state = { value: () => raw, focus() {} }; }
    },
    SourcePreview: class {
      constructor(owner, source, pos) { this.pos = pos; }
      watchCaret() {}
    },
    CompletionMenu: class {}, DocumentGit: class { refresh() {} },
  }, ["Files"]);
  const cx = { notify() {}, timer: { after() {} } };
  new Files().navigate(space, doc, target, cx);
  function open(paneId, overrides = {}) {
    const document = { ...doc, ...overrides };
    const view = Object.assign(new Files(), document, { document, paneId, refreshLanguageServer() {} });
    view.show(document.file, cx, null, false, { raw: "text" });
    return view.rich.pos;
  }
  assert.equal(open("background"), null);
  assert.equal(open("selected", { on: "remote" }), null);
  assert.equal(open("selected", { file: "other.md" }), null);
  assert.equal(open("selected"), target);
  assert.equal(open("selected"), null);
});

// ScrollHandle exposes the old offset until the layout containing the new
// reveal target has run. Model this separately from the mouse-up timer.
function preview(count, top = 0, height = 42, host = {}) {
  const timers = new Set(), painted = [];
  let offset = top, selected = { start: 0, end: 0 }, notified = 0;
  const scroll = {
    offset: () => ({ x: 0, y: offset * 23 }),
    viewport_size: () => ({ height: height * 23 }),
    scroll_to_item(index) { assert.equal(index, 1); },
    release() {},
  };
  const cx = {
    timer: { after(ms, fn) {
      const job = { fn, cancel: () => timers.delete(job) };
      timers.add(job);
      return job;
    } },
    notify() { notified++; },
  };
  const { SourcePreview } = functionsFrom(new URL("preview.js", folder), {
    ScrollHandle: { new: () => scroll }, canResolve: () => false,
    settings: () => ({ font_size: 14 }),
    div: () => ({ h() { return this; }, flex_none() { return this; } }),
    ...host,
  }, ["SourcePreview"]);
  const state = { selected_range: () => selected, set_selected_range: s => { selected = s; } };
  const owner = { file: "sample.md", previewHeight: height * 23, edit: { state } };
  const source = Array.from({ length: count }, (_, i) => "row " + (i + 1)).join("\n");
  const r = new SourcePreview(owner, source);
  r.rowHeight = 23;
  r.first = Math.floor(top / 12) * 12;
  r.row = i => painted.push(i);
  r.colorLayers = () => [];
  r.gutterColumn = () => [];
  return {
    r, cx, selection: () => source.slice(selected.start, selected.end),
    paint() { painted.length = 0; r.visibleContent({}, 40); return new Set(painted); },
    tick() { for (const job of [...timers]) { timers.delete(job); job.fn(cx); } },
    layout(delayed = false) {
      if (delayed) r.finishJump(r.jump, cx);
      const edge = r.revealEdge;
      offset = Math.min(edge, Math.max(offset, edge - height + 1));
      if (delayed) this.tick();
      else r.finishJump(r.jump, cx);
      assert.ok(notified);
    },
  };
}

test("Cmd+A selects the whole buffer on press and keeps the current viewport", () => {
  const handlers = {}, bindings = [];
  function element() {
    let context;
    const node = new Proxy({}, { get: (_, key) => (arg, fn) => {
      if (key === "on_modifiers_changed" || key === "on_key_up") handlers[key] = arg;
      if (key === "key_context") context = arg;
      if (key === "on_action") handlers[arg] = { context, fn };
      if (key === "when" && arg) fn(node);
      return node;
    } });
    return node;
  }
  const host = {
    checking: () => true, focused: () => ({}), theme: () => ({}), settings: () => ({ font_size: 14 }),
    window: () => ({ platform: "macos" }), div: element, h_flex: element, v_flex: element,
    svg: element, Editor: { new: element }, Scrollbar: { new: element }, sourceColors: () => ({}),
  };
  const { r, cx, paint, selection } = preview(10000, 5000, 42, host);
  cx.bind_keys = keys => bindings.push(...keys);
  r.constructor.bindKeys(cx);
  const files = view(new URL("main.js", folder), host);
  Object.assign(files, r.owner, { document: {}, paneId: "file", rich: r });
  files.edit.controls = element;
  files.edit.configureSave = () => {};
  files.edit.comment = { open: "#" };
  let comments = 0;
  files.edit.toggleComment = () => comments++;
  files.render(cx);
  for (const shortcut of ["cmd-/", "ctrl-/"]) {
    const binding = bindings.find(b => b.keystroke === shortcut);
    const action = handlers[binding.action];
    assert.equal(binding.context, action.context + " > Input");
    action.fn({}, cx);
  }
  assert.equal(comments, 2);

  let paints = 0;
  cx.notify = () => paints++;
  handlers.on_modifiers_changed({ modifiers: { platform: true } }, cx);
  const binding = bindings.find(b => b.keystroke === "cmd-a");
  const action = handlers[binding.action];
  assert.equal(binding.context, action.context + " > Input");
  action.fn({}, cx);
  assert.equal(selection(), r.source);
  assert.deepEqual({ ...r.range() }, { start: 0, end: r.source.length });
  assert.ok(paint().has(5000));
  assert.equal(paints, 1);
  handlers.on_modifiers_changed({ modifiers: { platform: false } }, cx);
  handlers.on_key_up({ key: "a" }, cx);
  assert.equal(paints, 1);

  // Some native shortcuts only deliver a modifier release.
  files.edit.state.set_selected_range({ start: 2, end: 2 });
  handlers.on_modifiers_changed({ modifiers: { platform: false } }, cx);
  assert.equal(r.end, 2);
  assert.equal(paints, 2);
});

function element() {
  const el = new Proxy({}, { get: () => () => el });
  return el;
}

test("fractional zoom keeps stacked rows, clicks and the caret on the same line after scrolling", () => {
  const font = { font_size: 14, zoom: 1 };
  const { r } = preview(3000, 1200, 42, {
    settings: () => font, div: element, h_flex: element, v_flex: element,
    Scrollbar: { new: element }, sourceColors: () => ({}),
  });
  r.render({}, element());
  r.viewSize = { width: 900, height: 900 };
  const row = 1234, offset = r.lineStart(row) + 3;
  r.owner.edit.state.set_selected_range({ start: offset, end: offset });
  r.render({}, element());
  let reveals = 0;
  r.scroll.scroll_to_item = () => reveals++;
  for (const zoom of [Math.fround(0.8), 0.7, 0.9, 1, 1.25]) {
    font.zoom = zoom;
    r.render({}, element());
    // GPUI rounds a spacer once, then each visible row independently.
    const first = r.visibleRows().start;
    const height = Math.round(r.rowHeight * zoom);
    const top = Math.round(first * r.rowHeight * zoom) + (row - first) * height;
    assert.equal(Math.round(r.position(row).top * zoom), top);
    const x = (r.gutter + 3 * r.cell) * zoom;
    for (const y of [top + 1, top + height - 1])
      assert.deepEqual({ ...r.point({ local_position: { x, y } }) }, { row, offset: 3 });
    assert.equal(r.revealEdge, row);
    r.scroll.offset = () => ({ x: 0, y: (row - 12) * r.rowHeight });
  }
  assert.equal(reveals, 5);
  r.scroll.offset = () => ({ x: 0, y: 0 });
  font.zoom = 1;
  r.render({}, element());
  assert.equal(reveals, 5, "respect manual scrolling away from the caret");
});

test("held arrows move only the caret inside the viewport and keep native selection and scrolling", () => {
  const { r, cx, tick } = preview(3500, 0, 20, {
    View: class {}, div: element, h_flex: element, v_flex: element,
    Scrollbar: { new: element }, window: () => ({ active: true }), sourceColors: () => ({}),
  });
  const handlers = {}, state = r.owner.edit.state;
  state.on = (name, fn) => handlers[name] = fn;
  r.owner.selected = () => true;
  r.viewSize = { width: 600, height: 460 };
  let full = 0, moves = 0, scrolls = 0, released = 0;
  r.scroll.scroll_to_item = () => scrolls++;
  cx.new = Child => Object.assign(new Child(), { release() { released++; } });
  cx.notify = target => {
    if (target) {
      assert.equal(target, r.caretView);
      moves++;
      target.render();
    } else {
      full++;
      r.render({}, element());
    }
  };
  r.render({}, element());
  r.watchCaret();
  handlers.focus({}, cx);
  const move = (start, end = start) => {
    state.set_selected_range({ start, end });
    tick(); // no key-up during auto-repeat
  };
  for (let i = 0; i < 100; i++) move(1 + (i % 2));
  move(r.lineStart(10) + 3);
  assert.equal(r.caretPosition.top, 230);
  assert.equal(r.caretPosition.prefix, "row");
  tick();
  assert.deepEqual({ full, moves, scrolls }, { full: 1, moves: 100, scrolls: 0 });
  move(2, 3);
  assert.deepEqual({ ...r.range() }, { start: 2, end: 3 });
  assert.equal(r.caretMounted, false);
  move(4);
  assert.equal(full, 3);
  move(r.lineStart(21));
  assert.equal(r.revealEdge, 21);
  assert.equal(scrolls, 1);
  r.viewSize.width = r.gutter + 10;
  move(5);
  assert.equal(scrolls, 2);
  handlers.blur();
  move(2);
  assert.equal(r.end, 5);
  handlers.focus({}, cx);
  r.release();
  move(3);
  assert.equal(r.end, 5);
  assert.equal(released, 1);
});

test("a mouse-up queued before a jump cannot blank the editor at line 107", () => {
  const p = preview(122);
  p.r.syncScroll(p.cx);
  p.r.reveal({ line: 106, character: 4, length: 3 });
  p.tick();
  const rows = p.paint();
  assert.ok(rows.has(0) && rows.has(41) && rows.has(106));
  assert.equal(p.selection(), "107");
  p.layout();
  assert.ok(p.paint().has(106));
  assert.equal(p.r.jump, null);
});

test("a long jump in either direction only paints bounded portions of the file", () => {
  const p = preview(10000);
  for (const line of [9850, 20]) {
    p.r.reveal({ line, character: 0 });
    const rows = p.paint();
    assert.ok(rows.has(line));
    assert.ok(rows.has(line === 20 ? 9850 : 0));
    assert.ok(rows.size < 150);
    p.layout(true);
    assert.ok(p.paint().has(line));
    assert.equal(p.r.jump, null);
  }
});

test("late layout callbacks do not undo a new destination or touch a closed editor", () => {
  const p = preview(500);
  p.r.reveal({ line: 200, character: 0 });
  const old = p.r.jump;
  p.r.reveal({ line: 420, character: 0 });
  p.r.finishJump(old, p.cx);
  assert.ok(p.paint().has(420));
  p.r.release();
  p.r.scroll.offset = () => assert.fail("released handle");
  p.r.finishJump(p.r.jump, p.cx);
});

test("short reversals across a scroll boundary reuse the painted rows", () => {
  const { r, cx, tick } = preview(500, 0, 42);
  let paints = 0;
  cx.notify = () => paints++;
  const scrollTo = row => {
    r.scroll.offset = () => ({ x: 0, y: row * r.rowHeight });
    r.syncScroll(cx, true);
    tick();
    const { start, end } = r.visibleRows();
    assert.ok(start <= row && end >= row + 42);
  };
  for (const row of [12, 11, 13, 10, 12, 11]) scrollTo(row);
  assert.equal(paints, 1);
  scrollTo(0);
  assert.equal(paints, 2);
});

test("manual scrolling takes precedence over a pending jump", () => {
  const p = preview(500);
  p.r.reveal({ line: 420, character: 0 });
  const stale = p.r.jump;
  p.r.finishJump(stale, p.cx);
  p.r.scroll.offset = () => ({ y: 130 * 23 });
  p.r.syncScroll(p.cx, true);
  p.tick();
  assert.ok(p.paint().has(130));
  assert.equal(p.r.jump, null);
});
