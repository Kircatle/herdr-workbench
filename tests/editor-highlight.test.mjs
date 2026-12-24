import { test } from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);
const load = (name, names, host = {}) => functionsFrom(new URL(name + ".js", folder), host, names);
const syntax = load("syntax", ["sourceColors", "initialTokens", "typeNamesIn", "commentStyle"]);
const { canResolve } = load("navigation", ["canResolve"]);
const { SourcePreview } = load("preview", ["SourcePreview"], {
  ...syntax, canResolve, ScrollHandle: { new: () => ({ release() {} }) },
});
const colors = syntax.sourceColors("#181818");
const colorAt = (preview, offset) => preview.runs(0, colors).find(run => offset < run.end)?.color;

test("a screen of code reuses its color layers while only hover and selection backgrounds move", () => {
  function element() {
    const children = [];
    const el = { nodes: children, child(value) { children.push(value); return this; },
      children(values) { children.push(...values); return this; } };
    for (const attr of ["left", "top", "w", "h", "absolute", "relative", "h_full", "bg",
      "flex_none", "line_height", "text_color"]) el[attr] = value => { el["_" + attr] = value; return el; };
    return el;
  }
  const { SourcePreview } = load("preview", ["SourcePreview"], {
    ...syntax, canResolve, div: element, h_flex: element, ScrollHandle: { new: () => ({}) },
  });
  const text = "\tconst имя = 123;\n\n// 🛶\nlet a = 4, b = 5;";
  const p = new SourcePreview({ file: "app.js" }, text);
  Object.assign(p, { cell: 8.4, zoom: .8, rowHeight: 22.5, gutterColumn: () => [] });
  const render = () => p.visibleContent(colors, 40);
  const first = render(), layers = p.screen.layers;
  const numbers = first.find(el => el._text_color === colors.number);
  assert.equal(numbers.nodes[0].replaceAll("\u00a0", " "), " ".repeat(16) + "123\n \n \n        4      5");
  assert.ok(first[2].nodes.length, "complex glyphs use the original row");
  p.hot = { row: 0, start: 7, end: 10 };
  p.anchor = 1;
  p.end = 9;
  const next = render();
  assert.equal(p.screen.layers, layers);
  assert.deepEqual(next[0].nodes.map(el => el._bg), [colors.hover, colors.selection]);
  assert.equal(next[0].nodes[1]._left, Math.round(4 * p.cell * p.zoom) / p.zoom);
  p.update(text.replace("123", "999"));
  render();
  assert.notEqual(p.screen.layers, layers);
  assert.ok(p.screen.layers.get(colors.number).text.includes("999"));
  p.setTokens("tokens", [[[1, 6, "#abc123"]]], p.source);
  render();
  assert.ok(p.screen.layers.has("#abc123"));
});

test("syntax, search and selection fragments share the caret's column grid", () => {
  const { SourcePreview } = load("preview", ["SourcePreview"], {
    canResolve, ScrollHandle: { new: () => ({}) },
    div: () => ({
      w(width) { this.width = width; return this; },
      flex_none() { return this; }, bg() { return this; }, text_color() { return this; },
      child(text) { return { text, width: this.width }; },
    }),
  });
  const line = "\tconst результат = " + "1 + ".repeat(35) + "0;";
  const r = new SourcePreview({ file: "test.js" }, line);
  Object.assign(r, { zoom: Math.fround(0.8), cell: 8.4, rowHeight: 22.5, gutter: 55 });
  r.tokens = [Array.from(line.matchAll(/\d/g), m => [m.index, m.index + 1, "number"])];
  for (const [anchor, end] of [[0, 0], [0, line.length], [4, 31]]) {
    r.anchor = anchor;
    r.end = end;
    r.owner.find = { visible: true, matches: [6], inLine: () => [6, 10] };
    let pixels = 0, columns = 0;
    for (const { text, width } of r.parts(0, colors)) {
      pixels += Math.round(width * r.zoom);
      columns += text.length;
      assert.equal(pixels, Math.round(columns * r.cell * r.zoom));
    }
    assert.equal(r.pointAt(r.gutter + pixels / r.zoom, 5, true).offset, line.length);
  }
  for (const text of ["字", "e\u0301", "😀"])
    assert.equal(r.paintRuns(text, [{ text, column: 0, color: colors.string }], colors, [])[0].width, undefined);
});

