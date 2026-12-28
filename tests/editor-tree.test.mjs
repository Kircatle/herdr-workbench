import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom, view } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);
const git = functionsFrom(new URL("git-tree.js", folder), {}, ["GitTree", "strongerMark", "pathKey", "byName"]);
const { absolute } = functionsFrom(new URL("navigation.js", folder), {}, ["absolute"]);

function browser(list, gitCommand = () => ({ code: 1 })) {
  const { cx, settle } = events();
  let cwd, terminal;
  const files = view(new URL("main.js", folder), {
    ...git, absolute, props: () => null, checking: () => true, window: () => ({}),
    spaces: () => [{ active: true, id: "s", folder: cwd }], shared: () => null,
    focused: () => ({ pane: null, cwd, terminal }),
    TreeActions: class { reset() {} clearSelection() {} },
    exec: async (command, args, { on }) => {
      if (command === "git") return gitCommand(args);
      const names = await list(args.at(-1), on);
      if (!names) return { code: 3 };
      return { code: 0, stdout: ["0", ...names.flatMap(name => ["d", name]), "", ""].join("\0") };
    },
  });
  files.init({}, { focus_handle() {} });
  files.watch = () => {};
  const visit = (path, on = null) => {
    cwd = path;
    terminal = on ? on + "/t1" : "t1";
    files.refresh(cx);
  };
  return { files, visit, cx, settle };
}

test("root is painted before Git and recent trees are refreshed without an empty frame", async () => {
  const order = [];
  let child = "old";
  const { files, visit, cx, settle } = browser(
    path => path === "/repo" ? ["src"] : [child],
    () => { order.push("git"); return { code: 1 }; });
  cx.notify = () => order.push(files.entries.get("")?.[0]?.name);
  visit("/repo");
  await settle();
  assert.deepEqual(order.slice(0, 2), ["src", "git"]);
  files.toggle("src", cx);
  await settle();
  visit("/repo", "remote");
  assert.equal(files.entries.size, 0);
  await settle();
  child = "new";
  visit("/repo");
  assert.equal(files.entries.get("src")[0].name, "old");
  await settle();
  assert.equal(files.entries.get("src")[0].name, "new");
});

test("an old request cannot overwrite a newer visit and unavailable roots lose cached rows", async () => {
  let release, current = ["initial"];
  const { files, visit, settle } = browser(() => current);
  visit("/repo");
  await settle();
  current = new Promise(resolve => { release = resolve; });
  visit("/repo");
  current = ["updated"];
  visit("/other");
  visit("/repo");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(files.entries.get("")[0].name, "updated");
  release(["late"]);
  await settle();
  assert.equal(files.entries.get("")[0].name, "updated");
  visit("/other");
  current = null;
  visit("/repo");
  await settle();
  assert.equal(files.entries.size, 0);
  assert.match(files.error, /no longer available/);
});

test("only five inactive trees stay cached, with expansion state retained after eviction", async () => {
  const { files, visit, cx, settle } = browser(() => ["src"]);
  visit("/repo");
  await settle();
  files.toggle("src", cx);
  await settle();
  for (let i = 0; i < 6; i++) {
    visit("/other" + i);
    await settle();
  }
  visit("/other1");
  assert.ok(files.entries.has(""));
  await settle();
  visit("/repo");
  assert.equal(files.entries.size, 0);
  await settle();
  assert.ok(files.entries.has("src"));
});

test("expanded folders refresh in bounded batches and a collapsed folder stays closed", async () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  let active = 0, peak = 0;
  const { files, visit, cx, settle } = browser(async path => {
    if (path === "/repo") return names;
    peak = Math.max(peak, ++active);
    if (path === "/repo/b") files.toggle("a", cx);
    await Promise.resolve();
    active--;
    return ["child"];
  });
  visit("/repo");
  await settle();
  for (const name of names) files.folders.add(name);
  visit("/repo");
  await settle();
  assert.equal(peak, 4);
  assert.ok(!files.entries.has("a"));
  assert.equal(files.entries.get("f")[0].name, "child");
});

test("Unix listings preserve link targets, unusual names and directory links", { skip: process.platform === "win32" }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tree links ")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { directory } = functionsFrom(new URL("main.js", folder), {
    View: class {}, window: () => ({}),
    exec(command, args) {
      const result = spawnSync(command, args, { encoding: "utf8" });
      return { ...result, code: result.status };
    },
  }, ["directory"]);
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "dir"));
  symlinkSync("dir", join(root, "folder"));
  symlinkSync("gone", join(root, "broken"));
  const links = [["-flag", "one"], ["*.js", "two words"], ["имя\nс пробелом", "three\n"]];
  for (const [name, target] of links) {
    writeFileSync(join(root, target), "");
    symlinkSync(target, join(root, name));
    const result = await directory(root, null);
    const entries = new Map(result.entries.map(item => [item.name, item]));
    assert.ok(result.repo && !entries.has(".git"));
    assert.equal(entries.get("folder").dir, true);
    assert.equal(entries.get("broken").target, "");
    for (const [file, dest] of links) if (entries.has(file)) assert.equal(entries.get(file).target, join(root, dest));
    assert.ok(entries.has(name));
  }
});

