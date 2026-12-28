import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { events, functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/openspec-reader/", import.meta.url);
const source = new URL("diff.js", folder);
const { markdownRanges } = functionsFrom(new URL("data.js", folder), {}, ["markdownRanges"]);
const { blockComment, parsePatch } = functionsFrom(source, { markdownRanges }, ["blockComment", "parsePatch"]);

function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "openspec review ")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", HOME: root };
  function exec(cmd, args, { cwd, on }) {
    assert.equal(cwd, root);
    assert.equal(on, "remote");
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    return { ...result, code: result.status };
  }
  const git = (...args) => {
    const result = exec("git", args, { cwd: root, on: "remote" });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trimEnd();
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = title => {
    git("add", "--all");
    git("commit", "-qm", title);
    return git("rev-parse", "HEAD");
  };
  const { compare, docPatch } = functionsFrom(source, { exec, markdownRanges }, ["compare", "docPatch"]);
  return { git, write, commit, root, exec,
    init() {
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.invalid");
    },
    compare: ref => compare(root, "remote", ref),
    patch: (comparison, file) => docPatch(root, "remote", comparison, file) };
}

test("OpenSpec compares branch tips directly with HEAD, including changes on the other branch only", async t => {
  const { init, git, write, commit, compare, patch } = project(t);
  init();
  const file = "openspec/changes/cost [1]/предложение.md";
  write(file, "shared\n");
  write("openspec/same.md", "no change\n");
  const common = commit("Common");
  git("branch", "topic");
  write(file, "main version\n");
  write("openspec/old.md", "removed\n");
  const base = commit("Advance main");
  git("update-ref", "refs/remotes/origin/main", base);
  git("switch", "-q", "topic");
  write(file, "topic version\n");
  write("openspec/new.md", "added\n");
  write("openspec/config.yaml", "ignore: true\n");
  write("README.md", "unrelated\n");
  const head = commit("Advance topic");
  write(file, "staged\n");
  git("add", "--", file);
  write(file, "on disk\n");
  write("openspec/unsaved.md", "untracked\n");
  const original = git("status", "--porcelain");
  const diff = await compare("main");
  assert.ok(diff.branches.includes("origin/main"));
  assert.ok(diff.branches.includes("main"));
  assert.equal(diff.commits[0].title, "Common");
  assert.equal(diff.head, head);
  assert.equal(diff.base, base);
  assert.equal(diff.files, undefined);
  assert.equal((await patch(diff, "openspec/same.md")).cards.length, 0);
  assert.equal((await compare("origin/main")).base, base);
  assert.equal((await compare(base.slice(0, 10))).base, base);
  assert.equal((await compare("HEAD^")).base, common);
  assert.equal((await patch(await compare("HEAD"), file)).cards.length, 0);
  assert.equal(git("status", "--porcelain"), original);
  // Even moving both refs cannot change a patch once the comparison starts.
  commit("Move HEAD");
  git("branch", "-f", "main", common);
  const changes = await patch(diff, file);
  assert.equal(changes.cards.length, 1);
  assert.deepEqual(Array.from(changes.cards[0].sections[0].blocks, b => b.sign + b.body), ["-main version", "+topic version"]);
  assert.equal((await patch(diff, "openspec/new.md")).plus, 1);
  assert.equal((await patch(diff, "openspec/old.md")).minus, 1);
});

test("OpenSpec reports unavailable refs, an unborn HEAD and missing Git without silently using another base", async t => {
  const { init, write, commit, compare, git } = project(t);
  await assert.rejects(compare("main"), /Git repository/);
  init();
  await assert.rejects(compare("HEAD^"), /no commits/);
  write("openspec/test.md", "first");
  commit("Initial");
  assert.match((await compare("HEAD^")).error, /parent/);
  for (const ref of ["--all", "missing", "main; touch injected", "$(touch injected)"]) {
    const result = await compare(ref);
    assert.match(result.error, /resolve/);
    assert.ok(result.branches.includes("main"));
  }
  assert.equal(git("status", "--porcelain"), "");
});

