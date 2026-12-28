import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const base = "a".repeat(40), head = "b".repeat(40), ancestor = "c".repeat(40);
const pr = { number: 4, head: { sha: head }, base: { sha: base }, changed_files: 81 };
const context = { cwd: "/app", on: "box" };
const diff = exec => functionsFrom(new URL("gitverse-diff.js", dir), { exec }, ["commitFiles", "parseCommitDiff"]);
const review = exec => functionsFrom(new URL("review.js", dir), diff(exec), ["files"]);
const tick = () => new Promise(resolve => setImmediate(resolve));

test("Patch counts use line prefixes across hunks and both sides of a type change", () => {
  const { parseCommitDiff } = diff(assert.fail);
  const first = "@@ -1,3 +1,3 @@\n context + -\n-старое\r\n+new\r\n-\n+\n" +
    "@@ -9 +9 @@\n---old marker\n+++new marker\n\\ No newline at end of file\n";
  const removed = "@@ -1 +0,0 @@\n-previous\n";
  const added = "@@ -0,0 +1,2 @@\n+next\n+line\n";
  const files = parseCommitDiff(":100644 100644 abc def M\0app\0:100644 120000 abc def T\0link\0\0" +
    "diff --git a/app b/app\n--- a/app\n+++ b/app\n" + first +
    "diff --git a/link b/link\n" + removed + "diff --git a/link b/link\n" + added);
  assert.equal(files[0].patch, first);
  assert.equal(files[0].additions, 3);
  assert.equal(files[0].deletions, 3);
  assert.equal(files[1].patch, removed + added);
  assert.equal(files[1].additions, 2);
  assert.equal(files[1].deletions, 1);
});

test("Local snapshots accept missing and capped file counts and check exact numbers or strings", async () => {
  const stdout = ":100644 100644 abc def M\0app.js\0\0diff --git a/app.js b/app.js\n@@ -1 +1 @@\n-old\n+new\n";
  const exec = async (_, args) => {
    if (args.includes("merge-base")) return { code: 0, stdout: ancestor };
    assert.ok(args.includes("diff"));
    return { code: 0, stdout };
  };
  const { files } = review(exec);
  const { commitFiles } = diff(exec);
  for (const changed_files of [undefined, null, 1, "1", "1000+"]) {
    const snapshot = { ...pr, changed_files };
    assert.equal((await commitFiles(null, snapshot, context, assert.fail))[0].filename, "app.js");
    const page = await files(assert.fail, snapshot, 1, context);
    assert.equal(page.hasMore, false);
    assert.equal(page.items[0].filename, "app.js");
  }
  for (const changed_files of [0, 2, "0", "2"])
    assert.equal(await commitFiles(null, { ...pr, changed_files }, context), null);
});

test("A missing GitVerse target starts the comparison and revision check together and waits for both", async () => {
  const snapshot = { ...pr, changed_files: 0 };
  let finishDiff, finishCheck, displayed = false;
  const { files } = review(async (_, args) => {
    if (args.includes("merge-base")) return { code: 128 };
    if (args.includes("cat-file")) return { code: 0, stdout: "" };
    return new Promise(resolve => { finishDiff = () => resolve({ code: 0, stdout: "" }); });
  });
  const request = async (_, route) => {
    if (route === "/compare/" + base + "..." + head)
      return { base_commit: pr.base, merge_base_commit: { sha: ancestor } };
    assert.equal(route, "/pulls/4");
    return new Promise(resolve => { finishCheck = () => resolve(snapshot); });
  };
  const loading = files(request, snapshot, 1, context).then(result => { displayed = true; return result; });
  await tick();
  assert.equal(typeof finishDiff, "function");
  assert.equal(typeof finishCheck, "function");
  finishDiff();
  await tick();
  assert.equal(displayed, false);
  finishCheck();
  assert.equal((await loading).items.length, 0);
});

