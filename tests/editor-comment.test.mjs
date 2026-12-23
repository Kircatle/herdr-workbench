import { test } from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const mod = name => new URL("../packages/editor/mods/files-code/" + name, import.meta.url);
const { commentStyle } = functionsFrom(mod("syntax.js"), {}, ["commentStyle"]);
const { toggleComment } = functionsFrom(mod("comment.js"), {}, ["toggleComment"]);
const { FileEdit } = functionsFrom(mod("edit.js"), {
  commentStyle, toggleComment, settings: () => ({}),
  EditorState: { new: ({ value }) => {
    let range, changed;
    return {
      on(name, fn) { if (name === "change") changed = fn; },
      value: () => value, selected_range: () => range, set_selected_range(r) { range = { ...r }; },
      replace(text) {
        const { start, end } = range;
        value = value.slice(0, start) + text + value.slice(end);
        range = { start: start + text.length, end: start + text.length };
        changed({}, { notify() {} });
      },
    };
  } },
}, ["FileEdit"]);

function editor(path, value, start, end = start) {
  const edits = [];
  const edit = new FileEdit(path, null, value, "test", null, text => edits.push(text));
  edit.state.set_selected_range({ start, end });
  const key = (key, options) => {
    let stopped = false;
    edit.commentKey({ key, modifiers: {}, ...options }, { stop_propagation() { stopped = true; } });
    return stopped;
  };
  return { edit, edits, state: edit.state, key };
}

test("a marker toggles indented lines in one edit, skipping blanks and the final column-zero line", () => {
  const source = "if ok:\n    foo()\n\n        bar()\n    baz()";
  const start = source.indexOf("foo") + 1, end = source.indexOf("    baz");
  const { key, edits, state, edit } = editor("demo.py", source, start, end);
  assert.ok(key("#", { key_char: "№", modifiers: { shift: true } }));
  assert.deepEqual(edits, ["if ok:\n    # foo()\n\n    #     bar()\n    baz()"]);
  assert.deepEqual(state.selected_range(), { start: start + 2, end: end + 4 });
  assert.ok(edit.dirty);
  assert.ok(key("#", { is_held: true }));
  assert.equal(edits.length, 1);
  assert.ok(key("3", { key_char: "#" }));
  assert.equal(state.value(), source);
  assert.deepEqual(state.selected_range(), { start, end });
  assert.equal(edit.dirty, false);
});

test("mixed lines keep existing comments, Unicode and tabs when toggled twice", () => {
  const source = "\t// привет\n\tfoo('😀')\n\t  bar()";
  const { key, state, edits } = editor("example.tsx", source, 0, source.length);
  assert.ok(key("/"));
  assert.deepEqual(edits, ["\t// // привет\n\t// foo('😀')\n\t//   bar()"]);
  assert.deepEqual(state.selected_range(), { start: 0, end: edits[0].length });
  assert.ok(key("/"));
  assert.equal(state.value(), source);
  assert.deepEqual(state.selected_range(), { start: 0, end: source.length });
});

test("the shortcut works on a single line at a caret, while bare typing needs a selection", () => {
  const { edit, state, key } = editor("query.sql", "one\n  two\n", 7);
  assert.equal(key("-"), false);
  edit.toggleComment();
  assert.equal(state.value(), "one\n  -- two\n");
  assert.deepEqual(state.selected_range(), { start: 10, end: 10 });
  edit.toggleComment();
  assert.equal(state.value(), "one\n  two\n");
  assert.deepEqual(state.selected_range(), { start: 7, end: 7 });
  state.set_selected_range({ start: 10, end: 10 });
  edit.toggleComment();
  assert.equal(state.value(), "one\n  two\n-- ");
  assert.deepEqual(state.selected_range(), { start: 13, end: 13 });
});

test("syntax controls the marker, and unrelated keys or shortcuts keep their native behavior", () => {
  for (const [file, marker] of [
    ["Makefile", "#"], ["Dockerfile.ci", "#"], [".env.local", "#"], ["test.yml", "#"],
    ["test.toml", "#"], ["file.sh", "#"], ["a.ini", ";"], ["app.lua", "--"],
    ["test.cpp", "//"], ["test.rs", "//"], ["test.jsonc", "//"], ["test.mjs", "//"],
  ]) {
    const { key, edits, state } = editor(file, marker + "foo", 0, marker.length + 3);
    assert.equal(key("x"), false);
    assert.equal(key(marker[0], { modifiers: { control: true } }), false);
    assert.equal(edits.length, 0);
    assert.ok(key(marker[0]), file);
    assert.equal(state.value(), "foo");
  }
  for (const file of ["test.json", "readme.txt", "unknown"]) assert.equal(commentStyle(file), null);
});

test("block comments wrap only the selected fragment and toggle without disturbing surrounding text", () => {
  for (const [file, source, target, wrapped] of [
    ["a.css", "a { color: red; }", "color: red;", "/* color: red; */"],
    ["a.html", "  <i>😀</i>\n  <b>1</b>\n", "<i>😀</i>\n  <b>1</b>\n", "<!-- <i>😀</i>\n  <b>1</b> -->\n"],
  ]) {
    const start = source.indexOf(target), end = start + target.length;
    const { key, state, edit } = editor(file, source, start, end);
    assert.equal(key("<"), false);
    edit.toggleComment();
    assert.equal(state.value(), source.replace(target, wrapped));
    assert.deepEqual(state.selected_range(), { start, end: start + wrapped.length });
    edit.toggleComment();
    assert.equal(state.value(), source);
    assert.deepEqual(state.selected_range(), { start, end });
  }
});
