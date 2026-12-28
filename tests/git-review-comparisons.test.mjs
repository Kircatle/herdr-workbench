import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const request = (base, head) => ({ base: { sha: base }, head: { sha: head } });
function comparisons(exec) {
  const git = functionsFrom(new URL("gitverse-diff.js", mod), { exec }, ["oid", "readCommitDiff", "reviewGit"]);
  return functionsFrom(new URL("comparisons.js", mod), git, ["prCommits", "compareCommits"]);
}

function fixture(t, format = "sha1") {
  const cwd = mkdtempSync(join(tmpdir(), "review-comparisons-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const context = { cwd, on: "project-host" }, calls = [];
  const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Мария", GIT_AUTHOR_EMAIL: "author@example.invalid", GIT_AUTHOR_DATE: "2025-03-21T12:34:56+03:00",
    GIT_COMMITTER_NAME: "Tester", GIT_COMMITTER_EMAIL: "tester@example.invalid" };
  function run(args) {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }
  function git(...args) {
    const result = run(args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  }
  git("init", "-q", "--object-format=" + format);
  function commit(message, ...parents) {
    git("add", ".");
    env.GIT_COMMITTER_DATE = "@" + (1700000000 + ++serial) + " +0000";
    return git("commit-tree", git("write-tree"), "-m", message, ...parents.flatMap(id => ["-p", id]));
  }
  let serial = 0;
  const put = (path, content) => writeFileSync(join(cwd, path), content);
  const helpers = comparisons(async (cmd, args, options) => {
    calls.push([...args]);
    assert.equal(cmd, "git");
    assert.equal(options.cwd, cwd);
    assert.equal(options.on, context.on);
    for (const flag of ["--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks", "core.fsmonitor=false"])
      assert.ok(args.includes(flag));
    assert.ok(!args.includes("fetch") && !args.includes("merge-base"));
    if (args.includes("diff") || args.includes("diff-tree"))
      assert.ok(args.includes("--no-ext-diff") && args.includes("--no-textconv"));
    return run(args);
  });
  return { context, git, commit, put, calls, ...helpers };
}

test("Incoming commits include both sides of a merge, exclude the destination and keep multiline messages", async t => {
  const { context, git, commit, prCommits } = fixture(t);
  const root = commit("root"), base = commit("destination", root);
  const a = commit("one", root), b = commit("two", root);
  const message = "Merge feature\n\nПодробности\tand punctuation | --";
  const merge = commit(message, a, b, base);
  git("replace", merge, root);
  git("config", "log.showSignature", "true");
  const commits = structuredClone(await prCommits(context, request(base, merge)));
  assert.deepEqual(commits.map(row => row.sha), [merge, b, a]);
  assert.deepEqual(commits[0], { sha: merge, parents: [a, b, base],
    author: "Мария", date: "2025-03-21T12:34:56+03:00", message });
  assert.deepEqual(commits[2].parents, [root]);
  assert.equal((await prCommits(context, request(merge, a))).length, 0);
  assert.equal((await prCommits(context, request(a, a))).length, 0);
});

test("Direct comparisons survive a squash and a rewritten branch, keeping the old side and ignoring local edits", async t => {
  const { context, git, put, commit, compareCommits } = fixture(t);
  put("app", "base\n");
  const base = commit("base");
  put("app", "old\n");
  const first = commit("one", base);
  put("file to rename", "unchanged\n");
  const original = commit("two", first);
  const squash = commit("squash", base);
  put("app", "new\n");
  git("mv", "file to rename", "новый файл");
  const rewrite = commit("force push", base);
  put("app", "staged\n");
  git("add", "app");
  put("app", "unstaged\n");
  const before = git("status", "--porcelain");
  assert.equal((await compareCommits(context, original, squash)).length, 0);
  const files = await compareCommits(context, original, rewrite);
  assert.equal(files.length, 2);
  assert.equal(files.find(file => file.filename === "app").patch, "@@ -1 +1 @@\n-old\n+new\n");
  const rename = files.find(file => file.filename === "новый файл");
  assert.equal(rename.status, "renamed");
  assert.equal(rename.previous_filename, "file to rename");
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(git("show", ":app"), "staged");
});

test("SHA-256 root commits compare against the empty tree and 40-character prefixes never select them", async t => {
  const { context, put, commit, prCommits, compareCommits } = fixture(t, "sha256");
  const base = commit("unrelated");
  put("new", "hello\n");
  const root = commit("root");
  const next = commit("empty commit", root);
  const commits = await prCommits(context, request(base, next));
  assert.equal(commits[0].sha.length, 64);
  assert.equal(commits[1].parents.length, 0);
  const [file] = await compareCommits(context, "", root);
  assert.equal(file.status, "added");
  assert.equal(file.patch, "@@ -0,0 +1 @@\n+hello\n");
  assert.equal((await compareCommits(context, root, next)).length, 0);
  await assert.rejects(compareCommits(context, "", next));
  await assert.rejects(compareCommits(context, "", root.slice(0, 40)));
  await assert.rejects(prCommits(context, request(base.slice(0, 40), next.slice(0, 40))));
});

test("Invalid, missing and non-commit IDs fail closed, including missing intermediate history in a shallow clone", async t => {
  const { context, git, put, commit, calls, prCommits, compareCommits } = fixture(t);
  const base = commit("one"), middle = commit("two", base), head = commit("three", middle);
  for (const invalid of ["HEAD", "--all", null, head.slice(0, 12), "a".repeat(64)]) {
    await assert.rejects(prCommits(context, request(invalid, head)));
    await assert.rejects(compareCommits(context, base, invalid));
  }
  await assert.rejects(prCommits(context, { ...request(base, head), diff_refs: { head_sha: middle } }));
  assert.equal(calls.length, 0);
  const missing = "a".repeat(40), tree = git("rev-parse", head + "^{tree}");
  for (const invalid of [missing, tree]) {
    await assert.rejects(prCommits(context, request(base, invalid)));
    await assert.rejects(prCommits(context, request(invalid, head)));
    await assert.rejects(compareCommits(context, invalid, head));
    await assert.rejects(compareCommits(context, invalid, invalid));
  }
  put(".git/shallow", head + "\n");
  renameSync(join(context.cwd, ".git/objects", middle.slice(0, 2), middle.slice(2)), join(context.cwd, "missing"));
  await assert.rejects(prCommits(context, request(base, head)));
  await assert.rejects(compareCommits(context, "", head));
});

test("History and diffs start alongside endpoint validation but wait for it before returning", async () => {
  const base = "b".repeat(40), head = "a".repeat(40), context = { cwd: "/project" };
  for (const operation of ["log", "diff"]) {
    const started = [];
    let verify, delivered = false;
    const { prCommits, compareCommits } = comparisons(async (_, args) => {
      started.push(args.includes("rev-list") ? "verify" : args.includes(operation) ? operation : "unexpected");
      if (args.includes("rev-list")) return new Promise(resolve => { verify = resolve; });
      return { code: 0, stdout: "" };
    });
    const reading = operation === "log" ? prCommits(context, request(base, head)) : compareCommits(context, base, head);
    const result = reading.then(value => { delivered = true; return value; });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, ["verify", operation]);
    assert.equal(delivered, false);
    verify({ code: 0, stdout: base + "\n" + head + " " + base + "\n" });
    assert.equal((await result).length, 0);
  }
});

test("Fetching a missing endpoint discards a speculative patch and verifies the replacement", async () => {
  const base = "b".repeat(40), head = "a".repeat(40), context = { cwd: "/project" };
  for (const valid of [true, false]) {
    let fetched = false, checks = 0, diffs = 0;
    const { compareCommits } = comparisons(async (_, args) => {
      if (args.includes("rev-list")) {
        checks++;
        return fetched ? { code: 0, stdout: base + "\n" + (valid ? head : base) + "\n" } : { code: 128 };
      }
      if (args.includes("cat-file")) return args.at(-1) === base ? { code: 128 } : { code: 0, stdout: "commit" };
      assert.ok(args.includes("diff"));
      diffs++;
      return { code: 0, stdout: ":100644 100644 abc def M\0app\0\0diff --git a/app b/app\n@@ -1 +1 @@\n-old\n+" +
        (fetched ? "fresh" : "stale") + "\n" };
    });
    const reading = compareCommits(context, base, head, async ids => {
      assert.deepEqual([...ids], [base]);
      fetched = true;
    });
    if (valid) assert.equal((await reading)[0].patch, "@@ -1 +1 @@\n-old\n+fresh\n");
    else await assert.rejects(reading, /unavailable/);
    assert.equal(checks, 2);
    assert.equal(diffs, 2);
  }
});

test("Truncated logs and patches cannot be confused with a complete or empty result", async () => {
  const base = "b".repeat(40), head = "a".repeat(40), context = { cwd: "/project" };
  for (const result of [{ code: 0, stdout: "partial" }, { code: 0, stdout: "", truncated: true }, { code: 128 }]) {
    const { prCommits, compareCommits } = comparisons(async (_, args) => args.includes("rev-list")
      ? { code: 0, stdout: base + "\n" + head + " " + base + "\n" } : result);
    await assert.rejects(prCommits(context, request(base, head)));
    await assert.rejects(compareCommits(context, base, head));
  }
});

test("An explicit history comparison requests only absent endpoints and verifies them after retrieval", async t => {
  const { context, git, put, commit, compareCommits } = fixture(t);
  put("app", "base\n");
  const base = commit("base");
  put("app", "before\n");
  const old = commit("before", base);
  put("app", "after\n");
  const next = commit("after", base);
  const object = join(context.cwd, ".git", "objects", old.slice(0, 2), old.slice(2));
  const hidden = join(context.cwd, "missing-object");
  renameSync(object, hidden);
  await assert.rejects(compareCommits(context, old, next), /unavailable/);
  await assert.rejects(compareCommits(context, old, next, async () => {}), /unavailable/);
  await assert.rejects(compareCommits(context, "--all", next, assert.fail), /Invalid/);
  const calls = [];
  const result = await compareCommits(context, old, next, async ids => {
    calls.push([...ids]);
    renameSync(hidden, object);
  });
  assert.deepEqual(calls, [[old]]);
  assert.match(result[0].patch, /-before\n\+after/);
  assert.equal((await compareCommits(context, old, next, assert.fail)).length, 1);
  assert.equal(git("rev-parse", old), old);
});
