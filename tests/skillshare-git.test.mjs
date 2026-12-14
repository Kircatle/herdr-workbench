import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { GIT_STATUS, parseGitStatus } from "../herdr-app/mods/skillshare/model.js";
import { createRunner } from "../herdr-app/mods/skillshare/jobs.js";

// A real shell and real Git. Only the CLI is simulated. Distinct paths and
// branches catch accidentally using the home directory, origin or main.
const fakeCLI = `#!/bin/sh
set -eu
case " $* " in
  *" -p "*) [ "$(pwd -P)" = "$PROJECT" ]; scope=project ;;
  *" -g "*) scope=global ;;
  *) exit 41 ;;
esac
[ "$scope" = "$SCOPE" ] || exit 42
case " $* " in *" --dry-run "*) echo '{"planned":[{"name":"alpha"}]}'; exit 0 ;; esac
case "$1" in
  status) printf '%s\\n' "$STATUS" ;;
  install)
    mkdir -p "$SOURCE/alpha"
    echo v1 > "$SOURCE/alpha/SKILL.md"
    echo '{"version":1,"entries":{"alpha":{"source":"owner/repo","version":"1"}}}' > "$SOURCE/.metadata.json"
    echo '{"skills":["alpha"]}' ;;
  update)
    [ "$2" = --all ] || [ "$2" = alpha ]
    if grep -q v2 "$SOURCE/alpha/SKILL.md"; then echo '{"updated":0}'; exit 0; fi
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

function fixture(t, { project = false, parent = false, upstream = true, machine = null } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ss-autopush-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = project ? join(home, "sample project") : null;
  const source = project ? join(cwd, ".skillshare", "skills") : join(home, "custom library");
  const repo = parent ? cwd : source, bare = join(home, "upstream.git");
  mkdirSync(source, { recursive: true });
  const env = {
    HOME: home, TMPDIR: home, PATH: `${home}:/usr/bin:/bin:/usr/sbin:/sbin`, LC_ALL: "C",
    GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    SOURCE: source, PROJECT: cwd ?? "", SCOPE: project ? "project" : "global",
    STATUS: JSON.stringify({ source: { path: source, exists: true } }),
  };
  writeFileSync(join(home, "skillshare"), fakeCLI, { mode: 0o755 });
  const git = (...args) => execFileSync("git", args, { env, cwd: repo, encoding: "utf8" }).trimEnd();
  const remote = (...args) => git("-C", bare, ...args);
  git("init", "--quiet", "--bare", "-b", "shared", bare);
  git("init", "--quiet", "-b", "work");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(repo, "README.md"), "original\n");
  git("add", "README.md");
  git("commit", "-qm", "Initial state");
  git("remote", "add", "mirror", bare);
  git("push", "-q", "-u", "mirror", "work:refs/heads/shared");
  if (!upstream) git("branch", "--unset-upstream");
  const reject = join(bare, "hooks", "reject");
  writeFileSync(join(bare, "hooks", "pre-receive"), "#!/bin/sh\necho attempt >> hooks/attempts\ntest ! -f hooks/reject\n", { mode: 0o755 });
  const attempts = () => {
    const file = join(bare, "hooks", "attempts");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").length : 0;
  };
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
    return r;
  };
  function published(n) {
    assert.equal(remote("rev-list", "--count", "shared"), String(n));
    assert.equal(remote("rev-parse", "shared"), git("rev-parse", "HEAD"));
    assert.equal(remote("for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/shared");
  }
  const status = () => execFileSync("sh", ["-c", GIT_STATUS, "test", source], { cwd: home, env, encoding: "utf8" });
  return { source, git, remote, job, published, reject, attempts, status };
}

const install = ["install", "owner/repo", "--kind", "skill"];
const installed = { skills: ["alpha"] };
const update = ["update", "--all"];
const updated = { updated: 1, items: [{ name: "alpha", status: "updated" }] };

test("install, update all, toggle and uninstall push only their changes to the configured upstream", async (t) => {
  const { source, git, remote, job, published, attempts } = fixture(t, { machine: "workstation" });
  writeFileSync(join(source, "README.md"), "staged\n");
  git("add", "README.md");
  writeFileSync(join(source, "README.md"), "unstaged\n");
  writeFileSync(join(source, "private draft.md"), "local only\n");
  const unrelated = () => [git("diff", "--cached"), git("diff"), git("status", "--porcelain")];
  const before = unrelated();
  await job([...install, "--dry-run"], { planned: [{ name: "alpha" }] });
  published(1);
  assert.equal(attempts(), 0);
  await job(install, installed);
  published(2);
  assert.equal(remote("show", "shared:alpha/SKILL.md"), "v1");
  await job(update, updated);
  published(3);
  assert.equal(remote("show", "shared:alpha/SKILL.md"), "v2");
  assert.equal(JSON.parse(remote("show", "shared:.metadata.json")).entries.alpha.version, "2");
  await job(update, { updated: 0 });
  published(3);
  await job(["disable", "alpha"], { disabled: ["alpha"] });
  published(4);
  assert.equal(remote("show", "shared:.skillignore"), "alpha");
  await job(["enable", "alpha"], { enabled: ["alpha"] });
  published(5);
  await job(["uninstall", "alpha"], { removed: ["alpha"] });
  published(6);
  assert.equal(remote("ls-tree", "-r", "--name-only", "shared"), ".metadata.json\nREADME.md");
  assert.equal(remote("show", "shared:README.md"), "original");
  assert.deepEqual(unrelated(), before);
  assert.equal(attempts(), 5);
});

test("a project source with its own Git checkout uses the project's source path", async (t) => {
  const { job, published } = fixture(t, { project: true });
  await job(install, installed);
  published(2);
});

test("a parent project's Git repository is never used as the skills repository", async (t) => {
  const { job, source, published, attempts, status } = fixture(t, { project: true, parent: true });
  assert.equal(parseGitStatus(status()).repo, false);
  await job(install, installed);
  assert.equal(readFileSync(join(source, "alpha/SKILL.md"), "utf8"), "v1\n");
  published(1);
  assert.equal(attempts(), 0);
});

test("a branch without an upstream does not publish to an arbitrary remote", async (t) => {
  const { job, source, remote, attempts, status } = fixture(t, { upstream: false });
  assert.equal(parseGitStatus(status()).destination, undefined);
  await job(install, installed);
  assert.ok(existsSync(join(source, "alpha/SKILL.md")));
  assert.equal(remote("rev-list", "--all", "--count"), "1");
  assert.equal(attempts(), 0);
});

test("a rejected push keeps the commit, preserves CLI output and retries on the next operation", async (t) => {
  const { job, git, remote, published, reject, attempts } = fixture(t);
  writeFileSync(reject, "");
  const result = await job(install, installed);
  assert.ok(typeof result.gitWarning === "string" && result.gitWarning.trim());
  assert.equal(attempts(), 1);
  assert.equal(remote("rev-list", "--count", "shared"), "1");
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  const saved = git("rev-parse", "HEAD");
  rmSync(reject);
  await job(update, updated);
  published(3);
  assert.equal(remote("rev-parse", "shared^"), saved);
  assert.equal(remote("show", "shared:alpha/SKILL.md"), "v2");
});

test("single update preserves local drafts and doesn't publish another user's commits", async (t) => {
  const { job, source, git, published, remote, attempts } = fixture(t);
  await job(install, installed);
  published(2);
  writeFileSync(join(source, "README.md"), "private\n");
  git("commit", "-qm", "Local work", "--", "README.md");
  writeFileSync(join(source, "alpha", "todo.txt"), "draft\n");
  const res = await job(["update", "alpha"], updated);
  assert.match(res.gitWarning, /earlier commits/);
  assert.equal(attempts(), 1);
  assert.equal(git("show", "HEAD:alpha/SKILL.md"), "v2");
  assert.equal(git("status", "--porcelain"), "?? alpha/todo.txt");
  assert.equal(remote("show", "shared:alpha/SKILL.md"), "v1");
});

test("only a safe repository label and the configured destination branch reach the panel", (t) => {
  const { git, status } = fixture(t);
  for (const url of ["git@example.test:acme/notes.git", "https://user:secret@example.test/acme/notes.git?token=test-only-value"]) {
    git("remote", "set-url", "--push", "mirror", url);
    const text = status();
    assert.doesNotMatch(text, /secret|example\.test|test-only-value/);
    const state = parseGitStatus(text);
    assert.equal(state.destination, "acme/notes");
    assert.equal(state.remoteBranch, "shared");
    assert.equal(state.branch, "work");
  }
});
