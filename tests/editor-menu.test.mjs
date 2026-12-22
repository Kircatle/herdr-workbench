import { test } from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom, view } from "./mod-view.mjs";

const mod = name => new URL("../packages/editor/mods/files-code/" + name, import.meta.url);
const { GitTree } = functionsFrom(mod("git-tree.js"), {}, ["GitTree"]);
const { absolute } = functionsFrom(mod("navigation.js"), {}, ["absolute"]);

function fixture(on = null) {
  const { cx, settle } = events();
  const log = [], writes = [], focus = { space: "s", pane: "p", cwd: "/local" };
  const context = { cwd: "/project/sub", on };
  const host = {
    absolute, window: () => ({ platform: "macos" }), focused: () => focus,
    notify: item => log.push(item), appHome: () => "/profile", readTextFile: () => "helper code",
    exec: async (program, args, options) => {
      log.push({ program, args, options });
      return { code: 0, stdout: JSON.stringify("a copy") };
    },
    ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
    setShared: (key, data) => log.push({ key, data }), run: cmd => log.push(cmd),
    external: { load: async () => ({}), choices: () => [{ id: "reveal", label: "Reveal in Finder" }], isReveal: () => true },
    desktop: {
      canShare: host => !host, canTrash: host => !host, trashName: () => "Trash",
      hasLocalCopy: async filename => filename.endsWith("/a"),
      copyFiles: files => writes.push(Array.from(files)), trash: path => writes.push(path),
      clipboardFiles: () => ["/outside/a", "/outside/b"],
    },
    history: async (repo, file) => [{ id: "123456789", title: file }],
  };
  const { TreeMenu, menuRows } = functionsFrom(mod("tree-menu.js"), host, ["TreeMenu", "menuRows"]);
  const { TreeActions } = functionsFrom(mod("tree-actions.js"), { ...host, TreeMenu }, ["TreeActions"]);
  const panel = view(mod("main.js"), host);
  Object.assign(panel, {
    root: context.cwd, on, context, handle: { focus() {} }, current: c => c === panel.context,
    visiblePaths: ["src", "src/x", "src/y", "a", "b"], gitTree: new GitTree(),
    treeChanged: (form, next) => log.push({ action: form.action, next }), checkTreeChange() {},
  });
  panel.gitTree.addStatus("MM sub/a\0?? sub/b\0 D sub/old\0!! sub/cache/\0", "sub/", "", 500, "/project");
  const actions = panel.actions = new TreeActions(panel, doc => log.push(doc));
  cx.write_to_clipboard = value => writes.push(value);
  cx.stop_propagation = () => {};
  const rows = () => menuRows(actions.menu);
  const choose = id => actions.menu.choose(rows().find(row => row.id === id), cx);
  async function open(path, dir = false, ghost = false) {
    actions.openMenu(path, dir, cx, ghost);
    await settle();
    return Array.from(rows(), row => row.id).filter(Boolean);
  }
  return { panel, actions, log, writes, cx, rows, choose, open, settle };
}

test("root, file, folder and deleted entries offer only applicable actions", async () => {
  const { open, rows } = fixture();
  assert.deepEqual(await open("", true), ["file", "folder", "find", "paste", "add", "copyPath", "app"]);
  assert.equal(rows().at(-1).target.path, "/project");
  assert.ok((await open("src", true)).includes("find"));
  assert.equal(rows().find(r => r.id === "paste").label, "Paste in “src”");
  assert.ok((await open("a")).includes("history"));
  assert.equal(rows().find(r => r.id === "paste").label, "Paste in “sub”");
  assert.deepEqual(Array.from(rows().filter(r => r.app), r => r.target.path), ["/project/sub/a", "/project"]);
  assert.ok(!(await open("b")).includes("history"));
  assert.ok(!(await open("cache/file")).includes("history"));
  assert.deepEqual(await open("old", false, true), ["diff", "history", "copyPath", "relative", "app"]);
});

test("remote changes stay on their host, even with an identically named local file", async () => {
  const { open, log, rows, choose, settle, writes } = fixture("ssh");
  const ids = await open("a");
  assert.ok(!ids.some(id => ["copy", "paste", "add"].includes(id)));
  assert.equal(rows().find(r => r.id === "delete").label, "Delete Permanently…");
  assert.deepEqual(Array.from(rows().filter(r => r.app), r => r.app), ["default", "reveal"]);
  choose("duplicate");
  await settle();
  assert.deepEqual(Array.from(log[0].args), ["-IBc", "helper code", "duplicate", "a"]);
  assert.equal(log[0].options.on, "ssh");
  assert.equal(log[1].next, "a copy");
  assert.ok(!(await open("src/x")).includes("app"));
  choose("relative");
  await open("src/x");
  choose("copyPath");
  assert.deepEqual(writes, ["src/x", "/project/sub/src/x"]);
  await open("src", true);
  choose("find");
  const { key, data } = log.at(-2);
  assert.equal(key, "project-search.ask");
  assert.equal(data.folder, "/project/sub/src");
  assert.equal(data.on, "ssh");
  assert.deepEqual({ ...data.tree }, { cwd: "/project/sub", on: "ssh", space: "s", pane: "p", from: "/local" });
  assert.equal(log.at(-1), "project-search.open");
});

