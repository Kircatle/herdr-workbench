import { test } from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);

function editor(source, start = 0, end = start) {
  const { cx } = events();
  const timers = new Set(), handlers = {};
  cx.timer = { after(_ms, fn) {
    timers.add(fn);
    return { cancel: () => timers.delete(fn) };
  } };
  function tick() {
    for (const fn of [...timers]) { timers.delete(fn); fn(cx); }
  }
  let focus = "editor", selection = { start, end }, released = false;
  const InputState = { new({ value = "" } = {}) {
    return {
      value: () => value, set_value: text => value = text, set_selected_range() {},
      on: (name, fn) => handlers[name] = fn,
      focus() {
        assert.ok(!released);
        focus = "find";
        handlers.focus?.({}, cx);
      },
      blur() { handlers.blur?.({}, cx); },
      release() { released = true; },
    };
  } };
  const { FileFind } = functionsFrom(new URL("find.js", folder), { InputState }, ["FileFind"]);
  const { SourcePreview } = functionsFrom(new URL("preview.js", folder), {
    canResolve: () => false, settings: () => ({ font_size: 14 }),
    div: () => ({
      text_color(color) { this.color = color; return this; },
      bg(color) { this.background = color; return this; },
      child(text) { return { text, background: this.background, color: this.color }; },
    }),
    ScrollHandle: { new: () => ({
      viewport_size: () => ({ height: 400 }), offset: () => ({ y: 0 }), scroll_to_item() {},
    }) },
  }, ["SourcePreview"]);
  const state = {
    selected_range: () => selection, set_selected_range: range => selection = { ...range },
    focus() { focus = "editor"; },
  };
  const owner = { file: "example.txt", source, edit: { state }, selected: () => true, plain: false };
  owner.rich = new SourcePreview(owner, source);
  const find = owner.find = new FileFind(owner);
  find.open(cx);
  return {
    find, cx, tick, owner, selection: () => selection, focus: () => focus, released: () => released,
    type(text) { find.input.set_value(text); handlers.change({}, cx); },
    submit(shift = false) { handlers.submit({ shift }, cx); },
  };
}

test("Find starts at selected text and Enter and Shift+Enter wrap across lines", () => {
  const e = editor("red green\nred", 10, 13);
  e.owner.rich.focusAfterLayout(e.cx);
  e.tick();
  assert.equal(e.find.visible, true);
  assert.equal(e.find.input.value(), "red");
  assert.deepEqual(e.selection(), { start: 10, end: 13 });
  e.submit();
  assert.deepEqual(e.selection(), { start: 0, end: 3 });
  e.submit(true);
  assert.deepEqual(e.selection(), { start: 10, end: 13 });
  assert.equal(e.focus(), "find");
});

test("selection and passive highlights preserve syntax colors across token boundaries", () => {
  const e = editor("abcdabcd");
  e.type("abcd");
  const rich = e.owner.rich;
  const colors = { foreground: "normal", selection: "active", match: "passive", keyword: "blue" };
  rich.runCache[0] = rich.lineRuns(e.owner.source, [[2, 6, "keyword"]], colors);
  const paint = () => Array.from(rich.parts(0, colors), part => [part.text, part.color, part.background]);
  assert.deepEqual(paint(), [
    ["ab", undefined, "active"], ["cd", "blue", "active"],
    ["ab", "blue", "passive"], ["cd", undefined, "passive"],
  ]);
  e.submit();
  assert.deepEqual(paint().map(part => part[2]), ["passive", "passive", "active", "active"]);
  rich.selectAll(e.cx);
  assert.deepEqual(paint(), [
    ["ab", undefined, "active"], ["cdab", "blue", "active"], ["cd", undefined, "active"],
  ]);
});