test("the native input keeps the entire draft without a second syntax pass", () => {
  const { FileEdit } = load("edit", ["FileEdit"], {
    settings: () => ({}), localStorage: { getItem() {} }, commentStyle: syntax.commentStyle,
    EditorState: { new: options => ({ ...options, on() {} }) },
  });
  const raw = "print('sample')\r\n".repeat(5000);
  const draft = { raw, value: "# draft\n" + raw.replaceAll("\r", "") };
  const edit = new FileEdit("sample.py", null, raw, "draft", draft);
  assert.equal(edit.state.language, "txt");
  assert.equal(edit.state.value, draft.value);
  assert.ok(edit.dirty);
});

test("first paint colors files without a language server and preserves plain text", () => {
  for (const [file, line, checks] of [
    ["data.json", '{"😀": true, "n": 42}', [['"😀"', "variable"], ["true", "keyword"], ["42", "number"]]],
    ["app.yml", "name: demo # config", [["name", "variable"], ["demo", "string"], ["#", "comment"]]],
    ["Cargo.lock", 'name = "example"', [["name", "variable"], ['"example"', "string"]]],
    ["run.sh", 'echo "ok" # done', [['"ok"', "string"], ["#", "comment"]]],
    ["README.md", "# Example", [["Example", "heading"]]],
    ["notes.txt", "class example 42", [["class", "foreground"], ["42", "foreground"]]],
  ]) {
    const preview = new SourcePreview({ file }, line);
    assert.equal(preview.canNavigate, false);
    for (const [word, kind] of checks) assert.equal(colorAt(preview, line.indexOf(word)), colors[kind], file + " " + word);
    assert.equal(preview.symbolAt(0, 1), null);
  }
});

test("the first paint of a minified file bounds the token count and keeps the full line", () => {
  const line = JSON.stringify(Array.from({ length: 10000 }, (_, i) => i));
  const preview = new SourcePreview({ file: "items.json" }, line);
  const runs = preview.runs(0, colors);
  assert.ok(runs.length < 1500);
  assert.equal(runs.map(run => run.text).join(""), line);
});

test("a timed-out grammar row keeps its local SQL colors across reopens", () => {
  const owner = { file: "query.sql" }, source = "-- report\nSELECT 1";
  const preview = new SourcePreview(owner, source);
  preview.setTokens("tokens", [null, [[0, 6, "#123456", 0]]], source);
  assert.equal(colorAt(preview, 3), colors.comment);
  const reopened = new SourcePreview(owner, source, null, preview.snapshot());
  assert.equal(colorAt(reopened, 3), colors.comment);
  assert.equal(reopened.runs(1, colors)[0].color, "#123456");
});

function editor(file = "sample.js") {
  const jobs = [], grammar = [], semantic = [], config = [];
  const request = (queue, source) => new Promise((resolve, reject) => queue.push({ source, resolve, reject }));
  const { Files } = load("main", ["Files"], {
    View: class {}, canResolve, settings: () => ({ dark: true }),
    grammarTokens: (_root, _on, _path, source) => request(grammar, source),
    languageOptions: () => request(config),
    LanguageService: class { query({ text }) { return request(semantic, text); } },
  });
  const view = Object.assign(new Files(), {
    file, root: "/repo", on: null, source: "const item = 1",
    edit: { path: "/repo/" + file, state: { selected_range: () => ({ end: 0 }) } },
    completion: { run() {} }, publishLanguage() {},
  });
  const rich = view.rich = new SourcePreview(view, view.source);
  const cx = { spawn(fn) { jobs.push(fn(cx)); }, notify() {} };
  view.refreshLanguageServer(cx);
  const ready = async () => { config[0].resolve(null); await jobs[1]; };
  return { view, rich, cx, grammar, semantic, ready, jobs };
}

