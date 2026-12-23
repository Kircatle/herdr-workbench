import { test } from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);

function editor(source, start = 0, end = start, ui = {}) {
  const { cx } = events();
  const timers = new Set(), edits = [];
  cx.timer = { after(_ms, fn) {
    timers.add(fn);
    return { cancel: () => timers.delete(fn) };
  } };
  function tick() {
    for (const fn of [...timers]) { timers.delete(fn); fn(cx); }
  }
  let focused, selection = { start, end };
  const InputState = { new({ value = "" } = {}) {
    const handlers = {};
    return {
      value: () => value, set_value: text => value = text, set_selected_range() {},
      on: (name, fn) => handlers[name] = fn,
      type(text) { this.focus(); value = text; handlers.change?.({}, cx); },
      submit(event = {}) { handlers.submit(event, cx); },
      focus() {
        assert.ok(!this.released);
        if (focused === this) return;
        focused?.blur();
        focused = this;
        handlers.focus?.({}, cx);
      },
      blur() { focused = null; handlers.blur?.({}, cx); },
      release() { this.released = true; },
    };
  } };
  const { FileFind } = functionsFrom(new URL("find.js", folder), { InputState, ...ui }, ["FileFind"]);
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
    value: () => owner.source,
    selected_range: () => selection, set_selected_range: range => selection = { ...range },
    focus() { focused?.blur(); focused = state; },
    blur() { focused = null; },
    replace(text) {
      const { start, end } = selection;
      edits.push({ start, end, text });
      owner.source = owner.source.slice(0, start) + text + owner.source.slice(end);
      selection = { start: start + text.length, end: start + text.length };
      // Mirror the native change event that reaches bufferChanged.
      owner.rich.update(owner.source, cx);
      find.refresh(cx, false);
    },
  };
  const owner = { file: "example.txt", source, edit: { state }, selected: () => true, plain: false };
  owner.rich = new SourcePreview(owner, source);
  const find = owner.find = new FileFind(owner);
  find.open(cx);
  return {
    find, cx, tick, owner, edits, selection: () => selection, focus: () => focused,
    type(text) { find.input.type(text); },
    submit(shift = false) { find.input.submit({ shift }); },
  };
}

function replacing(source, query, to) {
  const e = editor(source);
  e.find.open(e.cx, true);
  e.type(query);
  e.find.to.type(to);
  return e;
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
  assert.equal(e.focus(), e.find.input);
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
  e.find.open(e.cx, true);
  e.find.to.type("пёс");
  e.find.replace(e.cx, true);
  assert.equal(e.owner.source, "пёс КОТ котик скот кот_1 кот2 (пёс)");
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
  assert.equal(e.focus(), e.find.input);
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
  e.find.open(e.cx, true);
  e.type("a");
  assert.ok(e.find.pending);
  e.find.close(e.cx);
  e.tick();
  assert.equal(e.find.visible, false);
  assert.equal(e.find.matches.length, 0);
  assert.deepEqual(e.selection(), { start: 5500, end: 5500 });
  assert.equal(e.focus(), e.owner.edit.state);
  const { input, to } = e.find;
  e.find.release();
  e.tick();
  assert.ok(input.released);
  assert.ok(to.released);
});

test("Enter in Replace edits the selected hit, skips the inserted text and keeps focus", () => {
  const e = replacing("cat cat cat", "cat", "cat😀");
  e.find.step(1, e.cx);
  e.find.to.submit();
  e.owner.rich.focusAfterLayout(e.cx);
  e.tick();
  assert.deepEqual(e.edits, [{ start: 4, end: 7, text: "cat😀" }]);
  assert.equal(e.owner.source, "cat cat😀 cat");
  assert.deepEqual(e.selection(), { start: 10, end: 13 });
  assert.equal(e.focus(), e.find.to);
});

test("Replace leaves unrelated text alone, selects the next hit and wraps after deletion", () => {
  const e = replacing("abc xx abc", "abc", "");
  e.owner.edit.state.set_selected_range({ start: 4, end: 6 });
  e.find.replace(e.cx);
  assert.equal(e.edits.length, 0);
  assert.deepEqual(e.selection(), { start: 7, end: 10 });
  e.find.replace(e.cx);
  assert.equal(e.owner.source, "abc xx ");
  assert.deepEqual(e.selection(), { start: 0, end: 3 });
});

