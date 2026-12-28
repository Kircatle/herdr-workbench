import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view } from "./mod-view.mjs";

const mod = new URL("../packages/editor/mods/openspec-reader/main.js", import.meta.url);
const data = functionsFrom(new URL("./data.js", mod), {}, ["parseScan", "docsOf", "matches", "SCAN", "NO_OPENSPEC"]);

test("OpenSpec uses the editor's host, a mapped project, or the focused terminal", () => {
  const pane = { pane: "p", mod: "files-code" };
  const documents = { p: { root: "/file", on: "build" } };
  const folders = { "/local/app": { root: "/srv/app", machine: "server" } };
  const { location } = functionsFrom(mod, {
    View: class {},
    focused: () => ({ pane: "p", cwd: null }),
    panes: () => [pane],
    spaces: () => [{ active: true, folder: "/local/app", machine: null }],
    shared: key => ({ "files-code.documents": documents, "remote.folders": folders })[key],
  }, ["location"]);
  assert.deepEqual({ ...location() }, { folder: "/file", machine: "build" });
  Object.assign(pane, { mod: null, cwd: "/local/app/src" });
  assert.deepEqual({ ...location() }, { folder: "/srv/app", machine: "server" });
  pane.cwd = "/local/apple";
  assert.deepEqual({ ...location() }, { folder: "/local/apple", machine: null });
});

test("expanding an archived task keeps its repository, entry and document on the first scan", async () => {
  const pinned = { folder: "/repo", machine: "build" };
  const props = { pinned, tab: "archived", entry: "2026-01-01-a", doc: "tasks" };
  const input = { new: () => ({ set_auto_grow() {}, on() {} }) };
  const reads = [];
  const reader = view(mod, {
    ...data, checking: () => false, props: () => props, TextareaState: input, InputState: input,
    spaces: () => [{ active: true, tabs: [{ id: "tab", active: true }] }],
    panes: () => [{ tab: "tab", mod: "openspec-reader" }],
    nextCommand: () => new Promise(() => {}),
    exec: async (cmd, args, options) => {
      assert.equal(cmd, "sh");
      assert.equal(options.on, "build");
      assert.deepEqual([...args.slice(-2)], ["/repo", "1"]);
      return { code: 0, stdout: "R\t/repo\nC\tarchived\t2026-02-02-b\t1\t1\tp\nC\tarchived\t2026-01-01-a\t1\t2\tpt\n" };
    },
    readTextFile: async (path, { on }) => { reads.push([path, on]); return "- [ ] Test"; },
  });
  const cx = { timer: { every() {} }, notify() {}, spawn(fn) { fn(cx); } };
  reader.init({}, cx);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reader.state, "ready", reader.error);
  assert.deepEqual(reads, [["/repo/openspec/changes/archive/2026-01-01-a/tasks.md", "build"]]);
});

test("returning to tabs releases the local watch and stops OpenSpec scans", async () => {
  let cancelled = 0;
  const reader = view(mod, {
    layout: () => ({ id: "work-center", active: "main" }),
    watchFolder() {
      let cancel;
      const pending = new Promise(resolve => { cancel = () => { cancelled++; resolve([]); }; });
      return Object.assign(pending, { cancel });
    },
  });
  reader.machine = null;
  let watch;
  const cx = { spawn(fn) { watch = fn(); } };
  reader.watch("/repo", cx);
  reader.tick(cx);
  await watch;
  assert.equal(cancelled, 1);
  assert.equal(reader.watching, null);
  assert.equal(reader.scanned, 0);
});

test("the OpenSpec toggle changes only the center, independent of the Files panel", () => {
  const tabs = new URL("../code-tabs/main.js", mod);
  const center = { id: "work-center", active: "main", children: [{ id: "main" }, { id: "openspec-reader" }] };
  const calls = [];
  const { toggleReader } = functionsFrom(tabs, {
    View: class {},
    layout: () => ({ children: [{ id: "panel", hidden: true }, center] }),
    run(name, args) {
      calls.push([name, args.stack, args.child]);
      center.active = args.child;
    },
  }, ["toggleReader"]);
  toggleReader();
  toggleReader();
  assert.deepEqual(calls, [
    ["layout.select", "work-center", "openspec-reader"],
    ["layout.select", "work-center", "main"],
  ]);
});

test("Open file returns to the editor and reuses the existing navigation command on the project host", () => {
  const calls = [];
  const reader = view(mod, {
    ...data,
    layout: () => ({ id: "search-editor" }),
    spaces: () => [{ id: "demo", active: true }],
    run: (name, args) => calls.push([name, args?.stack, args?.child]),
    setShared: (key, { space, doc, target }) => calls.push([key, space, { ...doc }, { ...target }]),
  });
  Object.assign(reader, {
    center: true, machine: "remote", tab: "active", at: 0, doc: "tasks",
    data: data.parseScan("R\t/project\nC\tactive\tdelivery\t1\t2\tpt\n"),
  });
  reader.openFile();
  assert.deepEqual(calls, [
    ["layout.select", "work-center", "main"],
    ["project-search.result", "demo", {
      root: "/project", file: "openspec/changes/delivery/tasks.md", on: "remote",
    }, { line: 0, character: 0 }],
    ["files-code.search-result", undefined, undefined],
  ]);
});

test("a new change cannot displace the selected document when returning from an editor", async () => {
  let folder = "/repo/src", filter = "";
  const input = { new: () => ({ set_auto_grow() {}, on() {}, value: () => filter, set_value(v) { filter = v; } }) };
  const reader = view(mod, {
    ...data, AgentLauncher: class { cancel() {} }, checking: () => false, props: () => ({ center: true }), TextareaState: input, InputState: input,
    ScrollHandle: { new() {} }, layout: () => ({ id: "work-center", active: "openspec-reader" }),
    focused: () => ({ cwd: folder }), spaces: () => [{ active: true, machine: "remote" }],
    nextCommand: () => new Promise(() => {}),
    exec: async () => ({ code: 0, stdout: "R\t/repo\n" +
      (folder === "/repo" ? "C\tactive\ta-new\t0\t1\tpt\n" : "") + "C\tactive\tz-old\t0\t1\tpt\n" }),
    readTextFile: async () => "- [ ] Test",
  });
  const cx = { focus_handle: () => ({ focus() {} }), timer: { every() {} }, notify() {}, spawn(fn) { fn(cx); } };
  reader.init({}, cx);
  await new Promise(resolve => setImmediate(resolve));
  reader.doc = "tasks";
  folder = "/repo";
  reader.tick(cx);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reader.currentDoc().path, "/repo/openspec/changes/z-old/tasks.md");
  assert.equal(reader.at, 1);
  reader.doc = "proposal";
  folder = "/repo/src";
  reader.tick(cx);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reader.currentDoc().path, "/repo/openspec/changes/z-old/proposal.md");
});
