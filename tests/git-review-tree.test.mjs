import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/editor/mods/files-code/", import.meta.url);
const mod = name => new URL(name + ".js", dir);

function setup() {
  const { cx, settle } = events();
  const context = { space: "s", on: "box", cwd: "/checkout" };
  const files = [
    { filename: "src/edit.js", status: "modified", patch: "private" },
    { filename: "src/new.js", status: "added" },
    { filename: "removed/old.js", status: "removed" },
    { filename: "docs/new.txt", status: "renamed", previous_filename: "docs/old.txt" },
  ];
  const paths = new Map(files.map(f => [f.filename, f]));
  const folders = [], commands = [], scrolls = [], buttons = new Map();
  const session = {
    context, id: "snapshot", files, prefix: "PR", number: 9, repo: "team/test", head: "topic",
    fileAt: path => paths.get(path),
    async folder(path) {
      folders.push(path);
      const names = { "": ["src/", "docs/", "README"], src: ["edit.js", "new.js", "same.js"], docs: ["new.txt"] };
      return names[path].map(item => {
        const name = item.replace(/\/$/, ""), dir = name !== item;
        const filename = path ? path + "/" + name : name;
        if (!dir && !paths.has(filename)) paths.set(filename, { filename, status: "unchanged" });
        return { name, dir };
      });
    },
  };
  const api = {
    selected: true, latest: ctx => (ctx.cwd === context.cwd || ctx.cwd === session.worktree) && ctx.on === context.on ? session : undefined,
    current: ctx => api.selected && api.latest(ctx),
    activate: () => { api.selected = true; }, leave: () => { api.selected = false; },
  };
  const globalThis = { [Symbol.for("herdr.git-reviews")]: api };
  let hit, press, drawn;
  function element() {
    let id;
    const el = new Proxy({
      nodes: [], style: {},
      child(item) { this.nodes.push(item); return el; },
      tooltip(label) { this.style.tip = label; return el; },
      text_color(color) { this.style.color = color; return el; },
      bg(color) { this.style.background = color; return el; },
      line_through() { this.style.strike = true; return el; },
      size(px) { this.style.size = px; return el; },
      id(key) { id = key; return el; },
      when(cond, fn) { return cond ? fn(el) : el; },
      on_click(fn) { buttons.set(id, () => fn({}, cx)); return el; },
      on_mouse_down(_, fn) { press = fn; return el; },
      on_item_click(fn) { hit = fn; return el; },
    }, { get: (o, k) => o[k] ?? (() => el) });
    return el;
  }
  const host = {
    globalThis, div: element, h_flex: element, v_flex: element, image: element, projectIcon: () => "",
    svg(path) { const icon = element(); icon.style.path = path; return icon; },
    Scrollbar: { vertical: element }, v_virtual_list: (_, count, height, key, render) => {
      drawn = render({ start: 0, end: count });
      assert.equal(drawn.length, count);
      return element();
    },
    ...functionsFrom(mod("git-tree"), {}, ["byName", "pathKey", "strongerMark"]),
    ...functionsFrom(mod("tree-status"), { div: element, h_flex: element }, ["treeStatus"]),
    ...functionsFrom(mod("split-diff"), {}, ["revision"]),
  };
  Object.assign(host, functionsFrom(mod("source-control"), { ...host },
    ["reviewFile", "reviewDocument", "reviewModes", "worktreeModes", "reviewCount"]));
  const { ReviewTree } = functionsFrom(mod("review-tree"), { ...host }, ["ReviewTree"]);
  const doc = { root: "/checkout", on: "box", file: "src/edit.js", diff: { kind: "review", commit: "snapshot" } };
  const space = { ...context, machine: "box", folder: context.cwd, active: true, id: "s", tabs: [] };
  const { Files, showReviewTree } = functionsFrom(mod("main"), {
    ...host, ReviewTree, View: class {}, absolute: (root, file) => root + "/" + file,
    checking: () => false, settings: () => ({ dark: true }), theme: () => ({}),
    shared: key => key === "files-code.documents" ? { p: doc } : undefined,
    focused: () => ({ pane: "p", space: "s" }), spaces: () => [space],
    panes: () => [{ pane: "p", tab: "tab", mod: "files-code" }],
    home: () => "/home", localStorage: { getItem() {} }, run: (command, args) => commands.push([command, structuredClone(args)]),
  }, ["Files", "showReviewTree"]);
  const view = new Files();
  Object.assign(view, { context, reviewScroll: { scroll_to_item: i => scrolls.push(i) },
    actions: { reset() {}, clearSelection() {} } });
  const render = () => view.reviewPanel(session, cx, { ansi1: "red", ansi2: "green", ansi3: "amber", accent: "blue" }, true);
  const comments = path => {
    const index = view.reviewTree.rows.findIndex(item => item.path === path);
    const badge = drawn[index].nodes.find(node => node.style.tip?.includes("published comment"));
    return badge && [badge.nodes[0].style.path, badge.nodes[1], badge.style.tip];
  };
  const decoration = path => {
    const index = view.reviewTree.rows.findIndex(item => item.path === path);
    const [, , label, badge] = drawn[index].nodes;
    const icon = badge?.style.tip ? undefined : badge?.nodes[0];
    return [label.style.color, icon?.style.background ?? icon?.style.color, icon?.nodes[0] ?? icon?.style.size, !!label.style.strike];
  };
  const click = path => {
    render();
    const index = view.reviewTree.rows.findIndex(item => item.path === path);
    assert.ok(index >= 0, path);
    press({ click_count: 1 });
    hit(String(index), cx);
  };
  return { view, doc, commands, folders, buttons, api, render, click, session, settle, scrolls, cx, showReviewTree,
    decoration, comments };
}