test("diff and file history use the checkout path and the existing comparison tab format", async () => {
  const { open, choose, actions, cx, settle, log, panel } = fixture("ssh");
  await open("a");
  actions.key({ key: "down" }, cx);
  actions.key({ key: "enter" }, cx);
  const diff = log.at(-1);
  assert.deepEqual([diff.root, diff.file, diff.on, diff.diff.kind, diff.diff.cwd], ["/project", "sub/a", "ssh", "working", "/project/sub"]);
  panel.gitTree.addStatus("M  x\0", "", "src", 500, "/project/sub/src");
  await open("src/x");
  choose("diff");
  assert.equal(log.at(-1).diff.kind, "staged");
  await open("src/x");
  choose("history");
  await settle();
  choose("commit");
  const commit = log.at(-1);
  assert.deepEqual([commit.root, commit.file, commit.diff.kind, commit.diff.commit], ["/project/sub/src", "x", "history", "123456789"]);
});

test("range and toggle selection copy visible paths in order and operate on outermost entries", async () => {
  const { actions, open, cx, choose, settle, writes, panel } = fixture();
  assert.ok(actions.select("src", { platform: true }, cx));
  actions.select("src/y", { shift: true }, cx);
  actions.select("a", { platform: true }, cx);
  assert.deepEqual(await open("src/x"), ["copy", "copyPath", "relative", "delete"]);
  choose("relative");
  await open("a");
  choose("copy");
  await settle();
  assert.deepEqual(writes, ["src\nsrc/x\nsrc/y\na", ["/project/sub/src", "/project/sub/a"]]);
  await open("a");
  choose("delete");
  assert.equal(actions.form.trash, "Trash");
  panel.checkTreeChange = ({ path }) => { if (path === "a") throw new Error("unsaved draft"); };
  actions.submit(actions.form, cx);
  await settle();
  assert.equal(actions.form.error, "unsaved draft");
  assert.equal(writes.length, 2);
  panel.checkTreeChange = () => {};
  actions.submit(actions.form, cx);
  await settle();
  assert.deepEqual(writes.slice(2), ["/project/sub/src", "/project/sub/a"]);
  assert.equal(actions.selection.size, 0);
});

test("paste uses the folder clicked and stale menus cannot act in another project", async () => {
  const { open, choose, settle, log, panel, writes } = fixture();
  await open("src", true);
  choose("paste");
  await settle();
  const copies = log.filter(r => r.program === "python3");
  assert.deepEqual(copies.map(r => [r.options.cwd, ...r.args.slice(-2)]),
    [["/project/sub/src", "add", "/outside/a"], ["/project/sub/src", "add", "/outside/b"]]);
  await open("b");
  panel.context = { cwd: "/another" };
  choose("copyPath");
  assert.deepEqual(writes, []);
});

test("desktop operations reject remote targets and recheck a local counterpart before opening", async () => {
  const calls = [];
  let exists = true;
  const { trash, copyFiles, clipboardFiles, openApp, hasLocalCopy } = functionsFrom(mod("tree-desktop.js"), {
    window: () => ({ platform: "macos" }),
    exec: async (command, args) => {
      calls.push([command, ...args]);
      return { code: exists ? 0 : 1 };
    },
    external: { open: async id => { calls.push([id]); return {}; } },
  }, ["trash", "copyFiles", "clipboardFiles", "openApp", "hasLocalCopy"]);
  const path = "/foo/it's a file";
  await assert.rejects(trash(path, "ssh"), /local/);
  await assert.rejects(copyFiles([path], "ssh"), /local/);
  await assert.rejects(clipboardFiles("ssh"), /local/);
  await assert.rejects(openApp("default", { path, on: "ssh" }), /local/);
  assert.equal(await hasLocalCopy("/foo/../file"), false);
  assert.deepEqual(calls, []);
  assert.ok(await hasLocalCopy(path));
  exists = false;
  await assert.rejects(openApp("default", { path, localCopy: true }), /unavailable/);
  assert.deepEqual(calls, [["/bin/test", "-f", path], ["/bin/test", "-f", path]]);
});