test("GitVerse propagates a failed revision check and handles a later Git failure", async () => {
  let failDiff;
  const { files } = review(async (_, args) => {
    if (args.includes("merge-base")) return { code: 128 };
    if (args.includes("cat-file")) return { code: 0, stdout: "" };
    return new Promise((_, reject) => { failDiff = reject; });
  });
  const request = async (_, route) => {
    if (route === "/compare/" + base + "..." + head)
      return { base_commit: pr.base, merge_base_commit: { sha: ancestor } };
    throw new Error("Offline");
  };
  await assert.rejects(files(request, pr, 1, context), /Offline/);
  failDiff(new Error("Git failed later"));
  await tick();
});

test("Local PR and MR diffs read only committed objects and leave the index and working files untouched", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "herdr-review-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "" };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  const put = (name, data) => writeFileSync(join(cwd, name), data);
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "test");
    return git("rev-parse", "HEAD").trim();
  };
  put("app.js", "before\n");
  put("to move", "same text\n");
  const fork = commit();
  put("target-only", "not part of this pull request\n");
  const target = commit();
  git("checkout", "-q", "--detach", fork);
  put("app.js", "after\n");
  put("binary", Buffer.from([0, 1, 2]));
  renameSync(join(cwd, "to move"), join(cwd, "с пробелом"));
  const tip = commit();
  put("app.js", "staged\n");
  git("add", "app.js");
  put("app.js", "working\n");
  put("untracked", "untracked\n");
  const before = git("status", "--porcelain");
  const commands = [];
  const exec = async (cmd, args, opts) => {
    assert.equal(cmd, "git");
    assert.equal(opts.cwd, cwd);
    assert.ok(args.includes("--no-lazy-fetch"));
    commands.push(args[5]);
    if (args.includes("diff")) {
      assert.ok(args.includes("--no-ext-diff") && args.includes("--no-textconv"));
      assert.deepEqual([...args.slice(-3)], [fork, tip, "--"]);
    }
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    return { code: result.status, stdout: result.stdout };
  };
  const { commitFiles } = diff(exec);
  const snapshot = { number: 4, head: { sha: tip }, base: { sha: target } };
  const mr = { ...snapshot, base: { sha: base }, changed_files: "3",
    diff_refs: { base_sha: fork, start_sha: base, head_sha: tip } };
  for (const files of [
    await commitFiles(null, snapshot, { cwd }),
    await commitFiles(null, mr, { cwd }),
    (await review(exec).files(assert.fail, { ...snapshot, changed_files: 3 }, 1, { cwd })).items,
  ]) {
    assert.equal(files.length, 3);
    const app = files.find(f => f.filename === "app.js");
    assert.match(app.patch, /^@@ -1 \+1 @@\n-before\n\+after\n$/);
    assert.equal(app.additions, 1);
    assert.equal(app.deletions, 1);
    assert.equal(files.find(f => f.filename === "binary").patch, undefined);
    assert.equal(files.find(f => f.filename === "с пробелом").previous_filename, "to move");
  }
  assert.deepEqual(commands, ["merge-base", "diff", "diff", "merge-base", "diff"]);
  const missing = { ...snapshot, head: { sha: "f".repeat(tip.length) } };
  assert.equal(await commitFiles(null, missing, { cwd }), null);
  const calls = [];
  const fallback = await review(exec).files(async (_, route) => {
    calls.push(route);
    return route === "/pulls/4" ? missing : [{ filename: "fallback.js" }];
  }, missing, 1, { cwd });
  assert.equal(fallback.items[0].filename, "fallback.js");
  assert.deepEqual(calls, ["/pulls/4/files?per_page=50&page=1", "/pulls/4"]);
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(git("show", ":app.js"), "staged\n");
  assert.equal(readFileSync(join(cwd, "app.js"), "utf8"), "working\n");
});