test("Files draws published counts on files without replacing Git marks or rebuilding cached folders", async () => {
  const { view, session, render, settle, click, decoration, comments, folders, scrolls } = setup();
  render();
  await settle();
  click("removed");
  click("docs");
  await settle();
  render();
  const rows = view.reviewTree.rows, before = [...folders], moves = [...scrolls];
  assert.equal(comments("src/edit.js"), undefined);
  const counted = [];
  const counts = new Map([["src/edit.js", 3], ["src/same.js", 1], ["removed/old.js", 2], ["docs/new.txt", 7]]);
  session.comments = { count(path) { counted.push(path); return counts.get(path) ?? 0; } };
  render();
  const icon = "mods/files-code/comment.svg";
  assert.deepEqual(comments("src/edit.js"), [icon, "3", "3 published comments"]);
  assert.deepEqual(comments("src/same.js"), [icon, "1", "1 published comment"]);
  assert.deepEqual(comments("removed/old.js"), [icon, "2", "2 published comments"]);
  assert.deepEqual(comments("docs/new.txt"), [icon, "7", "7 published comments"]);
  assert.equal(comments("src/new.js"), undefined);
  assert.equal(comments("src"), undefined);
  assert.ok(!counted.includes("src") && !counted.includes("docs/old.txt"));
  assert.deepEqual(decoration("src/edit.js"), ["amber", "amber", "M", false]);
  assert.deepEqual(decoration("removed/old.js"), ["red", "red", "D", true]);
  assert.deepEqual(decoration("docs/new.txt"), ["amber", "amber", "R", false]);
  session.comments = { count: path => path === "src/new.js" ? 5 : 0 };
  render();
  assert.equal(comments("src/edit.js"), undefined);
  assert.deepEqual(comments("src/new.js"), [icon, "5", "5 published comments"]);
  assert.equal(view.reviewTree.rows, rows);
  assert.deepEqual(folders, before);
  assert.deepEqual(scrolls, moves);
});

