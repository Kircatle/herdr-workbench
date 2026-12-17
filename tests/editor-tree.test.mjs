import { test } from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);
const git = functionsFrom(new URL("git-tree.js", folder), {}, ["GitTree", "strongerMark", "pathKey"]);
const { absolute } = functionsFrom(new URL("navigation.js", folder), {}, ["absolute"]);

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