test("the selected spec keeps its heading, scenario and unchanged steps, with comments on both revisions", async t => {
  const { init, git, write, commit, compare, patch } = project(t);
  init();
  const path = "openspec/specs/routes/spec.md";
  const original = [
    "# Routes", "## Requirements", "### Requirement: Сохранение маршрута",
    "Можно сохранить **пять** маршрутов.", "", "#### Scenario: Сохранить",
    "- **WHEN** нажали кнопку", "- **THEN** открыть список", "",
    "#### Scenario: Другой", "- **THEN** открыть список",
    "### Requirement: Unchanged", "Other text",
  ].join("\n");
  write(path, original);
  const base = commit("Before");
  write(path, original.replace("пять", "десять").replace("открыть список", "открыть карту"));
  write("openspec/specs/other/spec.md", "Do not show this");
  const head = commit("After");
  git("config", "diff.context", "0");
  const pair = await compare("HEAD^");
  const { cards, plus, minus } = await patch(pair, path);
  assert.deepEqual([cards.length, plus, minus], [1, 2, 2]);
  assert.equal(cards[0].title.body, "Сохранение маршрута");
  const [intro, scenario] = cards[0].sections;
  assert.equal(cards[0].sections.length, 2);
  assert.equal(scenario.title.body, "Сохранить");
  assert.deepEqual(Array.from(intro.blocks, b => b.body.slice(...b.highlight)), ["пять", "десять"]);
  assert.deepEqual(Array.from(scenario.blocks, b => [b.sign, b.label, b.body]), [
    [undefined, "WHEN", "нажали кнопку"], ["-", "THEN", "открыть список"], ["+", "THEN", "открыть карту"],
  ]);
  assert.equal(blockComment(path, pair, scenario.blocks[1]).ref, path + ":8 (removed from " + base.slice(0, 8) + ")");
  assert.equal(blockComment(path, pair, scenario.blocks[2]).ref, path + ":8 (" + head.slice(0, 8) + ")");
});

test("a partial paragraph, a task and a fenced example render as complete blocks", () => {
  const diff = parsePatch([
    "@@ -1,10 +1,10 @@", " ## Review", " unchanged first line", "-old", "+new", " last line", " ",
    "-- [ ] Confirm", "+- [x] Confirm", " ", " ~~~md", "-### Old", "+### New", " ~~~", "",
  ].join("\n"));
  const blocks = diff.cards[0].sections[0].blocks;
  assert.equal(diff.cards.length, 1);
  assert.equal(blocks[1].body, "unchanged first line\nnew\nlast line");
  assert.deepEqual([blocks[1].from, blocks[1].to], [2, 4]);
  assert.deepEqual([blocks[2].label, blocks[3].label], ["○", "✓"]);
  assert.equal(blocks[3].body, "Confirm");
  assert.equal(blocks[5].body, "~~~md\n### New\n~~~");
  assert.equal(parsePatch("").cards.length, 0);
  assert.throws(() => parsePatch("@@ -300,4 +300,4 @@\n-x\n+y\n"), /too long/);
});

test("a change of selected document never falls back to a different file or displays a late patch", async () => {
  const lists = new Map(), patches = new Map();
  const { DiffView } = functionsFrom(new URL("diff-view.js", folder), {
    InputState: { new: ({ value = "" }) => ({ value: () => value, set_value(s) { value = s; }, on() {}, blur() {}, release() {} }) },
    compare: (_root, _on, ref) => new Promise(resolve => lists.set(ref, resolve)),
    docPatch: (_root, _on, pair, path) => new Promise(resolve => patches.set(pair.base + path, resolve)),
  }, ["DiffView"]);
  const a = "openspec/a.md", b = "openspec/b.md";
  let selected = b;
  const reader = { data: { root: "/project" }, currentDoc: () => selected && { path: "/project/" + selected } };
  const diff = new DiffView(reader);
  const { cx, settle } = events();
  diff.refresh(cx);
  diff.refresh(cx, "main");
  lists.get("main")({ base: "tip", head: "latest" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...patches.keys()], ["tip" + b]);
  selected = a;
  diff.select(cx);
  patches.get("tip" + a)({ cards: [] });
  patches.get("tip" + b)("late patch");
  lists.get("HEAD^")({ error: "late list" });
  await settle();
  assert.equal(diff.patch.cards.length, 0);
  assert.equal(diff.path, a);
  assert.equal(diff.error, null);
  selected = null;
  diff.select(cx);
  assert.equal(diff.patch, null);
  selected = b;
  diff.select(cx);
  assert.equal(diff.path, b);
  diff.close();
  patches.get("tip" + b)("after closing");
  await settle();
  assert.equal(diff.patch, null);
});
