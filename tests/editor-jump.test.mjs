import { test } from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);

test("only the matching tab takes the destination on its first paint", () => {
  const target = { line: 106, character: 3, length: 10 };
  const doc = { root: "/project", file: "sample.md", on: null };
  const space = { id: "space", tabs: [] };
  const { Files } = functionsFrom(new URL("main.js", folder), {
    View: class {}, focused: () => ({ space: space.id, pane: "selected" }),
    panes: () => [], spaces: () => [space], shared: () => ({}), readDraft: () => null,
    absolute: (base, file) => base + "/" + file, pathKey: path => path,
    run: command => assert.equal(command, "tab.new"),
    FileEdit: class {
      constructor(path, on, raw) { this.path = path; this.state = { value: () => raw, focus() {} }; }
    },
    SourcePreview: class {
      constructor(owner, source, pos) { this.pos = pos; }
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
function preview(count, top = 0, height = 42) {
  const timers = new Set(), painted = [];
  let offset = top, selected = { start: 0, end: 0 }, notified = 0;
  const scroll = {
    offset: () => ({ y: offset * 23 }),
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
  }, ["SourcePreview"]);
  const state = { selected_range: () => selected, set_selected_range: s => { selected = s; } };
  const owner = { file: "sample.md", previewHeight: height * 23, edit: { state } };
  const source = Array.from({ length: count }, (_, i) => "row " + (i + 1)).join("\n");
  const r = new SourcePreview(owner, source);
  r.rowHeight = 23;
  r.first = Math.floor(top / 12) * 12;
  r.row = i => painted.push(i);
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
