import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { functionsFrom, view } from "./mod-view.mjs";

const mod = file => new URL("../packages/editor/mods/" + file, import.meta.url);
const { formatEdit } = functionsFrom(mod("markdown-editor/format.js"), {}, ["formatEdit"]);
const document = functionsFrom(mod("markdown-editor/document.js"), {}, [
  "parseDocument", "tableEdit", "blockAt", "wordAt", "cellAt", "fragments", "linkTarget", "headingIndex",
]);
const syntax = functionsFrom(mod("files-code/syntax.js"), {}, ["fencedTokens", "sourceColors"]);
const { Media } = functionsFrom(mod("markdown-editor/media.js"), {}, ["Media"]);
const diagramModule = readTextFile => functionsFrom(mod("markdown-editor/diagrams.js"),
  { createHash, readTextFile, appHome: () => "/profile" }, ["Diagrams", "keyFor"]);
const { Diagrams } = diagramModule(async () => null);

function workspace(path, text) {
  const globalThis = {}, history = [];
  const cx = { notify() {}, spawn() {}, bind_keys() {}, timer: { after: () => ({ cancel() {} }) } };
  const host = { globalThis, ...document, ...syntax, formatEdit, Media, Diagrams, renderMermaid() {},
    checking: () => false, settings: () => ({ dark: true }), window: () => ({ platform: "macos" }),
    ScrollHandle: { new: () => ({ release() {}, scroll_to_item() {}, offset: () => ({ y: 0 }) }) },
    div: () => ({ h(height) { this.height = height; return this; }, flex_none() { return this; } }) };
  const provider = view(mod("markdown-editor/main.js"), host);
  const files = view(mod("files-code/main.js"), host);
  const state = {
    range: { start: 0, end: 0 }, value: () => text, selected_range() { return this.range; },
    set_selected_range(range) { this.range = { ...range }; },
    focus() { this.focused = true; }, blur() { this.focused = false; },
    replace(value) {
      history.push(text);
      const { start, end } = this.range;
      text = text.slice(0, start) + value + text.slice(end);
      this.range = { start: start + value.length, end: start + value.length };
    },
  };
  Object.assign(files, { file: path, edit: { path, state }, handle: { focus: () => state.blur() },
    rich: { dismiss() {}, clearPeek() {}, followSelection() {}, reveal() {} } });
  const select = word => {
    const start = text.indexOf(word);
    assert.ok(start >= 0);
    files.markdown.update(text, cx);
    files.markdown.select(start, start + word.length, cx);
  };
  return { files, state, cx, provider, select, history };
}

test("the optional provider enables Markdown and Mermaid document tabs and works across reloads", () => {
  const { files, state, provider, cx } = workspace("README.MD", "# Title");
  files.toggleMarkdown(cx);
  assert.ok(!files.markdown);
  provider.init({}, cx);
  for (const path of ["readme.MARKDOWN", "notes.md", "Notes.mdown", "README.MDX", "map.MMD", "map.mermaid"]) {
    files.file = path;
    files.toggleMarkdown(cx);
    assert.equal(files.markdown.state, state);
    files.toggleMarkdown(cx);
    assert.ok(state.focused);
  }
  for (const path of ["x.md.js", "folder.md/README", "map.mmd.txt", "test.py"]) {
    files.file = path;
    files.toggleMarkdown(cx);
    assert.ok(!files.markdown);
  }
  files.file = "notes.md";
  provider.close();
  files.toggleMarkdown(cx);
  assert.ok(!files.markdown);
});

test("rendered typing, formatting and switching to source share the original editor and its undo stack", () => {
  const initial = "# Поход\n\n🗺️ **утро** и [карта](https://example.org)\n";
  const { files, state, provider, cx, select, history } = workspace("guide.md", initial);
  provider.init({}, cx);
  files.toggleMarkdown(cx);
  const page = files.markdown;
  select("утро");
  assert.ok(state.focused);
  state.replace("вечер");
  select("карта");
  page.format("*", cx);
  assert.equal(state.value(), "# Поход\n\n🗺️ **вечер** и [*карта*](https://example.org)\n");
  page.format("*", cx);
  assert.equal(state.value(), initial.replace("утро", "вечер"));
  assert.equal(history.length, 3);
  files.toggleMarkdown(cx);
  assert.equal(files.edit.state, state);
  assert.equal(state.value().slice(state.range.start, state.range.end), "карта");
  page.append(cx);
  assert.equal(history.length, 3);
});