function status(records, prefix = "", mount = "", limit = Infinity) {
  const tree = new git.GitTree();
  tree.addStatus(records.join("\0") + "\0", prefix, mount, limit, "/repo");
  tree.indexFolders();
  return tree;
}

test("collapsed folders inherit the highest priority change in either path order", () => {
  const records = [" M tests/check.py", "?? tests/new.py", "A  src/lib/added.js", "M  src/lib/other.js",
    " M docs/editor.md", " D src/old.js", "UU src/merge.js"];
  for (const order of [records, [...records].reverse()]) {
    const tree = status(order);
    assert.equal(tree.folders.get("tests"), "U");
    assert.equal(tree.folders.get("docs"), "M");
    assert.equal(tree.folders.get("src/lib"), "A");
    assert.equal(tree.folders.get("src"), "!");
    assert.equal(tree.files.get("src/old.js"), "D");
    assert.equal(tree.files.get("src/merge.js"), "!");
    assert.equal(tree.deleted.has("tests"), false);
  }
});

test("ignored paths are separate from changes, including in a mounted subtree", () => {
  const tree = status(["!! sub/cache/", "!! sub/logs/out", "?? sub/a/b", " M outside"], "sub/", "project", 2);
  assert.deepEqual([...tree.ignored], ["project/cache", "project/logs/out"]);
  assert.deepEqual(Object.fromEntries(tree.folders), { "project/a": "U", project: "U" });
  assert.equal(tree.targetFiles.get("/repo/outside"), "M");
  assert.equal(tree.targetFiles.has("/repo/sub/logs/out"), false);
  assert.ok(!tree.limited);
  assert.ok(status(["!! cache/"], "cache/nested/").ignored.has(""));
});

test("missing conflicts and deletions retain their rows, recreated files lose the deletion", () => {
  const tree = status(["DD gone/a", "AA gone/b", "UD gone/c", " D old/file", "D  back", "?? back"]);
  assert.equal(tree.files.get("back"), "M");
  assert.equal(tree.deleted.get("").has("back"), false);
  assert.equal(tree.folders.get("old"), "D");
  assert.equal(tree.children("old", [])[0].ghost, true);
  for (const path of ["gone/a", "gone/b", "gone/c"]) assert.equal(tree.files.get(path), "!");
  assert.equal(tree.children("gone", [{ name: "b" }]).length, 3);
});

test("Files colors names and right-hand indicators together, including drafts and ignored children", () => {
  function element() {
    const node = new Proxy({ children: [] }, { get(target, key) {
      if (key === "children" || key === "style") return target[key];
      return (value, fn) => {
        if (key === "when") { if (value) fn(node); }
        else if (key === "child") target.children.push(value);
        else (target.style ??= {})[key] = value;
        return node;
      };
    } });
    return node;
  }
  const docs = { draft: { on: null, unsaved: { path: "/repo/src/draft", kind: "M" } } };
  const files = view(new URL("main.js", folder), {
    ...git, absolute, div: element, h_flex: element, image: element, svg: element, projectIcon() {},
    ...functionsFrom(new URL("tree-status.js", folder), { div: element, h_flex: element }, ["treeStatus"]),
    panes: () => [{ pane: "draft" }], shared: () => docs,
  });
  Object.assign(files, {
    root: "/repo", on: null, actions: { anchor: row => row },
    gitTree: status(["?? tests/fresh", " M tests/changed", "A  tests/staged", "!! cache/", "UU conflict"]),
    folders: new Set(["tests", "cache"]),
    entries: new Map([
      ["", [{ name: "src", dir: true }, { name: "tests", dir: true }, { name: "cache", dir: true }, { name: "conflict" }]],
      ["tests", [{ name: "fresh" }, { name: "staged" }, { name: "changed" }, { name: "clean" }]],
      ["cache", [{ name: "ignored" }]],
    ]),
  });
  const theme = { ansi1: "red", ansi2: "green", ansi3: "amber", muted: "gray" };
  const rows = files.rows("", 0, [], theme, true, files.unsavedEntries());
  function decoration(name) {
    const [, , label, badge] = rows.find(row => row.style.id === "file-" + name).children;
    const icon = badge?.children[0];
    return [label.style.text_color, icon?.style.bg ?? icon?.style.text_color, icon?.children[0]];
  }
  assert.deepEqual(decoration("tests"), ["#73c991", "#73c991", undefined]);
  assert.deepEqual(decoration("tests/fresh"), ["#73c991", "#73c991", "U"]);
  assert.deepEqual(decoration("tests/staged"), ["green", "green", "A"]);
  assert.deepEqual(decoration("tests/changed"), ["amber", "amber", "M"]);
  assert.deepEqual(decoration("tests/clean"), [undefined, undefined, undefined]);
  assert.deepEqual(decoration("src"), ["amber", "amber", undefined]);
  assert.deepEqual(decoration("conflict"), ["red", "red", "!"]);
  assert.deepEqual(decoration("cache"), ["gray", undefined, undefined]);
  assert.deepEqual(decoration("cache/ignored"), ["gray", undefined, undefined]);
});