test("Missing local objects return null without any remote lookup outside GitVerse", async () => {
  const commands = [];
  const { commitFiles } = diff(async (_, args) => {
    commands.push(args[5]);
    assert.ok(args.includes("--no-lazy-fetch"));
    return { code: 128 };
  });
  assert.equal(await commitFiles(null, pr, context), null);
  assert.equal(await commitFiles(null, { ...pr, diff_refs: { base_sha: ancestor } }, context), null);
  assert.deepEqual(commands, ["merge-base", "diff"]);
  const offline = diff(assert.fail);
  for (const diff_refs of [{ base_sha: "--help" }, { base_sha: "main" }, { base_sha: ancestor, head_sha: base }])
    assert.equal(await offline.commitFiles(null, { ...pr, diff_refs }, context), null);
  assert.equal(await offline.commitFiles(null, pr, null), null);
});

test("GitVerse uses the verified remote merge base for all 81 files when the target tip is missing locally", async () => {
  const names = Array.from({ length: 81 }, (_, i) => "src/пример " + i + ".js");
  const raw = names.map(name => ":000000 100644 0000000 123abcd A\0" + name + "\0").join("");
  const patches = names.map(name => "diff --git a/" + name + " b/" + name + "\n@@ -0,0 +1 @@\n+" + name + "\n").join("");
  const { files } = review(async (cmd, args, options) => {
    assert.equal(cmd, "git");
    assert.equal(options.on, context.on);
    assert.equal(options.cwd, context.cwd);
    if (args.includes("merge-base")) return { code: 128 };
    if (args.includes("cat-file")) return { code: 0, stdout: "" };
    assert.equal(calls.at(-1), "/pulls/4");
    assert.deepEqual([...args.slice(-3)], [ancestor, head, "--"]);
    return { code: 0, stdout: raw + "\0" + patches };
  });
  let latest = pr;
  const calls = [];
  const request = async (method, route) => {
    assert.equal(method, "GET");
    calls.push(route);
    if (route === "/pulls/4") return latest;
    if (route === "/compare/" + base + "..." + head)
      return { base_commit: pr.base, merge_base_commit: { sha: ancestor }, files: [{ filename: "last-commit-only" }] };
    assert.fail("unexpected route " + route);
  };
  const result = await files(request, pr, 1, context);
  assert.equal(result.hasMore, false);
  assert.deepEqual(Array.from(result.items, f => f.filename), names);
  assert.match(result.items.at(-1).patch, /\+src\/пример 80\.js/);
  assert.deepEqual(calls, ["/compare/" + base + "..." + head, "/pulls/4"]);
  latest = { ...pr, head: { sha: ancestor } };
  await assert.rejects(files(request, pr, 1, context), /changed/);
});

test("GitVerse falls back to the files API without fetching or reading the current checkout", async () => {
  const calls = [];
  const { files } = review(async (_, args) => {
    calls.push(args[5]);
    return { code: 128 };
  });
  const request = async (_, route) => {
    calls.push(route);
    return route === "/pulls/4" ? pr : [{ filename: "server.js" }];
  };
  assert.equal((await files(request, pr, 1, context)).items[0].filename, "server.js");
  assert.deepEqual(calls, ["merge-base", "cat-file", "/pulls/4/files?per_page=50&page=1", "/pulls/4"]);
  const { commitFiles } = diff(assert.fail);
  assert.equal(await commitFiles(request, { ...pr, head: { sha: "--output=unsafe" } }, context), null);
});

test("Incomplete patch output and untrusted GitVerse merge bases cannot select a different comparison", async () => {
  const { parseCommitDiff, commitFiles } = diff(async (_, args) => {
    if (args.includes("merge-base")) return { code: 128 };
    assert.ok(args.includes("cat-file"));
    return { code: 0, stdout: "" };
  });
  for (const data of ["truncated", ":100644 100644 abc def M\0file\0\0", ":100644 100644 abc def M\0file\0\0diff --git a/file b/file\n@@ -1 +1 @@\n-a"])
    assert.equal(parseCommitDiff(data), null);
  for (const [start, common] of [[head, ancestor], [base, "--help"], [base, "main"]])
    assert.equal(await commitFiles(async () => ({ base_commit: { sha: start }, merge_base_commit: { sha: common } }), pr, context), null);
});
