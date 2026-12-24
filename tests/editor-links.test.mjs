import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { functionsFrom, view } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);
const layout = JSON.parse(readFileSync(new URL("../layouts/code-files.json", import.meta.url)));
const { pathKey } = functionsFrom(new URL("git-tree.js", folder), {}, ["pathKey"]);
const { absolute } = functionsFrom(new URL("navigation.js", folder), {}, ["absolute"]);
const { isRaster } = functionsFrom(new URL("image-preview.js", folder), {}, ["isRaster"]);

function terminal(overrides = {}) {
  const source = { space: "s", tab: "t", cwd: "/repo", machine: null, ...overrides };
  const data = {}, calls = [], reads = [], focus = { ...source };
  const host = {
    pathKey, absolute, isRaster, layout: () => layout, focused: () => focus,
    shared: key => data[key], setShared: (key, value) => { data[key] = structuredClone(value); },
    run: (name, args) => calls.push([name, structuredClone(args)]),
    readTextFile: async (path, { on }) => { reads.push([path, on]); return "source"; },
  };
  const { handleLink } = functionsFrom(new URL("link.js", folder), host, ["handleLink"]);
  const click = (raw, fields = {}) => handleLink({ source, link: { kind: "file", raw, path: null, ...fields } });
  return { click, data, calls, reads, focus, host };
}

test("a terminal click uses the editor bridge to pin a new tab and focus that tab again", async () => {
  const { click, data, calls, host } = terminal();
  const space = { id: "s", active: true, tabs: [{ id: "t", active: true }] }, panes = [];
  let send;
  const bridge = view(new URL("main.js", folder), {
    ...host, spaces: () => [space], panes: () => panes, checking: () => false,
    props: () => ({ searchBridge: true }), nextCommand: () => new Promise(resolve => { send = resolve; }),
  });
  const timers = [], cx = { spawn: fn => fn(cx), timer: { after: (_, fn) => timers.push(fn) } };
  bridge.init(null, cx);
  const path = "/repo/src/a.py", doc = { root: "/repo", file: "src/a.py", on: null };
  for (const line of [107, 23]) {
    assert.equal(await click("src/a.py:" + line + ":4", { path, line, column: 4 }), "handled");
    assert.deepEqual(data["project-search.result"].target, { line: line - 1, character: 3 });
    const [command] = calls.shift();
    assert.equal(command, "files-code.search-result");
    send(command.slice("files-code.".length));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(data["project-search.result"], null);
    if (!panes.length) {
      assert.deepEqual(calls.shift(), ["tab.new", { space: "s", mod: "files-code", name: path, props: doc, focus: true }]);
      space.tabs.push({ id: "editor", name: path });
      panes.push({ mod: "files-code", pane: "p", tab: "editor" });
      data["files-code.documents"] = { p: { ...doc, unsaved: { path } } };
      timers.shift()(cx);
    } else assert.deepEqual(calls.shift(), ["pane.focus", { pane: "p" }]);
    assert.equal(data["files-code.tabs"].editor.kind, "pinned");
    assert.deepEqual(calls.splice(0), [["files-code.search-focus", undefined]]);
  }
});

test("file URIs, anchors, ranges and literal filenames retain the correct location", async () => {
  for (const [raw, fields, file, line, character] of [
    ["./src/a.py#L12-L14", { path: "/repo/./src/a.py", line: 12 }, "src/a.py", 11, 0],
    ["file:///repo/a%20b.py#L8", { path: "/repo/a b.py" }, "a b.py", 7, 0],
    ["file:///repo/a.py#L8C4-L10C7", { path: "/repo/a.py" }, "a.py", 7, 3],
    ["src/a.py:8:4–10:7", {}, "src/a.py", 7, 3],
    ["src/a.py:42:8-46:1", { line: 1 }, "src/a.py", 41, 7],
    ["src/a.py:42:8-46:1", { path: "/repo/src/a.py", line: 1 }, "src/a.py", 41, 7],
    ["src/a.py#L8C4-L10C7", {}, "src/a.py", 7, 3],
    ["file:///repo/a.py:82:5", { path: "/repo/a.py" }, "a.py", 81, 4],
    ["file:///repo/name:42", { path: "/repo/name:42" }, "name:42", 0, 0],
    ["file://localhost/repo/a%20b.py:19:5", {}, "a b.py", 18, 4],
    ["./src/name:42", { path: "/repo/src/name:42" }, "src/name:42", 0, 0],
    ["/else/x", { path: "/else/x" }, "/else/x", 0, 0],
  ]) {
    const { click, data } = terminal();
    assert.equal(await click(raw, fields), "handled", raw);
    const request = data["project-search.result"];
    assert.deepEqual(request.doc, { root: "/repo", file, on: null });
    assert.deepEqual(request.target, { line, character });
  }
});