test("PR names, dots and letters use ordinary Git colors even in collapsed and mixed folders", async () => {
  for (const reverse of [false, true]) {
    const { session, render, click, settle, decoration } = setup();
    session.files.push(
      { filename: "src/lib/old.js", status: "deleted" },
      { filename: "src/lib/new.js", status: "added" },
      { filename: "src/added/specs/proposal.md", status: "added" },
      { filename: "src/added/config.json", status: "modified" },
      { filename: "src/edited/item.txt", status: "modified" },
    );
    if (reverse) session.files.reverse();
    render();
    assert.deepEqual(decoration("removed"), ["red", "red", 6, false], "listing is still pending");
    await settle();
    render();
    assert.deepEqual(decoration("src"), ["red", "red", 6, false], "the parent still exists");
    assert.deepEqual(decoration("removed"), ["red", "red", 6, true]);
    assert.deepEqual(decoration("src/added"), ["green", "green", 6, false]);
    assert.deepEqual(decoration("src/edited"), ["amber", "amber", 6, false]);
    assert.deepEqual(decoration("docs"), ["amber", "amber", 6, false]);
    assert.deepEqual(decoration("src/new.js"), ["green", "green", "A", false]);
    assert.deepEqual(decoration("src/edit.js"), ["amber", "amber", "M", false]);
    assert.deepEqual(decoration("src/same.js"), [undefined, undefined, undefined, false]);
    click("removed");
    click("docs");
    await settle();
    render();
    assert.deepEqual(decoration("removed/old.js"), ["red", "red", "D", true]);
    assert.deepEqual(decoration("docs/new.txt"), ["amber", "amber", "R", false]);
  }
});

test("An editable PR defaults to the review tree, including deletions, and offers the working tree separately", async () => {
  const { view, doc, session, api, click, commands, buttons, settle, cx, showReviewTree } = setup();
  Object.assign(session, { worktree: "/pr", branch: "herdr/pr-9" });
  api.mode = () => api.selected && session;
  view.render(cx);
  await settle();
  assert.ok(view.reviewTree);
  assert.ok(buttons.has("files-search"));
  assert.ok(!buttons.has("sc-local"));
  click("src/new.js");
  click("removed");
  click("removed/old.js");
  assert.deepEqual(commands.map(([, { props }]) => [props.root, props.diff.full, props.diff.entry.status]),
    [["/checkout", true, "A"], ["/checkout", true, "D"]]);
  doc.root = session.worktree;
  doc.diff = null;
  view.render(cx);
  assert.equal(view.reviewTree.selected, doc.file);
  buttons.get("sc-worktree")();
  assert.equal(showReviewTree(session), false);
  assert.equal(showReviewTree({ ...session, id: "other" }), true);
  view.fileModes(session, true, {});
  const selectPR = buttons.get("sc-review");
  api.selected = false;
  selectPR();
  assert.equal(showReviewTree(session), false);
  api.selected = true;
  selectPR();
  assert.equal(showReviewTree(session), true);
  assert.equal(commands.length, 2);
});

test("The editable worktree environment stays separate from the review's file and comment index", async () => {
  const { render, session, view, buttons, commands, settle } = setup();
  let opened = 0;
  Object.assign(session, { worktree: "/pr", env: "available", openEnv() { opened++; } });
  render();
  await settle();
  buttons.get("review-dotenv")();
  session.env = "ready";
  render();
  const edit = buttons.get("review-dotenv");
  edit();
  assert.equal(session.fileAt(".env"), undefined);
  assert.deepEqual(commands, []);
  view.reviewTree.close();
  edit();
  assert.equal(opened, 2);
});

test("Files shows the selected historical tree without exposing worktree edits or published comments", async () => {
  const { render, click, session, buttons, commands, settle, showReviewTree } = setup();
  Object.assign(session, { worktree: "/pr", branch: "review", env: "ready", comments: { count: assert.fail },
    comparison: { kind: "commit", label: "Commit 11111111" } });
  render();
  await settle();
  assert.ok(!buttons.has("review-dotenv") && !buttons.has("files-search"));
  click("src/edit.js");
  assert.equal(commands[0][1].props.diff.full, true);
  assert.equal(commands[0][1].props.diff.commit, session.id);
  buttons.get("sc-worktree")();
  assert.equal(showReviewTree(session), false);
});

