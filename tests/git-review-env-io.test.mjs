import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";

const source = new URL("../packages/editor/mods/files-code/review-env-io.js", import.meta.url);
const methods = ["readReviewEnv", "writeReviewEnv"];
const before = "FAKE_PRIVATE=привет\r\nCMD=$(touch surprise)\r\n";
const after = "FAKE_PRIVATE=new\n";

function fixture(t, on = null) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "test env ")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, "main project"), worktree = join(home, "review");
  const env = { HOME: home, TMPDIR: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "", GIT_AUTHOR_NAME: "test", GIT_COMMITTER_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_EMAIL: "test@example.invalid" };
  mkdirSync(cwd);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-qm", "base", "--allow-empty");
  const headSha = git("rev-parse", "HEAD");
  git("worktree", "add", "-q", "--detach", worktree, headSha);
  const admin = git("-C", worktree, "rev-parse", "--absolute-git-dir");
  const marker = join(admin, "herdr-review-ready"), file = join(worktree, ".env");
  writeFileSync(marker, "");
  writeFileSync(file, before, { mode: 0o600 });
  writeFileSync(join(cwd, ".env"), "untouched");
  const session = { context: { cwd, on }, worktree, headSha, env: "ready" };
  const calls = [];
  let input;
  function run(cmd, args, dir, data) {
    calls.push([cmd, args]);
    const r = spawnSync(cmd, args, { cwd: dir, env, encoding: "utf8", input: data });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  const api = functionsFrom(source, {
    exec(cmd, args, opts) {
      assert.equal(opts.on, on);
      assert.equal(opts.cwd, cwd);
      return run(cmd, args, opts.cwd);
    },
    async withInput(payload, invoke) {
      input = payload;
      return invoke("/private/staged");
    },
    helperCall(args) {
      assert.deepEqual(Array.from(args.slice(0, 6)), ["analyze", "/private/staged", on ?? "", cwd, "30", "-IBSc"]);
      const result = run("python3", args.slice(5), home, input);
      if (result.code) throw new Error(result.stderr);
      return result.stdout.trim();
    },
  }, methods);
  const read = () => api.readReviewEnv(session);
  const write = () => api.writeReviewEnv(session, after, before);
  const denied = async () => {
    await assert.rejects(read(), /review .env/i);
    await assert.rejects(write(), /review .env/i);
  };
  return { session, cwd, worktree, git, home, marker, file, calls, read, write, denied };
}

for (const on of [null, "ssh-box"]) test("review .env saves private UTF-8 atomically via stdin on " + (on ?? "local"), async t => {
  const { read, write, cwd, file, worktree, calls } = fixture(t, on);
  assert.equal(await read(), before);
  const inode = statSync(file).ino;
  await write();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.notEqual(statSync(file).ino, inode);
  assert.equal(await read(), after);
  assert.equal(readFileSync(join(cwd, ".env"), "utf8"), "untouched");
  assert.equal(existsSync(join(worktree, "surprise")), false);
  await assert.rejects(write(), /changed on disk/);
  assert.equal(readFileSync(file, "utf8"), after);
  assert.ok(!JSON.stringify(calls).includes("FAKE_PRIVATE"));
});

test("substituted links, directories and missing files cannot redirect reads or writes", async t => {
  const { file, home, read, denied } = fixture(t);
  const outside = join(home, "outside");
  writeFileSync(outside, before, { mode: 0o600 });
  assert.equal(await read(), before);
  unlinkSync(file);
  await denied();
  symlinkSync(outside, file);
  await denied();
  unlinkSync(file);
  linkSync(outside, file);
  await denied();
  unlinkSync(file);
  mkdirSync(file);
  await denied();
  assert.equal(readFileSync(outside, "utf8"), before);
});

test("only the registered detached revision and an untracked root .env are allowed", async t => {
  const { git, file, worktree, home, session, denied, marker } = fixture(t);
  const other = join(home, "other");
  git("init", "-q", other);
  const project = session.context.cwd;
  session.context.cwd = other;
  await denied();
  session.context.cwd = project;
  unlinkSync(marker);
  await denied();
  writeFileSync(marker, "");
  git("-C", worktree, "switch", "-qc", "attached");
  await denied();
  git("-C", worktree, "switch", "-q", "--detach");
  git("-C", worktree, "add", ".env");
  await denied();
  git("-C", worktree, "commit", "-qm", "tracked");
  git("-C", worktree, "rm", "--cached", ".env");
  await denied();
  session.headSha = git("-C", worktree, "rev-parse", "HEAD");
  await denied();
  assert.equal(readFileSync(file, "utf8"), before);
});

test("unready reviews do not stage data and transport errors never expose file contents", async () => {
  let calls = 0;
  const fail = () => { calls++; throw new Error(before); };
  const { readReviewEnv, writeReviewEnv } = functionsFrom(source, { exec: fail, withInput: fail }, methods);
  const session = { context: { cwd: "/project" }, worktree: "/review", headSha: "a".repeat(40) };
  for (const env of ["pending", "ready"]) {
    session.env = env;
    const safe = e => !e.message.includes("FAKE_PRIVATE");
    await assert.rejects(readReviewEnv(session), safe);
    await assert.rejects(writeReviewEnv(session, after, before), safe);
    assert.equal(calls, env === "ready" ? 2 : 0);
  }
});

test("The private .env remains editable after local review commits only on the registered branch", async t => {
  const { git, file, worktree, session, denied, read, write } = fixture(t);
  session.branch = "herdr/review-2";
  const admin = git("-C", worktree, "rev-parse", "--absolute-git-dir");
  const branchFile = join(admin, "herdr-review-branch");
  git("-C", worktree, "switch", "-qc", session.branch);
  await denied();
  writeFileSync(branchFile, "refs/heads/" + session.branch + " " + session.headSha + "\n");
  git("-C", worktree, "commit", "--allow-empty", "-qm", "reviewer fix");
  assert.equal(await read(), before);
  await write();
  assert.equal(await read(), after);
  git("-C", worktree, "switch", "-qc", "other");
  await denied();
  git("-C", worktree, "switch", "-q", session.branch);
  git("-C", worktree, "add", ".env");
  await denied();
  git("-C", worktree, "commit", "-qm", "tracked");
  git("-C", worktree, "rm", "--cached", ".env");
  await denied();
  assert.equal(readFileSync(file, "utf8"), after);
});
