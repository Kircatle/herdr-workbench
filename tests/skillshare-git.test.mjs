import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { GIT_STATUS, parseGitStatus, sourceLine } from "../packages/skillshare/mods/skillshare/model.js";
import { createRunner } from "../packages/skillshare/mods/skillshare/jobs.js";
import { operate } from "../packages/skillshare/mods/skillshare/operations.js";

// The simulated CLI writes real files in a checkout with a local upstream.
// It reports its source path so a regression to auto-push can find the repo.
const fakeCLI = `#!/bin/sh
set -eu
case " $* " in
  *" -p "*) [ "$(pwd -P)" = "$PROJECT" ]; scope=project ;;
  *" -g "*) scope=global ;;
  *) exit 41 ;;
esac
[ "$scope" = "$SCOPE" ] || exit 42
case "$1" in
  sync) echo '{}' ;;
  status) printf '%s\\n' "$STATUS" ;;
  install)
    mkdir -p "$SOURCE/alpha"
    echo v1 > "$SOURCE/alpha/SKILL.md"
    echo '{"version":1,"entries":{"alpha":{"source":"owner/repo","version":"1"}}}' > "$SOURCE/.metadata.json"
    echo '{"skills":["alpha"]}' ;;
  update)
    [ "$2" = --all ]
    echo v2 > "$SOURCE/alpha/SKILL.md"
    echo '{"version":1,"entries":{"alpha":{"source":"owner/repo","version":"2"}}}' > "$SOURCE/.metadata.json"
    echo '{"updated":1,"items":[{"name":"alpha","status":"updated"}]}' ;;
  uninstall)
    rm "$SOURCE/alpha/SKILL.md"
    rmdir "$SOURCE/alpha"
    echo '{"version":1,"entries":{}}' > "$SOURCE/.metadata.json"
    echo '{"removed":["alpha"]}' ;;
  disable) echo alpha > "$SOURCE/.skillignore"; echo '{"disabled":["alpha"]}' ;;
  enable) rm "$SOURCE/.skillignore"; echo '{"enabled":["alpha"]}' ;;
  *) exit 43 ;;
esac
`;

function fixture(t, { project = false, machine = null } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ss-library-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = project ? join(home, "sample project") : null;
  const source = project ? join(cwd, ".skillshare", "skills") : join(home, "custom library");
  const bare = join(home, "upstream.git");
  mkdirSync(source, { recursive: true });
  const env = {
    HOME: home, TMPDIR: home, PATH: `${home}:/usr/bin:/bin:/usr/sbin:/sbin`, LC_ALL: "C",
    GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    SOURCE: source, PROJECT: cwd ?? "", SCOPE: project ? "project" : "global",
    STATUS: JSON.stringify({ source: { path: source, exists: true } }),
  };
  writeFileSync(join(home, "skillshare"), fakeCLI, { mode: 0o755 });
  const git = (...args) => execFileSync("git", args, { env, cwd: source, encoding: "utf8" }).trimEnd();
  const remote = (...args) => git("-C", bare, ...args);
  git("init", "--quiet", "--bare", "-b", "shared", bare);
  git("init", "--quiet", "-b", "work");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(source, "README.md"), "original\n");
  git("add", "README.md");
  git("commit", "-qm", "Initial state");
  git("remote", "add", "mirror", bare);
  git("push", "-q", "-u", "mirror", "work:refs/heads/shared");
  const calls = [];
  const exec = (script, args, on) => new Promise((resolve, rejectExec) => {
    calls.push(on);
    const child = spawn("sh", ["-c", script, "test", ...args], { env, cwd: home, detached: true });
    let stdout = "", stderr = "";
    child.stdout.on("data", (s) => { stdout += s; });
    child.stderr.on("data", (s) => { stderr += s; });
    child.on("error", rejectExec);
    child.on("exit", (code) => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* group gone */ }
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
  const readText = (path) => readFile(path, "utf8").catch(() => null);
  const runner = createRunner({ exec, readText, pollMs: 20, budgetMs: 15000 });
  const job = async (args, expected) => {
    const r = await runner.job([...args, "--json", project ? "-p" : "-g"], { on: machine, cwd, sleep });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, JSON.stringify(expected) + "\n");
    assert.ok(calls.every((on) => on === machine));
  };
  const status = () => parseGitStatus(execFileSync("sh", ["-c", GIT_STATUS, "test", source], { cwd: home, env, encoding: "utf8" }));
  const head = git("rev-parse", "HEAD");
  const unchanged = () => {
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(remote("rev-parse", "shared"), head);
    assert.equal(remote("for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/shared");
  };
  return { source, git, job, status, unchanged };
}

const install = ["install", "owner/repo", "--kind", "skill"];
const installed = { skills: ["alpha"] };

test("library changes and sync stay local until publication is requested", async (t) => {
  const { source, git, job, status, unchanged } = fixture(t, { machine: "workstation" });
  writeFileSync(join(source, "README.md"), "staged\n");
  git("add", "README.md");
  writeFileSync(join(source, "README.md"), "unstaged\n");
  const staged = git("diff", "--cached");
  await job(install, installed);
  unchanged();
  const pending = status();
  assert.equal(pending.branch, "work");
  assert.equal(pending.upstream, "mirror/shared");
  assert.ok(pending.files.some((f) => f.path === "alpha/SKILL.md"));
  assert.equal(sourceLine(pending).warn, true);
  await job(["update", "--all"], { updated: 1, items: [{ name: "alpha", status: "updated" }] });
  assert.equal(readFileSync(join(source, "alpha/SKILL.md"), "utf8"), "v2\n");
  await job(["disable", "alpha"], { disabled: ["alpha"] });
  await job(["enable", "alpha"], { enabled: ["alpha"] });
  await job(["sync", "--all"], {});
  await job(["uninstall", "alpha"], { removed: ["alpha"] });
  unchanged();
  assert.equal(git("diff", "--cached"), staged);
  assert.equal(readFileSync(join(source, "README.md"), "utf8"), "unstaged\n");
});

test("project installs leave a reviewable change in the project library", async (t) => {
  const { job, status, unchanged } = fixture(t, { project: true });
  await job(install, installed);
  unchanged();
  assert.ok(status().files.some((f) => f.path === "alpha/SKILL.md"));
});

test("Sync and Commit and push invoke separate CLI commands", async () => {
  const calls = [];
  const io = {
    step() {},
    async job(args, { on }) {
      calls.push([on, args]);
      return { code: 0, stdout: "{}", stderr: "" };
    },
  };
  const on = "workstation";
  await operate({ op: "sync", scopes: ["global"], on }, io);
  assert.deepEqual(calls, [[on, ["sync", "--all", "--json", "-g"]]]);
  await operate({ op: "push", commit: true, message: "Reviewed changes", on }, io);
  assert.deepEqual(calls.slice(1), [[on, ["push", "-m", "Reviewed changes"]]]);
});