test("heading, emphasis and task changes affect only the intended delimiters", () => {
  const { files, state, provider, cx, select } = workspace("todo.md", "## Title\n\n- [ ] **tea**\n\n| one | two |");
  provider.init({}, cx);
  files.toggleMarkdown(cx);
  select("Title");
  files.markdown.format("#", cx);
  assert.ok(state.value().startsWith("# Title\n"));
  files.markdown.format("#", cx);
  select("tea");
  files.markdown.format("task", cx);
  files.markdown.format("*", cx);
  assert.ok(state.value().includes("- [x] ***tea***"));
  files.markdown.format("**", cx);
  assert.equal(state.value(), "Title\n\n- [x] *tea*\n\n| one | two |");
  select("two");
  assert.equal(formatEdit(state.value(), state.range, "#"), undefined);
  files.markdown.format("`", cx);
  assert.ok(state.value().endsWith("| one | `two` |"));
});

test("new paragraphs reuse blank lines and keep search and jumps in the source editor", () => {
  for (const text of ["", "a", "a\n", "a\n\n"]) {
    const { files, state, provider, cx } = workspace("new.md", text);
    provider.init({}, cx);
    files.toggleMarkdown(cx);
    files.markdown.append(cx);
    state.replace("next");
    assert.equal(state.value(), text ? "a\n\nnext" : "next");
    files.find = { open() {}, reset() {} };
    files.openFind(cx);
    assert.ok(!files.markdown);
    files.toggleMarkdown(cx);
    files.reveal({ line: 0, character: 0 }, cx);
    assert.ok(!files.markdown);
    assert.equal(files.edit.state, state);
  }
});

function opened(source) {
  const w = workspace("notes.md", source);
  w.provider.init({}, w.cx);
  w.files.toggleMarkdown(w.cx);
  return { ...w, page: w.files.markdown };
}

test("a long page builds only nearby blocks and maps distant scroll targets past the spacer", () => {
  const text = Array.from({ length: 5000 }, (_, i) => "line " + i).join("\n");
  const { page, cx } = opened(text);
  let child;
  page.scroll.scroll_to_item = i => { child = i; };
  page.block = item => ({ item, id() { return this; }, on_size_change(fn) { this.measure = fn; } });
  const rows = page.visibleBlocks();
  assert.ok(rows.length < 120);
  assert.equal(rows[0].item.text, "line 0");
  const initialHeight = page.viewport.offsets()[5000];
  rows[0].measure({ height: 122 }, cx);
  for (const i of [3500, 4999, 0]) {
    page.goTo({ offset: page.blocks[i].start }, cx);
    const next = page.visibleBlocks();
    assert.ok(next.length < 120);
    assert.equal(next[child].item.text, "line " + i);
    assert.equal(page.viewport.offsets()[5000], initialHeight + 100);
    if (i) assert.equal(next[0].height, page.viewport.offsets()[page.viewport.first]);
  }
});

test("scrolling coalesces, respects a newer jump and never accesses a released handle", () => {
  const { page, cx } = opened("line\n".repeat(3000));
  let pending = new Set(), offset = 22000, paints = 0;
  page.scroll.offset = () => ({ y: offset });
  cx.notify = () => paints++;
  cx.timer.after = (_delay, fn) => {
    pending.add(fn);
    return { cancel() { pending.delete(fn); } };
  };
  const tick = () => { for (const fn of pending) fn(cx); pending.clear(); };
  page.syncScroll(cx);
  page.syncScroll(cx);
  assert.equal(pending.size, 1);
  tick();
  assert.ok(page.viewport.first < 1000 && page.viewport.end > 1040);
  offset += 30;
  page.syncScroll(cx);
  tick();
  assert.equal(paints, 1);
  page.syncScroll(cx);
  page.goTo({ offset: 0 }, cx);
  tick();
  assert.equal(page.viewport.first, 0);
  page.syncScroll(cx);
  page.release();
  assert.equal(pending.size, 0);
});