const base = [[[0, 5, "#123456", 0], [6, 10, "variable", 1]]];
const overlay = [[[6, 10, "constant", 1]]];

// Each tree click creates a fresh Files instance in the same mod runtime.
function previews() {
  const { cx, settle } = events();
  const state = { dark: true, now: 0, grammar: 0, semantic: 0, server: "a", pin: null };
  const { Files } = load("main", ["Files"], {
    View: class {}, canResolve, SourcePreview, absolute: (root, file) => root + "/" + file,
    shared: () => ({}), settings: () => state, Date: { now: () => state.now },
    readDraft: () => state.draft, diskText: (_, value) => value,
    FileEdit: class {
      constructor(path, on, raw, key, draft) {
        this.path = path; this.base = draft?.raw ?? raw; this.dirty = Boolean(draft);
        this.state = { value: () => draft?.value ?? raw, selected_range: () => ({ end: 0 }), on() {} };
      }
      release() {}
    },
    DocumentGit: class { refresh() {} },
    CompletionMenu: class { run() {} dismiss() {} },
    grammarTokens: async (_root, _on, file, source) => {
      state.grammar++;
      return file === ".gitignore" ? null : { source, rows: base };
    },
    languageOptions: async ({ file }) => canResolve(file)
      ? { key: "server", pinned: state.pin, effective: { server: state.server } } : null,
    pinnedServer: () => state.pin,
    LanguageService: class {
      async query() { state.semantic++; return overlay; }
      close() {}
    },
  });
  const open = (file = "sample.js", raw = "const item = 1", on = null) => {
    const document = { file, on, root: "/repo" };
    const view = Object.assign(new Files(), document, { document });
    view.show(file, cx, null, false, { raw });
    return view;
  };
  return { open, state, settle, cx };
}

test("a replacement tab paints completed layers immediately and refreshes them after a minute", async () => {
  const { open, state, settle } = previews();
  const first = open(), original = first.rich;
  await settle();
  const runs = original.runs(0, colors);
  original.anchor = 5;
  first.close();
  const other = open("query.sql", "SELECT 1");
  await settle();
  other.close();
  const again = open();
  assert.equal(again.rich.runs(0, colors), runs);
  assert.equal(colorAt(again.rich, 0), "#123456");
  assert.equal(colorAt(again.rich, 6), colors.constant);
  assert.equal(again.rich.anchor, 0);
  assert.notEqual(again.rich.scroll, original.scroll);
  await settle();
  assert.notEqual(again.rich.service, original.service);
  assert.equal(state.grammar, 2);
  assert.equal(state.semantic, 1);
  again.close();
  state.now += 60001;
  const expired = open();
  assert.equal(colorAt(expired.rich, 6), colors.constant);
  await settle();
  assert.equal(state.grammar, 3);
  assert.equal(state.semantic, 2);
});

test("preview colors stay local to the file contents, host, theme, server choice and clean buffer", async () => {
  for (const change of ["disk", "host", "theme", "pin", "draft", "saving"]) {
    const { open, state, settle } = previews();
    const first = open();
    await settle();
    first.edit.saving = change === "saving";
    first.close();
    if (change === "theme") state.dark = false;
    if (change === "pin") state.pin = "b";
    if (change === "draft") state.draft = { raw: "const item = 0", value: "const item = 1" };
    const next = open("sample.js", change === "disk" ? "const item = 2" : change === "draft" ? "const item = 0" : undefined,
      change === "host" ? "remote" : null);
    assert.equal(next.rich.tokens.length, 0, change);
    assert.equal(next.rich.semantic.length, 0, change);
    await settle();
    assert.equal(state.semantic, 2, change);
  }
});

test("a changed server configuration refreshes only the dependent layer", async () => {
  const { open, state, settle } = previews();
  const first = open();
  await settle();
  first.close();
  state.server = "b";
  open();
  await settle();
  assert.equal(state.grammar, 1);
  assert.equal(state.semantic, 2);
});