test("literal Unicode queries use UTF-16 offsets for both selection and per-line highlights", () => {
  const e = editor("a😀. b😀x c😀.\nplain\n😀.😀.");
  e.type("😀.");
  assert.deepEqual([...e.find.matches], [1, 11, 21, 24]);
  assert.deepEqual(e.selection(), { start: 1, end: 4 });
  assert.deepEqual([...e.find.inLine(0, 14)], [1, 4, 11, 14]);
  assert.deepEqual([...e.find.inLine(15, 5)], []);
  // Adjacent highlights share one painted span but stay separate for navigation.
  assert.deepEqual([...e.find.inLine(21, 6)], [0, 6]);
  e.find.step(-1, e.cx);
  assert.deepEqual(e.selection(), { start: 24, end: 27 });
  assert.equal(e.owner.rich.jump.row, 2);
  e.submit(true);
  assert.deepEqual(e.selection(), { start: 21, end: 24 });
});

test("case and whole-word filters recognize Cyrillic letters and identifier boundaries", () => {
  const e = editor("кот КОТ котик скот кот_1 кот2 (кот)");
  e.type("кот");
  assert.deepEqual([...e.find.matches], [0, 4, 8, 15, 19, 25, 31]);
  e.find.wholeWord = true;
  e.find.refresh(e.cx);
  assert.deepEqual([...e.find.matches], [0, 4, 31]);
  e.find.caseSensitive = true;
  e.find.refresh(e.cx);
  assert.deepEqual([...e.find.matches], [0, 31]);
});

test("punctuation is literal and an empty or missing query restores the original caret", () => {
  const e = editor("foo [a+.*] bar", 1);
  e.type("[a+.*]");
  assert.deepEqual(e.selection(), { start: 4, end: 10 });
  e.type("[a+.*]?");
  assert.deepEqual(e.selection(), { start: 1, end: 1 });
  e.type("[a+.*]");
  e.type("");
  assert.deepEqual(e.selection(), { start: 1, end: 1 });
});

test("edits refresh the matches without selecting text or moving the caret", () => {
  const e = editor("one two");
  e.type("one");
  e.owner.source = "!one two one";
  e.owner.edit.state.set_selected_range({ start: 1, end: 1 });
  e.owner.rich.update(e.owner.source, e.cx);
  e.find.refresh(e.cx, false);
  assert.deepEqual([...e.find.matches], [1, 9]);
  assert.deepEqual(e.selection(), { start: 1, end: 1 });
  for (const query of ["absent", ""]) {
    e.type(query);
    e.submit();
    assert.deepEqual([...e.find.matches], []);
    assert.deepEqual(e.selection(), { start: 1, end: 1 });
  }
});

test("Find reveals matches in the preview without changing the Text view preference", () => {
  const e = editor("first and first");
  e.owner.plain = true;
  e.type("first");
  e.submit();
  assert.deepEqual(e.selection(), { start: 10, end: 15 });
  assert.equal(e.owner.rich.jump.row, 0);
  assert.equal(e.focus(), "find");
  e.find.close(e.cx);
  assert.equal(e.owner.plain, true);
});

test("dense searches continue from the original caret and stale batches cannot override a new query", () => {
  const e = editor("a".repeat(6000) + "b", 5500);
  e.type("a");
  assert.ok(e.find.pending);
  assert.deepEqual(e.selection(), { start: 5500, end: 5500 });
  e.tick();
  assert.deepEqual(e.selection(), { start: 5500, end: 5501 });
  assert.deepEqual([...e.find.inLine(0, 6001)], [0, 6000]);
  e.type("A");
  e.type("b");
  e.tick();
  assert.deepEqual([...e.find.matches], [6000]);
  assert.deepEqual(e.selection(), { start: 6000, end: 6001 });
});

test("closing and releasing Find cancels pending work and restores editor focus", () => {
  const e = editor("a".repeat(6000), 5500);
  e.type("a");
  assert.ok(e.find.pending);
  e.find.close(e.cx);
  e.tick();
  assert.equal(e.find.visible, false);
  assert.equal(e.find.matches.length, 0);
  assert.deepEqual(e.selection(), { start: 5500, end: 5500 });
  assert.equal(e.focus(), "editor");
  e.find.release();
  e.tick();
  assert.ok(e.released());
});