test("one click exposes a single source line and a second click still selects its original word", () => {
  const text = "# Поход\n\n🛶 **река** и лес";
  const { page, state, cx } = opened(text);
  const run = page.blocks[2], pos = text.indexOf("река") + 2;
  page.press = { run, pos, count: 1 };
  page.releasePointer(cx);
  assert.ok(page.active && state.focused);
  assert.deepEqual(state.range, { start: pos, end: pos });
  assert.equal(document.blockAt(page.blocks, pos), 2);
  page.press = { run, pos: text.indexOf("*"), count: 2 };
  page.releasePointer(cx);
  assert.equal(text.slice(state.range.start, state.range.end), "река");
  page.finish(cx);
  assert.ok(!page.active && !state.focused);
  assert.equal(state.value(), text);
});

test("link destinations preserve web addresses and resolve against the current file", () => {
  const link = href => document.linkTarget(href, "/project/docs/Guide.md");
  const url = "https://example.org/a(b)?a=1#more";
  assert.equal(link(url).url, url);
  assert.equal(link("//example.org/a").url, "https://example.org/a");
  assert.equal(link("#start").path, "/project/docs/Guide.md");
  const target = link("../notes/./A%20B.md#%D0%94%D0%B5%D0%BD%D1%8C");
  assert.equal(target.path, "/project/notes/A B.md");
  assert.equal(target.markdown.anchor, "День");
  const line = link("../app.py#L7C4-L8");
  assert.equal(line.line, 6);
  assert.equal(line.character, 3);
  assert.equal(line.markdown, undefined);
  assert.equal(link("file:///project/README.md").path, "/project/README.md");
  assert.equal(document.linkTarget("../app.py", "C:\\code\\docs\\readme.md").path, "C:/code/app.py");
  for (const url of ["javascript:alert(1)", "data:text/plain,abc", "file://server/x", "bad%zz", "a%00b", "https:///"]) {
    assert.equal(link(url), undefined, url);
  }
});

test("heading links skip code, handle duplicate Cyrillic headings and return to a source offset", () => {
  const { page, cx } = opened("# Start\n~~~\n## День 1\n~~~\n## **День** 1!\n## День 1\n| X |\n| - |\n| a |");
  const shown = [];
  page.scroll.scroll_to_item = index => shown.push(index);
  page.goTo({ anchor: "день-1" }, cx);
  page.goTo({ anchor: "день-1-1" }, cx);
  assert.match(page.goTo({ anchor: "unknown" }, cx), /not found/);
  page.goTo({ offset: page.source.indexOf("a |") }, cx);
  page.goTo({ anchor: "" }, cx);
  assert.deepEqual(shown, [4, 5, 6, 0]);
});

test("a link arrives after mouse-up, while Alt-click, dragging and stale clicks never navigate", () => {
  const { page, cx, state } = opened("[read](other.md)");
  const run = page.blocks[0], urls = [], files = [], pending = [];
  page.fileEdit.path = "/repo/README.md";
  page.options.openLink = (dest, from) => files.push([dest.path, from]);
  cx.open_url = url => urls.push(url);
  cx.timer.after = (_, fn) => pending.push(() => fn(cx));
  const press = { run, pos: 2, anchor: 2, count: 1, native: true };
  for (const href of ["other.md", "https://example.org", "stale.md"]) {
    const p = page.press = { ...press };
    page.releasePointer(cx);
    p.href = href;
    if (href === "stale.md") page.press = null;
    pending.shift()();
  }
  assert.deepEqual(files, [["/repo/other.md", 2]]);
  assert.deepEqual(urls, ["https://example.org"]);
  assert.ok(!page.active);
  page.press = { ...press, href: "other.md", editLink: true };
  page.releasePointer(cx);
  assert.ok(page.active);
  page.press = { ...press, href: "other.md", tail: 4 };
  page.releasePointer(cx);
  assert.deepEqual(state.range, { start: 2, end: 4 });
  assert.equal(files.length, 1);
});