test("Replace All makes one edit for adjacent hits, literal dollars and deletion", () => {
  const e = replacing("x😀😀\n😀y", "😀", "$1$$");
  e.find.to.submit({ secondary: true });
  assert.equal(e.edits.length, 1);
  assert.equal(e.owner.source, "x$1$$$1$$\n$1$$y");
  assert.equal(e.find.matches.length, 0);
  e.type("$1$$");
  e.find.to.type("");
  e.find.replace(e.cx, true);
  assert.equal(e.edits.length, 2);
  assert.equal(e.owner.source, "x\ny");
});

test("Replace All refuses partial search results and stale editor text", () => {
  const e = replacing("a".repeat(6000), "a", "b");
  assert.ok(e.find.pending);
  e.find.replace(e.cx, true);
  assert.equal(e.edits.length, 0);
  e.tick();
  assert.equal(e.find.matches.length, 6000);
  e.owner.edit.state.value = () => "changed since the scan";
  e.find.replace(e.cx);
  e.find.replace(e.cx, true);
  assert.equal(e.edits.length, 0);
});

test("regex selections, highlights and replacements use each match's actual length and captures", () => {
  const e = replacing("😀a7 a123", "a(\\d+)", "$$$1");
  e.find.regex = true;
  e.find.refresh(e.cx);
  assert.deepEqual([...e.find.inLine(0, 9)], [2, 4, 5, 9]);
  assert.deepEqual(e.selection(), { start: 2, end: 4 });
  e.find.replace(e.cx);
  assert.equal(e.owner.source, "😀$7 a123");
  assert.deepEqual(e.selection(), { start: 5, end: 9 });
  e.find.replace(e.cx, true);
  assert.equal(e.owner.source, "😀$7 $123");
});

test("invalid patterns cannot edit the file and zero-width matches advance by Unicode code point", () => {
  const e = replacing("😀a", "a", "|");
  e.find.regex = true;
  e.type("(");
  assert.ok(e.find.error);
  e.find.replace(e.cx, true);
  assert.equal(e.edits.length, 0);
  e.type("(?=.)|$");
  assert.ok(!e.find.error);
  assert.deepEqual([...e.find.matches], [0, 2, 3]);
  e.find.replace(e.cx, true);
  assert.equal(e.owner.source, "|😀|a|");
  assert.equal(e.edits.length, 1);
});

test("Tab switches fields only in expanded Replace, even before focus notifications arrive", () => {
  const bindings = [], switches = [];
  function element() {
    let context;
    const node = new Proxy({}, { get: (_, key) => (arg, fn) => {
      if (key === "when" && arg) fn(node);
      if (key === "key_context") context = arg;
      if (key === "on_action") switches.push({ context, action: arg, fn });
      return node;
    } });
    return node;
  }
  const e = editor("word", 0, 4, {
    window: () => ({ platform: "macos" }), Input: { new: element },
    h_flex: element, v_flex: element, div: element, svg: element,
  });
  e.cx.bind_keys = keys => bindings.push(...keys);
  e.cx.stop_propagation = () => {};
  e.find.constructor.bindKeys(e.cx);
  e.find.render({});
  assert.equal(switches.length, 0);
  e.find.open(e.cx, true);
  assert.equal(e.focus(), e.find.to);
  e.find.render({});
  assert.deepEqual(bindings.map(b => b.keystroke), ["tab", "shift-tab"]);
  assert.equal(switches.length, 2);
  for (const sw of switches)
    assert.ok(bindings.every(b => b.action === sw.action && b.context === sw.context + " > Input"));
  switches[1].fn({}, e.cx);
  assert.equal(e.focus(), e.find.input);
  e.find.focused = null;
  switches[0].fn({}, e.cx);
  assert.equal(e.focus(), e.find.to);
});

test("regex spans cross lines and an unchanged replacement advances without an edit", () => {
  const e = replacing("x A\n7 b\n42!", "([ab])\\n(\\d+)", "$&");
  e.find.regex = true;
  e.find.refresh(e.cx);
  assert.deepEqual([...e.find.inLine(4, 3)], [0, 1, 2, 3]);
  e.find.replace(e.cx);
  assert.equal(e.edits.length, 0);
  assert.deepEqual(e.selection(), { start: 6, end: 10 });
  e.find.close(e.cx);
  e.find.open(e.cx, true);
  assert.equal(e.find.query, "([ab])\\n(\\d+)");
  e.find.to.type("$2-$1");
  e.find.replace(e.cx, true);
  assert.equal(e.owner.source, "x 7-A 42-b!");
  assert.equal(e.edits.length, 1);
});
