import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";

const source = new URL("../packages/gitverse/mods/gitverse/review-source.js", import.meta.url);
const load = exec => functionsFrom(source, { exec }, ["reviewFolder", "reviewSource"]);
const head = "1".repeat(40), base = "2".repeat(40);
const pr = { head: { sha: head }, base: { sha: base } };
const context = { cwd: "/project", on: "build" };
const file = { filename: "src/main.js" };
const ok = stdout => ({ code: 0, stdout });

test("The file browser reads the exact reviewed tree, including literal names and deleted files from the merge base", async t => {
  const home = mkdtempSync(join(tmpdir(), "herdr-review-source-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "repo");
  mkdirSync(root);
  const env = {
    HOME: home, TMPDIR: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (path, data) => writeFileSync(join(root, path), data);
  const commit = link => {
    git("add", "--all");
    if (link) git("update-index", "--add", "--cacheinfo", "160000," + link + ",submodule");
    git("commit", "-qm", "test");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const folder = "src folder", special = "-[abc] * 'пример' 🦊.js";
  const path = folder + "/" + special;
  mkdirSync(join(root, folder));
  write("old.txt", "original\n");
  write(path, "old version");
  const fork = commit();
  write("old.txt", "target version\n");
  const target = commit();
  git("switch", "-qc", "topic", fork);
  git("rm", "-q", "old.txt");
  const text = "first line\r\nnew text Привет 🦊\r\nfinal line";
  write(path, text);
  write(folder + "/empty", "");
  write(":(glob)literal", "literal");
  write(".gitattributes", "*.js filter=example diff=example\n");
  symlinkSync(folder, join(root, "link"));
  const tip = commit(fork);
  write(path, "staged");
  git("add", "--all");
  write(path, "unstaged");
  git("config", "filter.example.smudge", "false");
  git("config", "filter.example.required", "true");
  git("config", "diff.example.textconv", "false");
  git("replace", tip, target);
  const index = readFileSync(join(root, ".git/index"));
  const ctx = { cwd: join(root, folder), on: "remote" };
  const request = { head: { sha: tip }, base: { sha: target } };
  const calls = [];
  const { reviewFolder, reviewSource } = load(async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const result = spawnSync(cmd, args, { cwd: opts.cwd, env, encoding: "utf8" });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  });
  const entries = structuredClone(await reviewFolder(ctx, request, ""));
  assert.deepEqual(entries, [
    { name: ".gitattributes", dir: false }, { name: ":(glob)literal", dir: false },
    { name: "link", dir: false }, { name: folder, dir: true },
  ]);
  assert.deepEqual(structuredClone(await reviewFolder(ctx, request, folder)), [
    { name: special, dir: false }, { name: "empty", dir: false },
  ]);
  assert.equal(await reviewSource(ctx, request, { filename: path, status: "renamed", previous_filename: "old.txt" }), text);
  assert.equal(await reviewSource(ctx, request, { filename: folder + "/empty" }), "");
  assert.equal(await reviewSource(ctx, request, { filename: ":(glob)literal" }), "literal");
  assert.equal(await reviewSource(ctx, request, { filename: "link" }), folder);
  await assert.rejects(reviewFolder(ctx, request, "link"), /folder/);
  await assert.rejects(reviewFolder(ctx, request, "submodule"), /folder/);
  await assert.rejects(reviewFolder(ctx, request, "submodule/" + folder), /folder/);
  await assert.rejects(reviewSource(ctx, request, { filename: "submodule/old.txt" }), /Refresh/);
  await assert.rejects(reviewSource(ctx, request, { filename: "link/empty" }), /Refresh/);
  assert.equal(await reviewSource(ctx, request, { filename: "old.txt", status: "removed" }), "original\n");
  assert.ok(calls.some(({ args }) => args.includes("merge-base") && args.includes("--all")));
  const pinned = { head: request.head, diff_refs: { base_sha: fork, head_sha: tip } };
  for (const status of ["deleted", "D"])
    assert.equal(await reviewSource(ctx, pinned, { filename: "new.txt", previous_filename: "old.txt", status }), "original\n");
  assert.equal(calls.filter(({ args }) => args.includes("merge-base")).length, 1);
  for (const { cmd, args, opts } of calls) {
    assert.equal(cmd, "git");
    for (const flag of ["--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks", "core.hooksPath=/dev/null"])
      assert.ok(args.includes(flag), flag);
    assert.ok(!args.includes("--filters") && !args.includes("--textconv"));
    assert.deepEqual({ cwd: opts.cwd, on: opts.on }, ctx);
  }
  assert.deepEqual(readFileSync(join(root, ".git/index")), index);
  assert.equal(readFileSync(join(root, path), "utf8"), "unstaged");
});

test("Untrusted paths and revision expressions never reach Git", async () => {
  let calls = 0;
  const { reviewFolder, reviewSource } = load(() => { calls++; });
  for (const path of ["/absolute", "../relative", "one/./two", "a//b", "C:/file", "a\\b", "x\0", "a\nb", "a/", "\ud800"]) {
    await assert.rejects(reviewFolder(context, pr, path), /path/);
    await assert.rejects(reviewSource(context, pr, { filename: path }), /path/);
    await assert.rejects(reviewSource(context, pr, { ...file, status: "D", previous_filename: path }), /path/);
  }
  for (const sha of ["--help", "HEAD", head.slice(0, 8), head + ":other", "bad", null]) {
    await assert.rejects(reviewFolder(context, { head: { sha } }, ""), /revision/);
    await assert.rejects(reviewSource(context, { head: { sha } }, file), /revision/);
    await assert.rejects(reviewSource(context, { ...pr, base: { sha } }, { ...file, status: "deleted" }), /base/);
  }
  await assert.rejects(reviewSource(context, { ...pr, diff_refs: { head_sha: base } }, file), /revision/);
  await assert.rejects(reviewSource(context, { ...pr, diff_refs: { base_sha: "HEAD" } }, { ...file, status: "D" }), /base/);
  assert.equal(calls, 0);
});

test("Missing commits, ambiguous merge bases and host errors never disclose Git diagnostics", async () => {
  const safe = error => /Refresh/.test(error.message) && /Split/.test(error.message) && !error.message.includes("secret");
  for (const exec of [() => ({ code: 128, stderr: "secret" }), async () => { throw new Error("secret"); }]) {
    const { reviewFolder, reviewSource } = load(exec);
    await assert.rejects(reviewSource(context, pr, file), safe);
    await assert.rejects(reviewFolder(context, pr), safe);
  }
  const { reviewSource } = load(() => ok(head + "\n" + base + "\n"));
  await assert.rejects(reviewSource(context, pr, { ...file, status: "D" }), /unique merge base/);
});

test("Full source rejects truncated, non-text and oversized blobs, including multibyte UTF-8", async () => {
  let reads = 0;
  function read(size, result) {
    return load((_, args) => {
      if (args.includes("-s")) return ok(size + "\n");
      reads++;
      return result;
    }).reviewSource(context, pr, file);
  }
  await assert.rejects(read("6e6"), /incomplete/);
  await assert.rejects(read(6_000_001), /limit/);
  assert.equal(reads, 0);
  await assert.rejects(read(2_000_001, ok("a".repeat(2_000_001))), /limit/);
  await assert.rejects(read(5, ok("я\n")), /incomplete/);
  await assert.rejects(read(2, { ...ok("ok"), truncated: true }), /incomplete/);
  for (const value of ["x\0y", "\ufffd", "\udfff"])
    await assert.rejects(read(3, ok(value)), /UTF-8/);
  const unicode = "漢".repeat(2_000_000);
  assert.equal(await read(6_000_000, ok(unicode)), unicode);
});

test("Folder listing validates record boundaries, direct children, object types and object IDs", async () => {
  const record = "100644 blob " + head + "\tname\0";
  for (const data of [record.slice(0, -1), record + record, record.replace("name", "a/b"), record.replace("name", ".."),
    record.replace("name", "bad\nfile"), record.replace(head, "HEAD"), record.replace("blob", "tree")])
    await assert.rejects(load(() => ok(data)).reviewFolder(context, pr), /folder listing/);
  const sha = "f".repeat(64);
  const { reviewFolder } = load(() => ok("100755 blob " + sha + "\tscript name\0"));
  assert.deepEqual(structuredClone(await reviewFolder(context, { head: { sha } })), [{ name: "script name", dir: false }]);
});