test("backwards drag across markup and a table, select all, typing and stale pointer events", () => {
  const text = "# **First**\n\n| Title |\n| --- |\n| one |\n\nLast 🛶";
  const { page, state, cx, history } = opened(text);
  page.press = { anchor: text.length, tail: 2 };
  page.releasePointer(cx);
  assert.deepEqual(state.range, { start: 2, end: text.length });
  page.selectAll(cx);
  assert.deepEqual(state.range, { start: 0, end: text.length });
  const table = page.blocks[2];
  state.replace("Updated");
  page.tableAction(table, "column", cx);
  page.press = { anchor: 100, tail: 0 };
  page.releasePointer(cx);
  assert.equal(state.value(), "Updated");
  assert.deepEqual(history, [text]);
  assert.deepEqual(state.range, { start: 7, end: 7 });
});

test("table offsets preserve escaped pipes, code, alignment, Unicode and neighboring text", () => {
  const text = "🛶 **Before**\nLeft | Right\n:--- | ---:\n`a|b` | a\\|b\n\nAfter";
  const { page, state, cx, history } = opened(text);
  let table = page.blocks[1];
  assert.equal(table.width, 2);
  assert.equal(table.rows[1].cells[0].text, "`a|b`");
  assert.equal(table.rows[1].cells[1].text, "a\\|b");
  page.tableAction(table, "select", cx);
  assert.equal(text.slice(state.range.start, state.range.end), text.split("\n").slice(1, 4).join("\n"));
  page.tableAction(table, "column", cx);
  assert.equal(history.length, 1);
  state.replace("New");
  page.update(state.value(), cx);
  table = page.blocks[1];
  assert.equal(table.width, 3);
  assert.equal(table.rows[0].cells[2].text, "New");
  assert.equal(table.rule.text, ":--- | ---: | --- |");
  page.tableAction(table, "row", cx);
  state.replace("🚀");
  page.update(state.value(), cx);
  assert.equal(state.value(), "🛶 **Before**\nLeft | Right | New |\n:--- | ---: | --- |\n`a|b` | a\\|b |  |\n| 🚀 |  |  |\n\nAfter");
  assert.equal(history.length, 4);
});

test("Tab, Shift+Tab, Enter and paste stay inside table cells", () => {
  const { page, state, cx, history } = opened("| A | B |\n|---|---|\n| 1 | 2 |");
  const table = page.blocks[0];
  page.select(2, 2, cx);
  for (const [action, expected] of [["next", "B"], ["below", "2"], ["prev", "1"], ["next", "2"]]) {
    page.tableAction(table, action, cx);
    assert.equal(state.value().slice(state.range.start, state.range.end), expected);
  }
  assert.equal(history.length, 0);
  page.tableAction(table, "below", cx);
  page.tableAction(page.blocks[0], "paste", { ...cx, read_from_clipboard: () => "Привет | мир\n!" });
  assert.ok(state.value().endsWith("|  | Привет \\| мир ! |"));
  assert.equal(page.blocks[0].rows.length, 3);
  assert.equal(page.blocks[0].rows[2].cells.length, 2);
  assert.equal(history.length, 2);
});

test("ordinary tasks and images are interactive but fenced examples remain literal", () => {
  const source = "- [X] **done**\n\n![a](<my pic.png>) and ![b](https://site/b.jpg \"Title\")\n~~~md\n- [ ] text\n![alt](fake)\n| A |\n| - |\n~~~\n";
  const { page } = opened(source);
  assert.equal(page.blocks[0].task.at, 3);
  assert.equal(page.blocks[0].label.text, "**done**");
  assert.equal(page.blocks[2].runs[0].url, "my pic.png");
  assert.equal(page.blocks[2].runs[2].url, "https://site/b.jpg");
  assert.ok(page.blocks.slice(4, 8).every(block => block.type === "code" && !block.task && !block.runs));
  const media = new Media("/project/file.md", null);
  media.update(page.blocks, { spawn() {} });
  assert.deepEqual([...media.items.keys()], ["my pic.png"]);
});

