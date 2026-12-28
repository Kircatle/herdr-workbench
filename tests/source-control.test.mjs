import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/files-code/", import.meta.url);
const { parsePatch, wrapRows } = functionsFrom(new URL("split-diff.js", folder), {}, ["parsePatch", "wrapRows"]);
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-changes-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", HOME: root };
  const repo = { root, on: null };
  function exec(cmd, args, { cwd, on }) {
    assert.equal(on, null);
    assert.ok(cwd === root || cwd.startsWith(root + "/"));
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    return { ...result, code: result.status };
  }
  const git = (...args) => {
    const r = exec("git", args, { cwd: root, on: null });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const write = (file, text) => writeFileSync(join(root, file), text);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Tester");
  git("config", "user.email", "test@example.invalid");
  const host = {
    exec,
    withInput: (text, action) => action(text),
    helperCall: ([op, input, machine, cwd, timeout, ...args]) => {
      assert.equal(op, "analyze");
      assert.equal(machine, "");
      assert.equal(cwd, root);
      const r = spawnSync("python3", args, { cwd, input, env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    },
  };
  const api = functionsFrom(new URL("source-git.js", folder), host,
    ["repositories", "status", "patch", "changeIndex", "commitChanges", "commitFiles", "history", "discard", "applyChange"]);
  return { ...api, repo, git, write };
}

function expectCounts(files, path, add, del) {
  const file = files.find(f => f.path === path);
  assert.ok(file, `Missing file ${path}`);
  assert.deepEqual([file.add, file.del], [add, del], path);
  if (add === null) assert.equal(file.binary, true, path);
}

test("tree history is scoped to one literal path and opens its commit patch", async t => {
  const { repo, git, write, history, patch } = fixture(t);
  const path = "a[1].txt";
  write(path, "one\n");
  git("add", "--all");
  git("commit", "-qm", "first");
  write("a1.txt", "two\n");
  git("add", "--all");
  git("commit", "-qm", "unrelated");
  const entries = await history({ ...repo, head: "HEAD" }, path);
  assert.deepEqual(Array.from(entries, e => e.title), ["first"]);
  assert.match(await patch(repo, "history", { path }, entries[0].id), /\+one/);
});

test("line counts follow each comparison, including deletions and earlier commits", async t => {
  const { repo, git, write, status, commitFiles } = fixture(t);
  const path = "changes in файл.txt";
  write(path, "top\nold\nend\n");
  write("removed", "one\ntwo");
  git("add", ".");
  git("commit", "-qm", "Initial");
  write(path, "top\nfirst\nsecond\nend\n");
  git("add", path);
  write(path, "top\nfirst\n");
  rmSync(join(repo.root, "removed"));
  const { working, staged } = await status(repo);
  expectCounts(staged, path, 2, 1);
  expectCounts(working, path, 0, 2);
  expectCounts(working, "removed", 0, 2);

  git("commit", "-qm", "Staged version");
  const head = git("rev-parse", "HEAD").trim();
  const root = git("rev-parse", "HEAD^").trim();
  expectCounts(await commitFiles(repo, head), path, 2, 1);
  const original = await commitFiles(repo, root);
  expectCounts(original, path, 3, 0);
  expectCounts(original, "removed", 2, 0);
});

test("untracked, staged and committed files distinguish empty text from binary data", async t => {
  const { repo, git, write, status, commitFiles } = fixture(t);
  write("empty", "");
  write("no newline", "first\r\nsecond");
  write("image", Buffer.from([1, 0, 2, 10]));
  const check = files => {
    expectCounts(files, "empty", 0, 0);
    expectCounts(files, "no newline", 2, 0);
    expectCounts(files, "image", null, null);
  };
  check((await status(repo)).working);
  git("add", ".");
  check((await status(repo)).staged);
  git("commit", "-qm", "New files");
  check(await commitFiles(repo, git("rev-parse", "HEAD").trim()));
  write("image", Buffer.from([1, 0, 3]));
  expectCounts((await status(repo)).working, "image", null, null);
});

test("rename counts follow the destination even with tabs and spaces in paths", async t => {
  const { repo, git, write, status } = fixture(t);
  const space = process.platform === "win32" ? " " : "\t";
  const before = "old " + space + "name", after = "new " + space + "name";
  const text = "unchanged line one\nunchanged line two\nunchanged line three\n";
  write(before, text);
  git("add", before);
  git("commit", "-qm", "Before rename");
  git("mv", before, after);
  expectCounts((await status(repo)).staged, after, 0, 0);
  write(after, text + "added\n");
  git("add", after);
  write(after, text + "updated\nmore\n");
  const { staged, working } = await status(repo);
  assert.equal(staged[0].original, before);
  expectCounts(staged, after, 1, 0);
  expectCounts(working, after, 2, 1);
});

test("a path can be both staged and modified, and pathspec characters stay literal", async t => {
  const { repo, git, write, status, patch, changeIndex, commitChanges, commitFiles, history } = fixture(t);
  const path = "a[1] файл.txt";
  write(path, "first\n");
  write("a1 файл.txt", "untouched\n");
  let r = { ...repo, ...await status(repo) };
  assert.equal(r.head, null);
  assert.equal(r.branch, "main");
  assert.equal(r.working.length, 2);
  const fresh = r.working.find(file => file.path === path);
  assert.equal(parsePatch(await patch(repo, "working", fresh)).plus, 1);
  await changeIndex(r, "working", fresh);
  assert.equal((await status(repo)).staged.length, 1);
  assert.equal(await patch(repo, "working", fresh), "");
  await changeIndex(r, "staged", fresh);
  assert.equal((await status(repo)).staged.length, 0);
  git("add", ".");
  git("commit", "-qm", "Initial");
  write(path, "second\n");
  git("add", "--", ":(literal)" + path);
  write(path, "third\n");
  r = { ...repo, ...await status(repo) };
  const index = parsePatch(await patch(repo, "staged", r.staged[0]));
  const disk = parsePatch(await patch(repo, "working", r.working[0]));
  assert.equal(index.rows[0].left.value, "first");
  assert.equal(index.rows[0].right.value, "second");
  assert.equal(disk.rows[0].left.value, "second");
  assert.equal(disk.rows[0].right.value, "third");
  await commitChanges(r, "Only staged", false);
  assert.equal(git("show", "HEAD:" + path), "second\n");
  assert.equal((await status(repo)).working.length, 1);
  r = { ...repo, ...await status(repo) };
  const log = await history(r);
  assert.equal(log[0].title, "Only staged");
  const files = await commitFiles(r, log[0].id);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, path);
  assert.equal(parsePatch(await patch(r, "history", files[0], log[0].id)).rows[0].right.value, "second");
  assert.equal((await commitFiles(r, log[1].id)).length, 2);
});

test("renames, deletes, binary files and initialized submodules", async t => {
  const { repo, git, write, status, repositories, patch, changeIndex } = fixture(t);
  assert.deepEqual(Array.from(await repositories(repo.root, null)), [repo.root]);
  write(".gitmodules", '[submodule "module"]\n path = module\n[submodule "missing"]\n path = empty\n');
  for (const path of ["module", "empty"]) mkdirSync(join(repo.root, path));
  git("init", "-q", "-b", "main", "module");
  git("-C", "module", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "--allow-empty", "-qm", "Nested");
  assert.deepEqual(Array.from(await repositories(repo.root, null)), [repo.root, repo.root + "/module"]);
  write("before name", "contents");
  write("deleted", "gone\n");
  git("add", "before name", "deleted", ".gitmodules");
  git("commit", "-qm", "Start");
  git("mv", "before name", "after name");
  rmSync(join(repo.root, "deleted"));
  write("image", Buffer.from([0, 1, 2]));
  const r = { ...repo, ...await status(repo) };
  assert.equal(r.staged[0].original, "before name");
  assert.equal(r.staged[0].path, "after name");
  assert.match(parsePatch(await patch(repo, "staged", r.staged[0])).note, /rename from/);
  const deleted = r.working.find(f => f.path === "deleted");
  assert.equal(parsePatch(await patch(repo, "working", deleted)).minus, 1);
  assert.match(parsePatch(await patch(repo, "working", r.working.find(f => f.path === "image"))).note, /Binary/);
  await changeIndex(r, "staged", r.staged[0]);
  assert.equal((await status(repo)).staged.length, 0);
});

test("unequal runs, a missing final newline and wrapped lines stay aligned", () => {
  const result = parsePatch("@@ -1,5 +1,4 @@\n top\n-first\n-second\n+новый\n end\n-old\n+new\n\\ No newline at end of file\n");
  assert.deepEqual(Array.from(result.changes), [1, 4]);
  assert.equal(result.rows[2].right, undefined);
  assert.equal(result.rows[3].left.number, 4);
  assert.equal(result.rows[3].right.number, 3);
  assert.equal(result.rows[4].right.noNewline, true);
  const { items, starts } = wrapRows(result.rows, 4);
  assert.equal(items[starts[3]].left, "end");
  assert.equal(items[starts[3]].right, "end");
  assert.equal(items[starts[1] + 1].right, "й");
});

test("stage, unstage and revert just one block, refusing a stale comparison", async t => {
  const { repo, git, write, status, patch, discard, applyChange } = fixture(t);
  const path = "text file.txt";
  write(path, "one\ntwo\nthree\nfour\nfive\n");
  git("add", ".");
  git("commit", "-qm", "Before");
  write(path, "new\nline\ntwo\nthree\nfour\nlast");
  const entry = (await status(repo)).working[0];
  const doc = { ...repo, diff: { kind: "working", entry } };
  const compare = () => patch(repo, "working", entry);
  const original = await compare();
  await applyChange(doc, original, 1, false);
  assert.equal(git("show", ":" + path), "one\ntwo\nthree\nfour\nlast");
  await assert.rejects(applyChange(doc, original, 0, true), /changed/);
  await assert.rejects(discard(repo, entry, original), /changed/);
  const staged = { ...repo, diff: { kind: "staged", entry } };
  await applyChange(staged, await patch(repo, "staged", entry), 0, false);
  assert.equal(git("show", ":" + path), "one\ntwo\nthree\nfour\nfive\n");
  await applyChange(doc, await compare(), 0, true);
  assert.equal(readFileSync(join(repo.root, path), "utf8"), "one\ntwo\nthree\nfour\nlast");
  await discard(repo, entry, await compare());
  assert.equal(git("status", "--porcelain"), "");
});

test("Commit All rechecks the change list before staging and will not stage a conflict", async t => {
  const { repo, git, write, status, commitChanges } = fixture(t);
  write("file", "original\n");
  const snapshot = { ...repo, ...await status(repo) };
  write("other", "extra\n");
  await assert.rejects(commitChanges(snapshot, "Old selection", true), /out of date/);
  assert.equal((await status(repo)).staged.length, 0);
  await commitChanges({ ...repo, ...await status(repo) }, "Initial", true);
  assert.equal(git("log", "-1", "--format=%s").trim(), "Initial");
  git("checkout", "-qb", "other");
  write("file", "theirs\n");
  git("commit", "-am", "Change the other branch");
  git("checkout", "-q", "main");
  write("file", "ours\n");
  git("commit", "-am", "Change main");
  assert.throws(() => git("merge", "other"));
  const conflict = await status(repo);
  assert.equal(conflict.conflicts[0].path, "file");
  assert.equal(conflict.staged.length, 0);
  await assert.rejects(commitChanges({ ...repo, ...conflict }, "Unresolved", true), /out of date/);
  assert.equal((await status(repo)).conflicts.length, 1);
});

function linkedCheckout(t) {
  const f = fixture(t);
  f.write("file.js", "original\n");
  f.git("add", "file.js");
  f.git("commit", "-qm", "base");
  const root = join(f.repo.root, "review"), reviewBranch = "herdr/review-7";
  f.git("worktree", "add", "-qb", reviewBranch, root, "HEAD");
  const repo = { root, on: null, reviewBranch };
  const snapshot = async () => ({ ...repo, ...await f.status(repo) });
  return { ...f, repo, snapshot, local: (...args) => f.git("-C", root, ...args),
    edit: (file, text) => writeFileSync(join(root, file), text) };
}

test("Stage All and Commit All on the review branch exclude root .env and private saves inside Git", async t => {
  const { repo, local, git, edit, snapshot, changeIndex, commitChanges, patch, history } = linkedCheckout(t);
  const privatePaths = [".EnV", ".herdr-env-save", ".HERDR-1234ABCDEF67890a", ".herdr-" + "0abc".repeat(8)];
  for (const file of privatePaths) edit(file, "private");
  edit(".env.example", "public");
  mkdirSync(join(repo.root, "nested"));
  edit("nested/.env", "nested");
  edit("file.js", "new\n");
  const r = await snapshot();
  const paths = [".env.example", "file.js", "nested/.env"];
  assert.deepEqual(Array.from(r.working, f => f.path).sort(), paths);
  for (const path of privatePaths) {
    const file = { path, status: "U" };
    await assert.rejects(changeIndex(r, "working", file), /cannot be staged/);
    await assert.rejects(patch(r, "working", file), /environment files/);
  }
  edit(".herdr-env-late", "private");
  await changeIndex(r, "working");
  assert.deepEqual(local("diff", "--cached", "--name-only").trim().split("\n"), paths);
  await changeIndex(await snapshot(), "staged");
  assert.equal(local("diff", "--cached", "--name-only"), "");
  await commitChanges(await snapshot(), "Review fixes", true);
  const committed = await snapshot();
  assert.equal((await history(committed))[0].title, "Review fixes");
  assert.deepEqual(local("ls-files").trim().split("\n"), paths);
  assert.equal(git("log", "-1", "--format=%s").trim(), "base");
  assert.equal(committed.working.length + committed.staged.length, 0);
});

test("an externally staged environment file blocks commit but can be unstaged", async t => {
  const { local, edit, snapshot, changeIndex, commitChanges } = linkedCheckout(t);
  edit(".env", "private");
  edit("file.js", "new\n");
  local("add", "-f", ".env");
  const staged = await snapshot();
  assert.equal(staged.privateStaged, true);
  for (const all of [false, true]) await assert.rejects(commitChanges(staged, "Wrong", all), /Unstage/);
  await changeIndex(staged, "staged", staged.staged[0]);
  assert.equal((await snapshot()).privateStaged, false);
  assert.equal(local("diff", "--cached", "--name-only"), "");
});

test("switching the branch or leaving the target prevents writes from old review controls", async t => {
  const { local, edit, snapshot, changeIndex, commitChanges, discard, patch, applyChange } = linkedCheckout(t);
  edit("file.js", "new\n");
  const r = await snapshot(), file = r.working[0];
  const expected = await patch(r, "working", file);
  const doc = { root: r.root, on: null, diff: { entry: file, kind: "working", reviewBranch: r.reviewBranch } };
  await assert.rejects(commitChanges({ ...r, canWrite: () => false }, "Wrong", true), /Source Control/);
  local("switch", "-qc", "another");
  await assert.rejects(changeIndex(r, "working"), /branch changed/);
  await assert.rejects(commitChanges(r, "Wrong", true), /branch changed/);
  await assert.rejects(discard(r, file, expected), /branch changed/);
  await assert.rejects(applyChange(doc, expected, 0, false), /branch changed/);
  assert.equal(local("diff", "--cached", "--name-only"), "");
  assert.equal(local("log", "-1", "--format=%s").trim(), "base");
  assert.equal(readFileSync(join(r.root, "file.js"), "utf8"), "new\n");
});

test("opening a comparison again focuses it, and Open File still targets the editable pane", () => {
  const calls = [];
  const doc = { root: "/project", on: null, file: "file.js" };
  const stored = { ...doc, diff: { kind: "working", commit: null } };
  const space = { active: true, id: "s", tabs: [{ id: "t1" }, { id: "t2" }] };
  const host = {
    View: class {}, spaces: () => [space], run: (cmd, args) => calls.push([cmd, args]),
    shared: key => key === "files-code.documents" ? { p1: stored, p2: doc } : {},
    panes: () => [{ pane: "p1", tab: "t1", mod: "files-code" }, { pane: "p2", tab: "t2", mod: "files-code" }],
    pathKey: p => p, absolute: (root, file) => root + "/" + file,
  };
  const { openDiff, filePane, reusable } = functionsFrom(new URL("main.js", folder), host, ["openDiff", "filePane", "reusable"]);
  openDiff({ ...doc, diff: { kind: "working" } });
  assert.equal(calls[0][0], "pane.focus");
  assert.equal(calls[0][1].pane, "p1");
  assert.equal(filePane(space, "/project/file.js", null).pane, "p2");
  assert.equal(reusable(space, space.tabs[0]), false);
});

function treeWithComparison() {
  const { cx, settle } = events();
  cx.timer = { after() {} };
  const root = "/project", space = { active: true, id: "s", folder: root, tabs: [{ id: "old", active: true }] };
  const panes = [{ pane: "old", tab: "old", mod: "files-code" }];
  const state = {
    "files-code.tabs": { old: { space: space.id, kind: "preview" } },
    "files-code.documents": { old: { root, file: "old.js", on: null } },
  };
  const host = {
    View: class {}, spaces: () => [space], panes: () => panes,
    focused: () => ({ space: space.id, pane: space.tabs.find(t => t.active).id }),
    shared: key => state[key], setShared: (key, value) => { state[key] = value; },
    pathKey: p => p, absolute: (base, file) => base + "/" + file, revision: () => "Working Tree",
    ...functionsFrom(new URL("image-preview.js", folder), {}, ["isRaster"]),
    readDraft: () => null, readTextFile: async () => "contents",
    run(cmd, args) {
      const tabs = space.tabs;
      if (cmd === "tab.new") {
        const id = args.props.diff ? "diff" : "file";
        if (args.focus) tabs.forEach(t => { t.active = false; });
        tabs.push({ id, name: args.name, active: args.focus });
        panes.push({ pane: id, tab: id, mod: args.mod });
        state["files-code.documents"][id] = args.props;
      } else if (cmd === "tab.move" || cmd === "tab.close") {
        const [tab] = tabs.splice(tabs.findIndex(t => t.id === args.id), 1);
        if (cmd === "tab.move") tabs.splice(args.index - 1, 0, tab);
      } else if (cmd === "pane.focus") {
        tabs.forEach(t => { t.active = t.id === args.pane; });
      } else assert.equal(cmd, "files-code.reopen");
    },
  };
  const { Files, openDiff, previewTab, location, editors, enableDiffPreviews } = functionsFrom(new URL("main.js", folder), host,
    ["Files", "openDiff", "previewTab", "location", "editors", "enableDiffPreviews"]);
  openDiff({ root, on: null, file: "changed.js", diff: { kind: "working" } }, cx);
  space.tabs.push({ id: "terminal" });
  const tree = new Files();
  tree.context = location();
  tree.context.key = JSON.stringify(tree.context);
  return { tree, cx, settle, space, panes, state, editors, enableDiffPreviews, preview: () => previewTab(space) };
}

test("a tree click replaces the active comparison in place and leaves an older preview open", async () => {
  for (const file of ["other.js", "changed.js"]) {
    const { tree, cx, settle, space, state } = treeWithComparison();
    tree.openFile(file, cx);
    await settle();
    assert.deepEqual(space.tabs.map(t => t.id), ["old", "file", "terminal"]);
    assert.equal(space.tabs[1].active, true);
    assert.equal(space.tabs[1].name, "/project/" + file);
    assert.equal(state["files-code.documents"].file.diff, undefined);
    assert.equal(state["files-code.tabs"].file.kind, "preview");
  }
});

test("a background, pinned or split comparison stays open when choosing a tree preview", () => {
  const { space, panes, state, preview } = treeWithComparison();
  const [, diff, terminal] = space.tabs;
  diff.active = false;
  terminal.active = true;
  assert.notEqual(preview()?.id, diff.id);
  diff.active = true;
  terminal.active = false;
  panes.push({ tab: diff.id, pane: "split" });
  assert.notEqual(preview()?.id, diff.id);
  panes.pop();
  state["files-code.tabs"].diff = { space: space.id, kind: "pinned" };
  assert.notEqual(preview()?.id, diff.id);
});

test("selecting an open file from the tree focuses its editor and closes only the active comparison", async () => {
  for (const mounted of [true, false]) {
    const { tree, cx, settle, space, editors } = treeWithComparison();
    if (mounted) editors.add({ paneId: "old", edit: { dirty: true } });
    tree.openFile("old.js", cx);
    await settle();
    assert.deepEqual(space.tabs.map(t => t.id), ["old", "terminal"]);
    assert.equal(space.tabs[0].active, true);
  }
});

test("migrating automatic comparison pins preserves file pins and later manual comparison pins", () => {
  const { state, space, enableDiffPreviews } = treeWithComparison();
  const pin = { space: space.id, kind: "pinned" };
  state["files-code.tabs"] = { old: pin, diff: pin };
  enableDiffPreviews();
  assert.equal(state["files-code.tabs"].old.kind, "pinned");
  assert.equal(state["files-code.tabs"].diff, undefined);
  state["files-code.tabs"].diff = pin;
  enableDiffPreviews();
  assert.equal(state["files-code.tabs"].diff.kind, "pinned");
});
