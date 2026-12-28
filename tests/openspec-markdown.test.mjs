import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom, view } from "./mod-view.mjs";

const mod = file => new URL("../packages/editor/mods/" + file, import.meta.url);
const data = functionsFrom(mod("openspec-reader/data.js"), {},
  ["markdownBlocks", "markdownRanges", "markdownSections", "parseTasks", "parseSpecDoc", "parseScan", "SCAN"]);
const document = functionsFrom(mod("markdown-editor/document.js"), {}, ["parseDocument", "fragments", "linkTarget"]);
const syntax = functionsFrom(mod("files-code/syntax.js"), {}, ["fencedTokens", "sourceColors"]);

test("nested examples cannot create OpenSpec tasks, section headings, steps or diagrams", t => {
  const example = ["````md", "```mermaid", "graph LR", "```", "~~~", "## Fake", "### Requirement: ignore",
    "- **THEN** ignore", "- [x] ignore", "`````"].join("\n");
  const text = ["## Sample", example, "## Done", "- [ ] Real"].join("\n");
  assert.deepEqual(Array.from(data.markdownSections(text), s => s.title), ["Sample", "Done"]);
  assert.deepEqual({ ...data.markdownRanges(text)[1] }, { text: example, from: 2, to: 11 });
  assert.equal(data.parseSpecDoc(text), null);
  assert.equal(data.parseTasks(text).total, 1);
  const root = mkdtempSync(join(tmpdir(), "openspec-md-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "openspec/changes/test");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "tasks.md"), text);
  const scan = data.parseScan(execFileSync("sh", ["-c", data.SCAN, "sh", root, "0"], { encoding: "utf8" }));
  assert.equal(scan.active[0].total, 1);
  assert.equal(scan.active[0].done, 0);
});

test("task verification, notes and scenario code preserve fence boundaries and indentation", () => {
  const code = '~~~python\ndef label():\n    return "Verify: example"\n~~~';
  const nested = code.replace(/^/gm, "  ");
  const diagram = "```mmd\nflowchart LR\nA --> B\n```";
  const tasks = data.parseTasks(["## Test", "- [ ] 1.1 First", nested, "  **Verify:** check", diagram, "- [x] Final"].join("\n"));
  const [first, note, last] = tasks.groups[0].items;
  assert.equal(first.text, "First\n" + code);
  assert.equal(first.verify, "check");
  assert.equal(note.note, diagram);
  assert.ok(last.done);
  const spec = data.parseSpecDoc(["### Requirement: Route", code, "#### Scenario: Test", "- **WHEN** ready", nested,
    "- **THEN** display", diagram].join("\n"));
  const req = spec.sections[0].requirements[0];
  assert.equal(req.body, code);
  assert.deepEqual(Array.from(req.scenarios[0].steps, p => p.text), ["ready\n" + code, "display\n" + diagram]);
});

function setup() {
  const { cx, settle } = events();
  const calls = [], diagrams = [], clicks = new Map(), labels = [], links = [], images = [], colors = [];
  const display = { zoom: 1, dark: true };
  let copied;
  Object.assign(cx, { timer: { after() {} }, stop_propagation() {}, write_to_clipboard(s) { copied = s; } });
  function element() {
    let id;
    const el = new Proxy({
      id(value) { id = value; return el; },
      child(value) { if (typeof value === "string") labels.push(value); return el; },
      when(test, fn) { return test ? fn(el) : el; },
      on_click(fn) { clicks.set(id, () => fn({}, cx)); return el; },
      on_link_click(fn) { links.push(url => fn(url, cx)); return el; },
      raw_html(enabled) { assert.equal(enabled, false); return el; },
      text_color(c) { colors.push(c); return el; },
    }, { get: (obj, name) => obj[name] ?? (() => el) });
    return el;
  }
  const helpers = { appHome: () => "/profile", createHash, readTextFile: async () => null,
    exec: async (cmd, args) => {
      assert.equal(cmd, "python3");
      calls.push(Array.from(args.slice(2)));
      const picture = { path: "saved.svg", width: 60, height: 40 };
      return { code: 0, stdout: JSON.stringify([picture]) };
    },
  };
  const { Media } = functionsFrom(mod("markdown-editor/media.js"), { ...helpers, ...document }, ["Media"]);
  const { Diagrams } = functionsFrom(mod("markdown-editor/diagrams.js"), helpers, ["Diagrams"]);
  const kit = { h_flex: element, v_flex: element, div: element, settings: () => display,
    image(path) { images.push(path); return element(); },
    TextView: { markdown: (id, text) => element().id(id).child(text) } };
  const { MarkdownReader } = functionsFrom(mod("markdown-editor/reader.js"), { ...kit, ...document, Media, Diagrams }, ["MarkdownReader"]);
  const opened = [];
  const reader = view(mod("openspec-reader/main.js"), { ...kit, ...data, layout: () => ({ id: "search-editor" }) });
  Object.assign(reader, {
    data: { root: "/repo" }, machine: "remote", center: true, readingPath: "/repo/openspec/specs/map/spec.md",
    openFile(target) { opened.push(target); }, pages: new Map(), drawn: new Set(), fontStep: 0,
    markdown: { reader: (...args) => new MarkdownReader(...args) },
    markdownTools: () => ({ ...syntax, renderMermaid: async ({ sources, dark }) => {
      diagrams.push([Array.from(sources), dark]);
      return sources.map(() => ({ path: "diagram.svg", width: 200, height: 100 }));
    } }),
  });
  const render = async (text, revision = null) => {
    clicks.clear();
    reader.rich({ background: display.dark ? "#111111" : "#fafafa" }, "test", text,
      { revision, ask: revision ? null : reader.readingPath });
    const page = reader.pages.get(revision);
    page.flush(cx);
    await settle();
    return page;
  };
  return { reader, calls, diagrams, clicks, labels, links, images, colors, display, opened, render, copied: () => copied };
}

test("the reader shares syntax, diagrams and image loaders across comment blocks without executing examples", async () => {
  const m = setup();
  const source = ["[guide](guide.md#intro)", "```python", "def name():", "    return '![example](fake)'", "```",
    "~~~MMD", "graph LR", "A --> B", "~~~", "| Map |", "| --- |", "| ![a](<a b.svg>) |", "",
    "- [x] ![b](<a b.svg>)", "", "![remote](https://example.invalid/a.png)"].join("\n");
  const page = await m.render(source);
  assert.deepEqual(m.calls, [["--files", m.reader.readingPath, "remote", "a b.svg"]]);
  assert.deepEqual(m.diagrams, [[["graph LR\nA --> B\n"], true]]);
  assert.ok(m.colors.includes(syntax.sourceColors("#111111").keyword));
  assert.ok(m.labels.includes("Load image"));
  m.links[0]("guide.md#intro");
  assert.equal(m.opened[0].path, "/repo/openspec/specs/map/guide.md");
  assert.equal(m.opened[0].markdown.anchor, "intro");
  await m.render(source);
  assert.equal(m.calls.length, 1);
  assert.equal(m.diagrams.length, 1);
  assert.deepEqual(m.images, ["diagram.svg", "saved.svg", "saved.svg"]);
  const click = suffix => [...m.clicks].find(([key]) => key.endsWith(suffix))[1]();
  click("-copy");
  assert.equal(m.copied(), "def name():\n    return '![example](fake)'");
  click("-source");
  m.display.dark = false;
  await m.render(source);
  assert.ok(m.labels.includes("Diagram"));
  assert.ok(m.colors.includes(syntax.sourceColors("#fafafa").keyword));
  assert.deepEqual(m.diagrams[1], [["graph LR\nA --> B\n"], false]);
  click("-load");
  assert.deepEqual(m.calls[1], ["--web", m.reader.readingPath, "remote", "https://example.invalid/a.png"]);
  await m.render("Nothing");
  assert.equal(page.media.items.size, 0);
  assert.equal(page.diagrams.items.size, 0);
  m.reader.releasePages();
  assert.ok(page.closed && page.media.closed && page.diagrams.closed);
});

test("identical image links on both sides of a Git diff use each pinned commit, never working files", async () => {
  const m = setup(), a = "a".repeat(40), b = "b".repeat(40);
  const source = "![Map](../images/route%20map.svg) ![Outside](../../../../private.png)";
  for (const revision of [a, b]) await m.render(source, revision);
  assert.deepEqual(m.calls, [a, b].map(sha => ["--git", "/repo", "remote", sha, "openspec/specs/images/route map.svg", ""]));
});