function imageLoader() {
  const calls = [], pending = [], timers = new Set();
  const { Media } = functionsFrom(mod("markdown-editor/media.js"), {
    appHome: () => "/profile",
    exec(command, args) {
      assert.equal(command, "python3");
      calls.push(Array.from(args.slice(2)));
      return new Promise(resolve => pending.push(results => resolve({ code: 0, stdout: JSON.stringify(results) })));
    },
  }, ["Media"]);
  const cx = {
    paints: 0, notify() { this.paints++; }, spawn(fn) { fn(cx); },
    timer: { after(ms, fn) { timers.add(fn); return { cancel() { timers.delete(fn); } }; } },
  };
  return {
    calls, cx, timers,
    open(source, path = "/project/docs/readme.md", machine = null) {
      const media = new Media(path, machine);
      media.update(document.parseDocument(source), cx);
      return media;
    },
    async respond(...results) {
      pending.shift()(results);
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test("local images start immediately in batches and reuse validated copies while checking for changes", async () => {
  const h = imageLoader();
  const source = "![one](a.png) ![again](a.png)\n- [x] ![two](b.png)\n| c |\n| - |\n| ![three](c.png) |";
  const media = h.open(source);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.calls, [["--files", "/project/docs/readme.md", "", "a.png", "b.png", "c.png"]]);
  const a = { path: "cached-a.png" }, b = { path: "cached-b.png" }, c = { path: "cached-c.png" };
  await h.respond(a, b, c);
  assert.equal(h.cx.paints, 1);
  media.close();
  const warm = h.open(source);
  assert.equal(warm.get("a.png").path, a.path);
  await h.respond(a, b, c);
  assert.equal(h.cx.paints, 1);
  const again = h.open(source, "/project/docs/other.md");
  assert.equal(again.get("a.png").path, a.path);
  await h.respond({ path: "changed.png" }, null, c);
  assert.equal(again.get("a.png").path, "changed.png");
  assert.ok(again.get("b.png").error);
  assert.equal(again.get("c.png").path, c.path);
  assert.ok(h.open(source, "/elsewhere/readme.md").get("a.png").loading);
  assert.ok(h.open(source, "/project/docs/readme.md", "remote").get("a.png").loading);
});

test("edits coalesce, web loads require a click and closing cancels further batches", async () => {
  const h = imageLoader();
  const web = "https://example.org/p.png", media = h.open("![remote](" + web + ")");
  assert.equal(h.calls.length, 0);
  media.load(web, h.cx);
  assert.deepEqual(h.calls[0], ["--web", "/project/docs/readme.md", "", web]);
  await h.respond({ path: "web.png" });
  media.update(document.parseDocument("![](unfinished)"), h.cx);
  media.update(document.parseDocument(Array.from({ length: 28 }, (_, i) => "![](" + i + ".png)").join("\n")), h.cx);
  assert.equal(h.timers.size, 1);
  for (const fn of h.timers) fn(h.cx);
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[1][3], "0.png");
  assert.equal(h.calls[2][3], "12.png");
  media.close();
  const paints = h.cx.paints;
  await h.respond();
  await h.respond();
  assert.equal(h.cx.paints, paints);
  assert.equal(h.calls.length, 3);
});

test("a linked image keeps both destinations and its source boundaries", () => {
  const source = "🗺 [![route](<my map.png>)](docs/path.md#map) text";
  const { page } = opened(source);
  const [before, badge, after] = page.blocks[0].runs;
  assert.equal(before.text, "🗺 ");
  assert.equal(badge.url, "my map.png");
  assert.equal(badge.href, "docs/path.md#map");
  assert.equal(source.slice(badge.start, badge.end), "[![route](<my map.png>)](docs/path.md#map)");
  assert.equal(after.text, " text");
});

test("clicking a checkbox changes only its marker without requiring a selection", () => {
  const source = "# Список 🛶\n  - [ ] **Маршрут**\n2. [X] снаряжение";
  const { page, cx, state, history } = opened(source);
  const first = page.blocks[1];
  page.toggleTask(first, cx);
  assert.equal(state.value(), source.replace("[ ]", "[x]"));
  assert.ok(page.keepTask && state.focused);
  page.toggleTask(first, cx);
  assert.equal(history.length, 1);
  page.toggleTask(page.blocks[2], cx);
  assert.equal(state.value(), source.replace("[ ]", "[x]").replace("[X]", "[ ]"));
  assert.equal(history.length, 2);
});

test("ordinary Markdown opens rendered and refresh preserves both zoom and the explicit Source choice", () => {
  const globalThis = {};
  const host = { globalThis, ...syntax, ...document, formatEdit, Media, Diagrams, renderMermaid() {}, checking: () => false,
    window: () => ({ platform: "macos" }), settings: () => ({}), shared: () => ({}),
    readDraft: () => null, absolute: (dir, file) => dir + "/" + file,
    ScrollHandle: { new: () => ({ release() {}, scroll_to_item() {}, offset: () => ({ y: 0 }) }) },
    FileEdit: class {
      constructor(path, on, raw) {
        this.path = path;
        this.base = raw;
        this.state = { value: () => raw, selected_range: () => ({ start: 0, end: 0 }), focus() {} };
      }
      release() {}
    },
    SourcePreview: class {
      watchCaret() {}
      release() {}
      followSelection() {}
    },
    CompletionMenu: class { dismiss() {} },
    DocumentGit: class { refresh() {} },
  };
  const cx = { notify() {}, spawn() {}, bind_keys() {}, timer: { after: () => ({ cancel() {} }) } };
  const provider = view(mod("markdown-editor/main.js"), host);
  provider.init({}, cx);
  const files = view(mod("files-code/main.js"), host);
  Object.assign(files, { document: {}, root: "/project", refreshLanguageServer() {} });
  const open = (file, target = null) => files.show(file, cx, target, false, { raw: "# text" });
  open("first.md");
  assert.ok(files.markdown);
  files.markdown.size = 20;
  const pos = { line: 0, character: 2 };
  open("first.md", pos);
  assert.equal(files.markdown.size, 20);
  files.toggleMarkdown(cx);
  open("first.md", pos);
  assert.ok(!files.markdown);
  open("second.md", pos);
  assert.ok(!files.markdown);
  open("notes.py");
  assert.ok(!files.markdown);
  open("README.markdown");
  assert.equal(files.markdown.size, 16);
  for (const file of ["standalone.mmd", "diagram.mermaid"]) {
    open(file);
    assert.equal(files.markdown.standalone, true);
    assert.equal(files.markdown.blocks[0].diagram.text, "# text");
  }
});

test("Esc dismisses the active cell, cancels delayed mouse-up and keeps edits in Markdown", () => {
  const { files, page, state, cx } = opened("| A | B |\n|---|---|\n| 1 | 2 |");
  const events = [];
  files.edit.focusLost = () => events.push(state.value());
  page.tableAction(page.blocks[0], "row", cx);
  state.replace("value");
  page.update(state.value(), cx);
  const cell = page.blocks[0].rows[2].cells[0];
  page.select(cell.start, cell.end, cx);
  page.press = { run: cell, pos: cell.start, count: 1 };
  page.finish(cx);
  page.releasePointer(cx);
  page.finish(cx);
  assert.deepEqual(events, [state.value()]);
  assert.equal(page.active, false);
  assert.equal(state.focused, false);
  assert.equal(state.range.start, state.range.end);
  assert.equal(state.value().slice(-12), "| value |  |");
  assert.equal(page.blocks[0].rows[2].cells[0].text, "value");
});

test("code uses the file lexer through edits, multi-line comments, wrapped rows and selections", () => {
  const { page } = opened("~~~javascript\n/* start\nend */ const a = 42\n~~~\n~~~python\ndef name(): return 'hi'\n~~~");
  const { blocks } = page;
  assert.equal(blocks[2].tokens[0][2], "comment");
  const kinds = block => block.tokens.map(t => t[2]).join(" ");
  assert.match(kinds(blocks[2]), /keyword.*number/);
  assert.match(kinds(blocks[5]), /keyword.*function.*control.*string/);
  const line = blocks[2];
  const range = { start: line.start + 9, end: line.start + 15 };
  const parts = [...document.fragments(line, 0, 10, range), ...document.fragments(line, 10, line.text.length, range)];
  const text = pieces => pieces.map(p => line.text.slice(p.start, p.end)).join("");
  assert.equal(text(parts), line.text);
  assert.equal(text(parts.filter(p => p.selected)), "nst a ");
  assert.equal(text(parts.filter(p => p.kind === "keyword")), "const");
  assert.notEqual(syntax.sourceColors("#101010").keyword, syntax.sourceColors("#fafafa").keyword);
});

test("closed Mermaid fences group only their own lines and keep the editor offsets", () => {
  const diagram = "flowchart LR\n  A[🛶] --> B\n";
  const source = "🔍\n```Mermaid\n" + diagram + "```\ntext\n~~~mmd\n" + diagram + "~~~~\n";
  const blocks = document.parseDocument(source);
  for (const i of [1, 6]) {
    const d = blocks[i].diagram;
    assert.equal(d.text, diagram);
    assert.equal(d.at, source.indexOf(diagram, d.start));
    assert.equal(d.end, blocks[i + 3].end);
    assert.equal(document.blockAt(blocks, d.at), i + 1);
    assert.ok(blocks.slice(i, i + 4).every(line => line.diagram === d));
    assert.equal(blocks[i + 4].diagram, undefined);
  }
  for (const raw of ["```mermaid\n" + diagram, "```mermaidx\n" + diagram + "```",
    "~~~~md\n```mermaid\n" + diagram + "```\n~~~~"]) {
    assert.ok(document.parseDocument(raw).every(line => !line.diagram));
  }
});

test("editing a diagram and returning to the preview uses the original source and undo state", () => {
  const raw = "flowchart LR\n A --> B\n";
  for (const path of ["doc.md", "doc.mmd", "doc.MERMAID"]) {
    const standalone = path !== "doc.md";
    const text = standalone ? raw : "Intro\n```mermaid\n" + raw + "```\nEnd";
    const { provider, files, cx, state, history, select } = workspace(path, text);
    provider.init({}, cx);
    files.toggleMarkdown(cx);
    const page = files.markdown;
    assert.equal(page.standalone, standalone);
    const first = page.blocks[standalone ? 0 : 1];
    page.press = { run: first, pos: first.diagram.at, count: 1 };
    page.releasePointer(cx);
    assert.ok(page.active && state.focused);
    assert.equal(state.range.start, text.indexOf(raw));
    select("B");
    state.replace("Готово");
    page.update(state.value(), cx);
    page.finish(cx);
    assert.equal(page.blocks[standalone ? 0 : 1].diagram.text, raw.replace("B", "Готово"));
    assert.ok(!page.active);
    files.toggleMarkdown(cx);
    assert.equal(state.value(), text.replace("B", "Готово"));
    assert.deepEqual(history, [text]);
  }
});

test("diagrams are batched once per theme and ignore obsolete results", async () => {
  const jobs = [], requests = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const cx = { spawn(fn) { jobs.push(fn(cx)); }, notify() {}, timer: { after() {} } };
  const diagrams = new Diagrams(payload => new Promise(resolve => requests.push({ ...payload, resolve })));
  const doc = code => document.parseDocument("~~~mermaid\n" + code + "\n~~~\n" +
    "~~~mermaid\n" + code + "\n~~~\n~~~mermaid\nbroken\n~~~");
  const a = doc("first"), b = doc("second");
  diagrams.update(a, null, true, cx);
  await tick();
  assert.deepEqual([...requests[0].sources], ["first\n", "broken\n"]);
  diagrams.update(b, b[0].diagram, true, cx);
  // The second copy is also changing. Only the active diagram remains.
  const single = b.slice(0, 3);
  diagrams.update(single, single[0].diagram, true, cx);
  requests[0].resolve([{ path: "stale" }, { error: "Syntax" }]);
  await jobs.shift();
  assert.equal(diagrams.items.size, 0);
  assert.equal(requests.length, 1);
  diagrams.update(single, null, true, cx);
  await tick();
  assert.deepEqual([...requests[1].sources], ["second\n"]);
  diagrams.update(single, null, false, cx);
  requests[1].resolve([{ path: "dark" }]);
  await jobs.shift();
  await tick();
  assert.equal(diagrams.items.size, 0);
  assert.equal(requests[2].dark, false);
  requests[2].resolve([{ path: "light" }]);
  await jobs.shift();
  diagrams.update(b, null, false, cx);
  await tick();
  assert.deepEqual([...requests[3].sources], ["broken\n"]);
  requests[3].resolve([{ error: "Syntax" }]);
  await jobs.shift();
  assert.equal(diagrams.items.get("second\n").path, "light");
  assert.equal(diagrams.items.get("broken\n").error, "Syntax");
  diagrams.update(a, null, false, cx);
  await tick();
  diagrams.close();
  requests[4].resolve([{ path: "too late" }]);
  await jobs.shift();
  assert.equal(diagrams.items.size, 0);
});

test("a warm Mermaid preview skips helper startup and reopens synchronously across views", async () => {
  const calls = [], jobs = [];
  const cx = { spawn(fn) { jobs.push(fn(cx)); }, notify() {} };
  const { Diagrams } = diagramModule(async path => {
    calls.push(path);
    return '<svg width="240" height="100"></svg>';
  });
  const source = "flowchart LR\nА --> Б\n";
  const blocks = document.parseDocument("~~~mermaid\n" + source + "~~~");
  let renders = 0;
  const page = new Diagrams(() => { renders++; });
  page.update(blocks, null, true, cx);
  await jobs.shift();
  const key = createHash("sha256").update("13.0.0:1:true:" + source).digest("hex");
  const path = "cache/markdown-editor/mermaid/" + key + ".svg";
  assert.deepEqual(calls, ["/profile/" + path]);
  assert.deepEqual({ ...page.items.get(source) }, { path, width: 240, height: 100 });
  page.close();
  const next = new Diagrams(() => { renders++; });
  next.update(document.parseDocument(source, null, true), null, true, cx);
  assert.equal(next.items.get(source)?.path, path);
  assert.equal(jobs.length, 0);
  assert.equal(renders, 0);
});

test("a typing pause prepares the current diagram once, and Esc never waits for the timer", async () => {
  const jobs = [], calls = [], timers = new Set();
  const cx = { spawn(fn) { jobs.push(fn(cx)); }, notify() {},
    timer: { after(ms, fn) { timers.add(fn); return { cancel() { timers.delete(fn); } }; } } };
  const { Diagrams } = diagramModule(async () => null);
  const page = new Diagrams(({ sources }, path, ranges) => {
    calls.push([sources[0], path, ranges[0][0]]);
    return [{ path: "result.svg", width: 120, height: 66 }];
  }, { path: "/project/local.mmd", dirty: true });
  const edit = code => {
    const blocks = document.parseDocument(code, null, true);
    page.update(blocks, blocks[0].diagram, true, cx);
    return blocks;
  };
  edit("a");
  const b = edit("ab");
  assert.equal(timers.size, 1);
  assert.equal(jobs.length, 0);
  for (const timer of timers) timer(cx);
  page.update(b, null, true, cx);
  await jobs.shift();
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, [["ab", false, 0]]);
  assert.equal(jobs.length, 0);
  const c = edit("abc");
  page.file.dirty = false;
  page.update(c, null, true, cx);
  assert.equal(timers.size, 0);
  await jobs.shift();
  assert.deepEqual(calls[1], ["abc", "/project/local.mmd", 0]);
  edit("abcd");
  page.close();
  assert.equal(timers.size, 0);
});