test("Files reveals the selected PR path, keeps removed paths and lazy-loads unchanged siblings", async () => {
  const { view, commands, folders, render, click, settle, scrolls } = setup();
  render();
  await settle();
  const tree = view.reviewTree;
  assert.deepEqual(folders, ["", "src"]);
  assert.equal(tree.rows[scrolls.at(-1)].path, "src/edit.js");
  const mark = path => tree.rows.find(row => row.path === path).mark;
  assert.equal(mark("src/edit.js"), "M");
  assert.equal(mark("src/new.js"), "A");
  assert.equal(mark("src/same.js"), undefined);
  click("removed");
  assert.equal(mark("removed/old.js"), "D");
  assert.deepEqual(folders, ["", "src"], "no lookup of a removed folder in head");
  click("docs");
  await settle();
  assert.equal(mark("docs/new.txt"), "R");
  click("src/same.js");
  click("removed/old.js");
  assert.deepEqual(commands.map(([cmd, arg]) => [cmd, arg.props.file, arg.props.diff.full, arg.props.diff.commit]), [
    ["tab.new", "src/same.js", true, "snapshot"], ["tab.new", "removed/old.js", true, "snapshot"],
  ]);
  assert.doesNotMatch(JSON.stringify(commands), /private|patch/);
  assert.equal(commands[0][1].props.diff.entry.status, "");
  click("src");
  render();
  assert.ok(!tree.rows.some(row => row.path === "src/edit.js"));
  click("src");
  assert.deepEqual(folders, ["", "src", "docs"]);
});

test("Files keeps changed paths accessible on Git failure and ignores old clicks after leaving the review", async () => {
  const { view, api, commands, buttons, session, render, click, settle } = setup();
  const folder = session.folder;
  session.folder = async () => { throw new Error("Refresh"); };
  render();
  await settle();
  assert.equal(view.reviewTree.failed, "Refresh");
  click("src/edit.js");
  assert.equal(commands[0][1].props.file, "src/edit.js");
  session.folder = folder;
  buttons.get("review-retry")();
  await settle();
  assert.equal(view.reviewTree.failed, null);
  buttons.get("sc-local")();
  assert.equal(api.selected, false);
  click("src/same.js");
  assert.equal(commands.length, 1);
});

test("Closing a tree discards a late folder result", async () => {
  const { view, session, render, settle } = setup();
  let finish;
  session.folder = () => new Promise(resolve => { finish = resolve; });
  render();
  const tree = view.reviewTree;
  tree.close();
  finish([{ name: "late.js", dir: false }]);
  await settle();
  assert.ok(!tree.rows.some(row => row.path === "late.js"));
});

test("A new revision in the same session rebuilds Files, preserves open folders and rejects old folder reads", async () => {
  const { view, render, click, session, settle, commands } = setup();
  let finish;
  const folder = session.folder;
  session.folder = path => path === "docs" ? new Promise(resolve => { finish = resolve; }) : folder(path);
  render();
  await settle();
  click("docs");
  const old = view.reviewTree;
  session.version = 1;
  session.files = [{ filename: "docs/updated.txt", status: "modified" }];
  session.folder = path => path === "docs" ? [] : folder(path);
  finish([{ name: "stale.txt", dir: false }]);
  await settle();
  assert.ok(!old.rows.some(item => item.path === "docs/stale.txt"));
  render();
  await settle();
  const fresh = view.reviewTree;
  assert.notEqual(fresh, old);
  assert.equal(old.closed, true);
  assert.equal(fresh.selected, "src/edit.js");
  assert.ok(fresh.rows.some(item => item.path === "docs/updated.txt" && item.mark === "M"));
  assert.ok(!fresh.rows.some(item => item.path === "removed/old.js"));
  click("docs/updated.txt");
  assert.equal(commands[0][1].props.file, "docs/updated.txt");
  assert.equal(commands[0][1].props.diff.commit, session.id);
});

test("Returning to a file outside all changed folders reveals it from the commit tree", async () => {
  const { doc, session, view, render, settle, scrolls } = setup();
  session.files = session.files.filter(file => !file.filename.startsWith("src/"));
  doc.file = "src/same.js";
  render();
  await settle();
  const rows = view.reviewTree.rows;
  assert.equal(rows[scrolls.at(-1)].path, "src/same.js");
});