test("image paths open previews, while SVG line links open source", async () => {
  const { host, click, data, reads } = terminal({ machine: "dev" });
  const files = [];
  host.exec = async (cmd, args, { on }) => {
    files.push([cmd, args.at(-1), on]);
    return { code: args.at(-1).includes("missing") ? 1 : 0 };
  };
  for (const raw of ["./photos/a b.JPG", "./img/map.svg"]) {
    assert.equal(await click(raw), "handled");
    assert.equal(data["project-search.result"].target.image, true);
    assert.deepEqual(files.pop(), ["python3", "/repo/" + raw.slice(2), "dev"]);
  }
  assert.equal(await click("./missing.png"), "pass");
  assert.deepEqual(reads, []);
  assert.equal(await click("./img/map.svg:1:4"), "handled");
  assert.deepEqual(data["project-search.result"].target, { line: 0, character: 3 });
  assert.deepEqual(reads, [["/repo/img/map.svg", "dev"]]);
});

test("agent hyperlinks open file destinations only, independently of the displayed label", async () => {
  const { click, reads, data } = terminal();
  const open = url => click(url, { kind: "url", url });
  for (const url of [
    "cursor://file/repo/src/a%20b.ts:28:9", "vscode://file/repo/src/a%20b.ts#L28C9",
    "vscode-insiders://file/repo/src/a%20b.ts:28:9-33:2", "windsurf://file/repo/src/a%20b.ts:28:9",
  ]) {
    assert.equal(await open(url), "handled", url);
    assert.deepEqual(reads.pop(), ["/repo/src/a b.ts", null]);
    assert.deepEqual(data["project-search.result"].target, { line: 27, character: 8 });
  }
  for (const url of [
    "cursor://chat/123", "vscode://vscode-remote/ssh-remote+server/repo/a.py",
    "vscode://extension/command?file=/repo/a.py", "codex://threads/abc",
    "https://example.org/repo/src/a.ts#L28", "cursor://file/repo/%FF",
  ]) assert.equal(await open(url), "pass", url);
  assert.deepEqual(reads, []);
});

test("remote paths use the terminal's host and folder, including local stand-ins", async () => {
  const remote = terminal({ machine: "dev", cwd: "/work" });
  assert.equal(await remote.click("./src/a.py:24-30", { line: 24 }), "handled");
  assert.deepEqual(remote.reads, [["/work/src/a.py", "dev"]]);
  assert.deepEqual(remote.data["project-search.result"].target, { line: 23, character: 0 });
  const local = terminal();
  local.data["remote.folders"] = { "/repo": { machine: "dev", root: "/work" } };
  await local.click("src/a.py:8:2", { line: 8, column: 2 });
  await local.click("./AGENTS.md", { path: "/repo/AGENTS.md" });
  assert.deepEqual(local.reads, [["/work/src/a.py", "dev"], ["/repo/AGENTS.md", null]]);
});

test("the handler passes through non-files, unreadable files and layouts without a bridge", async () => {
  const { click, calls, reads, host } = terminal();
  assert.equal(await click("https://example.org", { kind: "url" }), "pass");
  assert.equal(await click("file://other/repo/a.py"), "pass");
  assert.equal(await click("file:///repo/%FF"), "pass");
  assert.equal(await click("./missing"), "pass");
  assert.deepEqual(reads, []);
  for (const result of [null, "data\0", new Error("directory")]) {
    host.readTextFile = async () => { if (result instanceof Error) throw result; return result; };
    assert.equal(await click("./a", { path: "/repo/a" }), "pass");
  }
  host.layout = () => ({ children: [] });
  host.readTextFile = async () => "";
  assert.equal(await click("./a", { path: "/repo/a" }), "pass");
  assert.deepEqual(calls, []);
});

test("a slow read cannot take focus back after the user switches tabs", async () => {
  const { click, calls, focus } = terminal();
  const result = click("./src/x.py:2", { path: "/repo/src/x.py", line: 2 });
  focus.tab = "another";
  assert.equal(await result, "handled");
  assert.deepEqual(calls, []);
});