test("a buffer edit invalidates both completed layers even when its length stays the same", async () => {
  const { open, state, settle, cx } = previews();
  const first = open();
  await settle();
  first.rich.update(first.source = "const item = 2");
  first.enrich(cx);
  await settle();
  assert.equal(state.grammar, 2);
  assert.equal(state.semantic, 2);
});

test("Git patterns reuse local colors, and the oldest preview is evicted", async () => {
  const { open, state, settle } = previews();
  const first = open(".gitignore", "*.log");
  const runs = first.rich.runs(0, colors);
  await settle();
  first.close();
  const next = open(".gitignore", "*.log");
  assert.equal(next.rich.runs(0, colors), runs);
  await settle();
  assert.equal(state.grammar, 1);
  next.close();
  for (let i = 0; i < 12; i++) open(i + ".md", "# Heading").close();
  assert.notEqual(open(".gitignore", "*.log").rich.runs(0, colors), runs);
  await settle();
});

test("large previews share a total budget and oversized inputs stay out of the cache", async () => {
  const { open, settle } = previews();
  const text = "x".repeat(350000);
  for (const name of ["a", "b", "c"]) {
    const view = open(name, text);
    await settle();
    view.close();
  }
  assert.equal(open("c", text).rich.tokens.length, 1);
  assert.equal(open("a", text).rich.tokens.length, 0);
  const huge = text.repeat(2), view = open("huge", huge);
  await settle();
  view.close();
  assert.equal(open("huge", huge).rich.tokens.length, 0);
  await settle();
});

test("grammar paints during server discovery and semantic colors overlay it later", async () => {
  const { view, rich, grammar, semantic, ready, jobs } = editor();
  assert.equal(colorAt(rich, 0), colors.keyword);
  assert.equal(semantic.length, 0);
  grammar[0].resolve({ source: view.source, rows: base });
  await jobs[0];
  assert.equal(colorAt(rich, 0), "#123456");
  await ready();
  assert.equal(grammar.length, 1);
  semantic[0].resolve(overlay);
  await jobs[2];
  assert.equal(colorAt(rich, 0), "#123456");
  assert.equal(colorAt(rich, 6), colors.constant);
});

test("a fast language server paints over the local lexer and survives a late grammar", async () => {
  const { view, rich, grammar, semantic, ready, jobs } = editor();
  await ready();
  semantic[0].resolve(overlay);
  await jobs[2];
  assert.equal(colorAt(rich, 0), colors.keyword);
  assert.equal(colorAt(rich, 6), colors.constant);
  grammar[0].resolve({ source: view.source, rows: base });
  await jobs[0];
  assert.equal(colorAt(rich, 0), "#123456");
  assert.equal(colorAt(rich, 6), colors.constant);
});

test("edits refresh syntax independently of stale semantic requests and closed previews", async () => {
  const { view, rich, grammar, semantic, ready, jobs, cx } = editor();
  await ready();
  const old = view.source;
  rich.update(view.source = "let next = 2");
  view.enrich(cx);
  grammar[0].resolve({ source: old, rows: base });
  await jobs[0];
  assert.equal(grammar[1].source, view.source);
  assert.equal(semantic.length, 1);
  assert.equal(colorAt(rich, 0), colors.keyword);
  grammar[1].resolve({ source: view.source, rows: [[[0, 3, "#abcdef", 0]]] });
  await jobs[3];
  assert.equal(colorAt(rich, 0), "#abcdef");
  semantic[0].resolve(overlay);
  await jobs[2];
  assert.equal(rich.semantic.length, 0);
  assert.equal(semantic[1].source, view.source);
  rich.closed = true;
  semantic[1].resolve(overlay);
  await jobs[4];
  assert.equal(rich.semantic.length, 0);
});

test("Markdown colors lists, quotes and fenced code before TextMate responds", () => {
  const lines = ["- *read* [guide](guide.md)", "> quote", "```python", "# note", "def run():", "```", "# Heading",
    "~~~js", "const n = 1;", "~~~", "plain text"];
  const preview = new SourcePreview({ file: "README.md" }, lines.join("\n"));
  const at = (row, word) => preview.runs(row, colors).find(run => lines[row].indexOf(word) < run.end)?.color;
  assert.equal(at(0, "-"), colors.list);
  assert.equal(at(0, "read"), colors.control);
  assert.equal(at(0, "guide"), colors.link);
  assert.equal(at(1, ">"), colors.comment);
  assert.equal(at(3, "#"), colors.comment);
  assert.equal(at(4, "run"), colors.function);
  assert.equal(at(6, "#"), colors.heading);
  assert.equal(at(8, "const"), colors.keyword);
  assert.equal(at(10, "plain"), colors.foreground);
});

test("Git patterns keep glob, comment and negation colors without starting an external grammar", async () => {
  const { language } = load("syntax", ["language"]);
  const { grammarTokens } = load("navigation", ["grammarTokens"], { language });
  const lines = ["# output", "src/**/*.ts", "!keep.ts", "\\#literal", "cache/"];
  for (const file of [".gitignore", ".git/info/exclude", ".dockerignore"]) {
    const rows = [...syntax.initialTokens(file, lines)];
    assert.equal(rows[0][0][2], "comment");
    assert.equal(rows[1].find(t => t[0] === 4)[2], "keyword");
    assert.equal(rows[2][0][2], "control");
    assert.equal(rows[3][0][2], "string");
    assert.equal(rows[4][0][2], "string");
    assert.equal(await grammarTokens("/repo", null, file, lines.join("\n")), null);
  }
  const attributes = new SourcePreview({ file: ".gitattributes" }, "*.md text eol=lf");
  assert.equal(colorAt(attributes, 5), colors.variable);
  assert.equal(colorAt(attributes, 14), colors.string);
});

test("Git config, patches, markup and SQL use their own syntax immediately", () => {
  for (const [file, line, word, kind] of [
    [".gitconfig", "; settings", ";", "comment"],
    ["demo\\.git\\config", "active = true", "active", "variable"],
    [".gitmodules", '[submodule "local"]', "submodule", "variable"],
    ["COMMIT_EDITMSG", "# staged", "#", "comment"],
    ["git-rebase-todo", "pick 1234567 sample", "pick", "keyword"],
    ["change.patch", "@@ -3 +3 @@", "@@", "control"],
    ["change.diff", "+new", "new", "number"],
    ["Dockerfile", "FROM alpine", "FROM", "keyword"],
    ["query.sql", "Select name FROM users", "Select", "keyword"],
    ["index.html", '<p class="item">Text</p>', "Text", "foreground"],
    ["style.css", "p { color: #abcdef; }", "#abcdef", "string"],
    ["file.xml", "<!--note--><name/>", "name", "keyword"],
  ]) {
    const preview = new SourcePreview({ file }, line);
    assert.equal(colorAt(preview, line.indexOf(word)), colors[kind], file);
  }
});

test("Git comparisons keep Markdown syntax on both sides of wrapped lines and inline deletions", () => {
  const { parsePatch, wrapRows, coloredLine } = load("split-diff", ["parsePatch", "wrapRows", "coloredLine"], {
    ...syntax, div: () => ({ text_color: color => ({ child: text => ({ text, color }) }) }),
  });
  const { rows } = parsePatch('@@ -1,3 +1,3 @@\n ```python\n-print("old value")\n+print("new value")\n ```\n');
  const { items, starts } = wrapRows(rows, 8);
  for (const side of ["left", "right"]) {
    const parts = coloredLine(items[starts[1]+1], side, "notes.md", colors, rows);
    assert.equal(parts[0].color, colors.string);
    assert.equal(parts[0].text.length, 8);
    assert.equal(coloredLine(items[starts[1]], side, "notes.md", colors, rows)[0].color, colors.function);
  }
  const { ChangePeek } = load("diff-peek", ["ChangePeek"], syntax);
  const preview = new SourcePreview({ file: "notes.md" }, "");
  preview.marks = { hunks: [{ first: 1, count: 0, oldFirst: 1, old: 1 }], baseLines: () => rows.map(row => row.left.value) };
  const peek = new ChangePeek(preview, 0);
  assert.equal(peek.removedRuns(1, colors)[0].color, colors.function);
});
