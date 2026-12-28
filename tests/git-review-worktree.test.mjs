import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/gitverse/mods/gitverse/review-worktree.js", import.meta.url);
const helper = readFileSync(new URL("../packages/spaces/mods/worktree-code/setup.py", import.meta.url), "utf8");
const repo = { owner: "team", repo: "example", remote: "origin",
  profile: { kind: "gitverse", site: "https://gitverse.ru", token: "secret-token", username: "secret-user" } };

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "review worktree ")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, "app repo");
  mkdirSync(cwd);
  const env = {
    HOME: home, TMPDIR: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(home, "not a remote"));
  writeFileSync(join(cwd, "app.js"), "main");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("switch", "-qc", "topic");
  writeFileSync(join(cwd, "app.js"), "review");
  writeFileSync(join(cwd, "data.lfs"), "pointer");
  writeFileSync(join(cwd, ".gitattributes"), "*.js filter=custom\n*.lfs filter=lfs\n");
  git("add", ".");
  git("update-index", "--add", "--cacheinfo", "160000," + base + ",submodule");
  git("commit", "-qm", "review");
  const sha = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  const ctx = { cwd, on: "build", space: 42 };
  const pr = { number: 7, head: { sha, ref: "secret-branch" } };
  const state = { calls: [], raw: null };
  const { prepareWorktree, fastForwardWorktree } = functionsFrom(mod, {
    shared: key => key === "worktree-code.rules" ? state.rules : null,
    appHome: () => "/profile", readTextFile: async path => {
      if (path === "/profile/mods/worktree-code/setup.py") return state.noHelper ? null : helper;
      assert.equal(path, "/profile/settings.json");
      return state.raw;
    },
    exec: async (cmd, args, options) => {
      state.calls.push({ cmd, args, options });
      const r = spawnSync(cmd, args, { cwd: options.cwd, env, encoding: "utf8", timeout: 20000 });
      state.calls.at(-1).stdout = r.stdout;
      state.calls.at(-1).stderr = r.stderr;
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
  }, ["prepareWorktree", "fastForwardWorktree"]);
  const prepare = (where = ctx, request = pr, project = repo) => prepareWorktree(where, project, request);
  const environment = (copyEnv, where = ctx, request = pr) => prepareWorktree(where, repo, request, { copyEnv });
  const verify = (existingPath, request = pr) => prepareWorktree(ctx, repo, request, { existingPath });
  const advance = ({ path, branch }, next, previous = pr, source = ctx) =>
    fastForwardWorktree(source, repo, previous, next, { existingPath: path, branch });
  function revision(files = { "app.js": "updated" }, parent = pr) {
    git("switch", "-q", "--detach", parent.head.sha);
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), contents);
    }
    git("add", "-f", "--", ...Object.keys(files));
    git("commit", "-qm", "update");
    const next = git("rev-parse", "HEAD");
    git("switch", "-q", "main");
    return { ...pr, head: { ...pr.head, sha: next } };
  }
  return { home, cwd, ctx, git, base, sha, pr, env, state, prepare, environment, verify, advance, revision };
}

test("Fast-forward recognizes environment links inherited from a sibling worktree", async t => {
  const { home, cwd, ctx, git, pr, environment, revision, advance } = fixture(t);
  const next = revision();
  const sibling = join(home, "sibling");
  git("worktree", "add", "--detach", sibling, "HEAD");
  for (const name of ["venv", ".venv"]) {
    mkdirSync(join(cwd, name));
    symlinkSync(join(cwd, name), join(sibling, name));
  }
  const source = { ...ctx, cwd: sibling };
  const work = await environment(false, source);
  await advance(work, next, pr, source);
  assert.equal(git("-C", work.path, "rev-parse", "HEAD"), next.head.sha);
  assert.equal(realpathSync(join(work.path, ".venv")), join(cwd, ".venv"));
  const later = revision({ "app.js": "another change" }, next);
  unlinkSync(join(work.path, "venv"));
  symlinkSync(home, join(work.path, "venv"));
  await assert.rejects(advance(work, later, next, source), /local changes/);
  assert.equal(git("-C", work.path, "rev-parse", "HEAD"), next.head.sha);
});

test("Fast-forward preserves the review folder, private setup and source checkout across repeated updates", async t => {
  const { cwd, git, pr, sha, state, environment, verify, revision, advance } = fixture(t);
  const next = revision(), later = revision({ "app.js": "another update" }, next);
  writeFileSync(join(cwd, ".env"), "fixture-only");
  mkdirSync(join(cwd, ".venv"));
  mkdirSync(join(cwd, "venv"));
  const work = await environment(false);
  const { path, branch } = work;
  const admin = git("-C", path, "rev-parse", "--absolute-git-dir");
  const marker = join(admin, "herdr-review-branch");
  writeFileSync(join(path, ".env"), "edited locally");
  unlinkSync(join(path, "venv"));
  writeFileSync(join(cwd, ".git/info/exclude"), "node_modules/\n");
  mkdirSync(join(path, "node_modules"));
  writeFileSync(join(path, "node_modules/keep"), "keep");
  writeFileSync(join(cwd, "app.js"), "original edit");
  const index = readFileSync(join(cwd, ".git/index"));
  for (const [from, to] of [[pr, next], [pr, next], [next, later]]) {
    const result = await advance(work, to, from);
    assert.deepEqual({ ...result }, { path, branch, env: "ready" });
    assert.equal(git("-C", path, "rev-parse", "HEAD"), to.head.sha);
    assert.equal(readFileSync(marker, "utf8"), "refs/heads/" + branch + " " + to.head.sha + "\n");
    assert.equal(readFileSync(join(admin, "herdr-review-origin"), "utf8"), sha + "\n");
    assert.deepEqual({ ...await verify(path, to) }, { ...result });
  }
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "another update");
  assert.equal(readFileSync(join(path, ".env"), "utf8"), "edited locally");
  assert.equal(readFileSync(join(path, "node_modules/keep"), "utf8"), "keep");
  assert.equal(realpathSync(join(path, ".venv")), join(cwd, ".venv"));
  assert.equal(existsSync(join(path, "venv")), false);
  assert.equal(git("branch", "--show-current"), "main");
  assert.deepEqual(readFileSync(join(cwd, ".git/index")), index);
  assert.equal(readFileSync(join(cwd, "app.js"), "utf8"), "original edit");
  assert.doesNotMatch(JSON.stringify(state.calls), /fixture-only|edited locally|secret-/);
});

test("Fast-forward refuses dirty files, staged changes, untracked files and local commits even on the incoming history", async t => {
  const { git, sha, environment, revision, advance } = fixture(t);
  const middle = revision(), next = revision({ "app.js": "final" }, middle);
  const work = await environment(false);
  const app = join(work.path, "app.js"), local = join(work.path, "notes.txt");
  const run = (...args) => git("-C", work.path, ...args);
  writeFileSync(local, "keep");
  await assert.rejects(advance(work, next), /untracked/);
  assert.equal(readFileSync(local, "utf8"), "keep");
  unlinkSync(local);
  writeFileSync(app, "editing");
  await assert.rejects(advance(work, next), /local changes/);
  run("update-index", "--assume-unchanged", "app.js");
  await assert.rejects(advance(work, next), /local changes/);
  run("update-index", "--no-assume-unchanged", "app.js");
  run("add", "app.js");
  const staged = run("ls-files", "--stage");
  await assert.rejects(advance(work, next), /local changes/);
  assert.equal(run("ls-files", "--stage"), staged);
  assert.equal(readFileSync(app, "utf8"), "editing");
  assert.equal(run("rev-parse", "HEAD"), sha);
  run("restore", "--source=HEAD", "--staged", "--worktree", "app.js");
  run("merge", "--ff-only", "-q", middle.head.sha);
  await assert.rejects(advance(work, next), /local commits/);
  assert.equal(run("rev-parse", "HEAD"), middle.head.sha);
  assert.equal(readFileSync(app, "utf8"), "updated");
});

test("Fast-forward checks the verified branch, folder and original revision before making changes", async t => {
  const { cwd, git, base, sha, pr, environment, verify, revision, advance } = fixture(t);
  const next = revision(), rewritten = revision({ "other.js": "force push" }, { head: { sha: base } });
  const work = await environment(false);
  const { path, branch } = work;
  const admin = git("-C", path, "rev-parse", "--absolute-git-dir");
  const binding = join(admin, "herdr-review-branch");
  await assert.rejects(advance(work, rewritten), /fast-forward/);
  await assert.rejects(advance(work, { ...pr, head: { sha: "f".repeat(40) } }), /missing locally/);
  const blob = git("rev-parse", next.head.sha + ":app.js");
  const file = join(cwd, ".git/objects", blob.slice(0, 2), blob.slice(2));
  renameSync(file, file + ".missing");
  await assert.rejects(advance(work, next), /missing locally/);
  renameSync(file + ".missing", file);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "review");
  await assert.rejects(advance({ path: cwd, branch }, next), /worktree/);
  await assert.rejects(advance({ path, branch: branch + "-2" }, next), /branch/);
  await assert.rejects(advance(work, { ...next, number: 8 }), /revision/);
  for (const name of ["MERGE_HEAD", "index.lock", "rebase-merge", "CHERRY_PICK_HEAD", "BISECT_START"]) {
    writeFileSync(join(admin, name), sha + "\n");
    await assert.rejects(advance(work, next), /in progress/);
    unlinkSync(join(admin, name));
  }
  writeFileSync(binding, "refs/heads/" + branch + " " + base + "\n");
  await assert.rejects(advance(work, next), /worktree/);
  writeFileSync(binding, "refs/heads/" + branch + " " + sha + "\n");
  git("-C", path, "switch", "-qc", "elsewhere");
  await assert.rejects(advance(work, next), /branch/);
  assert.equal(git("-C", path, "branch", "--show-current"), "elsewhere");
  assert.equal(git("rev-parse", branch), sha);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "review");
  git("-C", path, "switch", "-q", branch);
  await advance(work, next);
  writeFileSync(join(admin, "herdr-review-origin"), base + "\n");
  await assert.rejects(verify(path, next), /worktree/);
});

test("Ignored files, secret copies and linked environments block overlapping incoming changes", async t => {
  const { cwd, git, sha, environment, revision, advance } = fixture(t);
  const env = revision({ ".env": "upstream" }), link = revision({ ".venv/bin/new": "upstream" });
  const cache = revision({ "cache/output": "upstream" });
  writeFileSync(join(cwd, ".env"), "local");
  mkdirSync(join(cwd, ".venv"));
  writeFileSync(join(cwd, ".git/info/exclude"), ".env\n.venv\ncache/\n");
  const work = await environment(false);
  const { path } = work;
  mkdirSync(join(path, "cache"));
  writeFileSync(join(path, "cache/output"), "keep");
  for (const next of [env, link, cache]) {
    await assert.rejects(advance(work, next), /overwrite/);
    assert.equal(git("-C", path, "rev-parse", "HEAD"), sha);
    assert.equal(readFileSync(join(path, ".env"), "utf8"), "local");
    assert.equal(realpathSync(join(path, ".venv")), join(cwd, ".venv"));
    assert.equal(existsSync(join(cwd, ".venv/bin/new")), false);
    assert.equal(readFileSync(join(path, "cache/output"), "utf8"), "keep");
  }
});

test("Fast-forward honors custom worktree files, masks project code and never recurses into submodules", async t => {
  const { home, cwd, git, state, environment, revision, advance } = fixture(t);
  const next = revision({ "app.js": "changed", "data.lfs": "another pointer" });
  state.rules = { copy: ["local/config"], link: ["tools"] };
  mkdirSync(join(cwd, "tools"));
  mkdirSync(join(cwd, "local"));
  writeFileSync(join(cwd, "local/config"), "copied");
  const work = await environment(false);
  const { path } = work;
  writeFileSync(join(path, "local/config"), "kept");
  const script = 'echo ran >>"$HOME/executed"\nexit 1\n';
  for (const name of ["post-checkout", "post-merge", "post-index-change", "reference-transaction"])
    writeFileSync(join(cwd, ".git", "hooks", name), "#!/bin/sh\n" + script, { mode: 0o700 });
  for (const key of ["filter.custom.clean", "filter.custom.smudge", "filter.lfs.process",
    "merge.custom.driver", "diff.external", "core.fsmonitor"])
    git("config", key, script);
  git("config", "filter.custom.required", "true");
  git("config", "filter.lfs.required", "true");
  git("config", "submodule.recurse", "true");
  git("config", "merge.autoStash", "true");
  await advance(work, next);
  assert.equal(existsSync(join(home, "executed")), false);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "changed");
  assert.equal(readFileSync(join(path, "data.lfs"), "utf8"), "another pointer");
  assert.equal(readFileSync(join(path, "local/config"), "utf8"), "kept");
  assert.equal(realpathSync(join(path, "tools")), join(cwd, "tools"));
  assert.equal(existsSync(join(path, "submodule/.git")), false);
});

test("Fast-forward failures leave the old checkout and binding usable without a hard reset", async t => {
  const { cwd, home, env, git, sha, environment, verify, revision, advance } = fixture(t);
  const next = revision();
  const work = await environment(false);
  const { path, branch } = work;
  const refLock = join(cwd, ".git/refs/heads", branch + ".lock");
  const admin = git("-C", path, "rev-parse", "--absolute-git-dir");
  const marker = join(admin, "herdr-review-branch");
  const check = async () => {
    assert.equal(git("-C", path, "rev-parse", "HEAD"), sha);
    assert.equal(readFileSync(marker, "utf8"), "refs/heads/" + branch + " " + sha + "\n");
    assert.equal(readFileSync(join(path, "app.js"), "utf8"), "review");
    assert.equal(git("-C", path, "status", "--porcelain"), "");
    assert.equal(existsSync(marker + ".lock"), false);
    assert.equal(existsSync(refLock), false);
    assert.equal((await verify(path)).branch, branch);
  };
  writeFileSync(refLock, "busy");
  await assert.rejects(advance(work, next), /fast-forward/);
  assert.equal(readFileSync(refLock, "utf8"), "busy");
  unlinkSync(refLock);
  await check();
  const bin = join(home, "bin"), realPath = env.PATH;
  mkdirSync(bin);
  for (const failure of [
    '*" read-tree -m -u "*) case " $* " in *" -n "*) ;; *) exit 1 ;; esac ;;',
    '*" update-ref --stdin "*) while read -r step; do case "$step" in start|prepare) echo "$step: ok" ;; commit) exit 1 ;; esac; done ;;',
  ]) {
    writeFileSync(join(bin, "git"), '#!/bin/sh\ncase " $* " in\n' + failure + '\nesac\n' +
      'PATH=${PATH#*:} exec git "$@"\n', { mode: 0o700 });
    env.PATH = bin + ":" + realPath;
    await assert.rejects(advance(work, next), /fast-forward/);
    env.PATH = realPath;
    await check();
  }
  await advance(work, next);
  assert.equal(git("-C", path, "rev-parse", "HEAD"), next.head.sha);
});

test("A suffixed branch already at the new tip is rebound without restoring deleted setup files", async t => {
  const { cwd, git, environment, verify, revision, advance } = fixture(t);
  const next = revision();
  const original = await environment(false);
  git("worktree", "remove", original.path);
  writeFileSync(join(cwd, ".env"), "private");
  mkdirSync(join(cwd, "venv"));
  const work = await environment(false);
  assert.equal(work.branch, original.branch + "-2");
  unlinkSync(join(work.path, ".env"));
  unlinkSync(join(work.path, "venv"));
  git("-C", work.path, "merge", "--ff-only", "-q", next.head.sha);
  const advanced = await advance(work, next);
  assert.deepEqual({ ...advanced }, { path: work.path, branch: work.branch, env: "available" });
  assert.deepEqual({ ...await verify(work.path, next) }, { ...advanced });
  for (const name of [".env", "venv"]) assert.equal(existsSync(join(work.path, name)), false);
});

test("Preparing a review shares concurrent requests, branches at the exact commit and reuses dirty linked trees", async t => {
  const { home, cwd, ctx, git, sha, state, prepare } = fixture(t);
  writeFileSync(join(cwd, "app.js"), "staged");
  git("add", "app.js");
  writeFileSync(join(cwd, "app.js"), "working");
  const index = readFileSync(join(cwd, ".git", "index"));
  const refs = git("for-each-ref");
  const [path, same] = await Promise.all([prepare(), prepare({ ...ctx, space: 5 })]);
  assert.equal(path, same);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].cmd, "python3");
  assert.equal(state.calls[0].options.on, "build");
  assert.equal(state.calls[0].options.cwd, cwd);
  assert.doesNotMatch(JSON.stringify(state.calls), /secret-/);
  assert.equal(dirname(path), join(home, ".herdr", "worktrees", "app repo"));
  assert.ok(basename(path).startsWith("pr-7-" + sha.slice(0, 12) + "-"));
  assert.equal(git("-C", path, "rev-parse", "HEAD"), sha);
  const ref = "refs/heads/herdr/" + basename(path);
  assert.equal(git("-C", path, "rev-parse", "--symbolic-full-name", "HEAD"), ref);
  assert.equal(git("-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"), join(cwd, ".git"));
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "review");
  writeFileSync(join(path, "app.js"), "developer edit");
  writeFileSync(join(path, "untracked"), "keep");
  assert.equal(await prepare({ ...ctx, cwd: path }), path);
  assert.equal(await prepare(), path);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "developer edit");
  assert.equal(readFileSync(join(path, "untracked"), "utf8"), "keep");
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(git("for-each-ref").split("\n").filter(line => !line.endsWith("\t" + ref)).join("\n"), refs);
  assert.deepEqual(readFileSync(join(cwd, ".git", "index")), index);
  assert.equal(readFileSync(join(cwd, "app.js"), "utf8"), "working");
});

test("Review branches retain local commits, staged changes and working files across prepare and restore", async t => {
  const { git, base, sha, prepare, verify, environment } = fixture(t);
  const { path, branch } = await environment(false);
  assert.equal(branch, "herdr/" + basename(path));
  const admin = git("-C", path, "rev-parse", "--absolute-git-dir");
  assert.equal(readFileSync(join(admin, "herdr-review-branch"), "utf8"), "refs/heads/" + branch + " " + sha + "\n");
  writeFileSync(join(path, "app.js"), "local fix");
  git("-C", path, "commit", "-am", "local fix");
  const tip = git("-C", path, "rev-parse", "HEAD");
  assert.notEqual(tip, sha);
  writeFileSync(join(path, "app.js"), "staged fix");
  git("-C", path, "add", "app.js");
  writeFileSync(join(path, "app.js"), "working fix");
  const index = readFileSync(join(admin, "index"));
  assert.equal(await prepare(), path);
  assert.deepEqual({ ...await verify(path) }, { path, branch, env: "missing" });
  assert.equal(git("-C", path, "rev-parse", "HEAD"), tip);
  assert.equal(git("rev-parse", branch), tip);
  assert.equal(git("rev-parse", "topic"), sha);
  assert.equal(git("rev-parse", "HEAD"), base);
  assert.deepEqual(readFileSync(join(admin, "index")), index);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "working fix");
});

test("Legacy detached reviews keep local commits and dirty files when attaching a new branch on older Git", async t => {
  const { home, env, git, sha, prepare, verify } = fixture(t);
  const path = await prepare();
  const original = "herdr/" + basename(path);
  const admin = git("-C", path, "rev-parse", "--absolute-git-dir");
  git("-C", path, "switch", "-q", "--detach");
  renameSync(join(admin, "herdr-review-branch"), join(admin, "old-marker"));
  // Keep the matching original ref and a dangling symbolic ref. Neither
  // belongs to this detached checkout now that its binding is missing.
  git("symbolic-ref", "refs/heads/" + original + "-2", "refs/heads/missing");
  writeFileSync(join(path, "app.js"), "legacy fix");
  git("-C", path, "commit", "-am", "detached fix");
  const tip = git("-C", path, "rev-parse", "HEAD");
  writeFileSync(join(path, "app.js"), "pending");
  git("-C", path, "add", "app.js");
  writeFileSync(join(path, "app.js"), "developer edit");
  writeFileSync(join(path, "untracked"), "keep");
  const index = readFileSync(join(admin, "index"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), '#!/bin/sh\ncase " $* " in *" update-ref --stdin "*)\n' +
    '  echo "fatal: unknown command: symref-update HEAD" >&2\n  exit 128;;\nesac\n' +
    'PATH=${PATH#*:} exec git "$@"\n', { mode: 0o700 });
  env.PATH = bin + ":" + env.PATH;
  assert.equal((await verify(path)).branch, original + "-3");
  assert.equal(await prepare(), path);
  assert.equal(git("-C", path, "branch", "--show-current"), original + "-3");
  assert.equal(git("rev-parse", original + "-3"), tip);
  assert.equal(git("rev-parse", original), sha);
  assert.equal(git("symbolic-ref", "refs/heads/" + original + "-2"), "refs/heads/missing");
  assert.deepEqual(readFileSync(join(admin, "index")), index);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "developer edit");
  assert.equal(readFileSync(join(path, "untracked"), "utf8"), "keep");
});

test("Missing and stale bindings, and commits outside the reviewed history, cannot authorize reuse", async t => {
  const { git, base, sha, prepare, verify } = fixture(t);
  const path = await prepare(), ref = "refs/heads/herdr/" + basename(path);
  const marker = join(git("-C", path, "rev-parse", "--absolute-git-dir"), "herdr-review-branch");
  renameSync(marker, marker + ".saved");
  await assert.rejects(prepare(), /worktree/);
  writeFileSync(marker, ref + " " + base + "\n");
  await assert.rejects(verify(path), /worktree/);
  renameSync(marker + ".saved", marker);
  git("update-ref", ref, base, sha);
  await assert.rejects(prepare(), /worktree/);
  await assert.rejects(verify(path), /worktree/);
  assert.equal(git("rev-parse", ref), base);
  git("-C", path, "switch", "-q", "--detach", base);
  renameSync(marker, marker + ".saved");
  await assert.rejects(prepare(), /worktree/);
  assert.equal(git("-C", path, "rev-parse", "--symbolic-full-name", "HEAD"), "HEAD");
});

test("Configured review paths distinguish clones, requests and revisions, including preparation from a linked worktree", async t => {
  const { cwd, home, ctx, pr, base, git, state, prepare } = fixture(t);
  const clone = join(home, "another", basename(cwd));
  cpSync(cwd, clone, { recursive: true });
  const directory = join(home, "my projects");
  state.raw = JSON.stringify({ worktrees: { directory } });
  const first = await prepare();
  const another = await prepare({ cwd: clone, on: null });
  const second = await prepare({ ...ctx, cwd: first }, { ...pr, number: 8 });
  const earlier = await prepare(ctx, { ...pr, head: { sha: base } });
  const mr = await prepare(ctx, pr, { ...repo, profile: { ...repo.profile, kind: "gitlab" } });
  assert.equal(new Set([first, another, second, earlier, mr]).size, 5);
  for (const path of [first, another, second, earlier, mr]) assert.equal(dirname(path), join(directory, basename(cwd)));
  assert.match(git("-C", mr, "branch", "--show-current"), /^herdr\/mr-7-[a-f0-9]{12}-[a-f0-9]{16}$/);
  assert.equal(state.calls[1].options.on, null);
  assert.equal(readFileSync(join(earlier, "app.js"), "utf8"), "main");

  // The original registration still names this path and SHA, but the
  // checkout now points back to a different clone of the same project.
  const foreign = readFileSync(join(another, ".git"), "utf8");
  writeFileSync(join(first, ".git"), foreign);
  await assert.rejects(prepare(), /worktree|checkout/);
  assert.equal(readFileSync(join(first, ".git"), "utf8"), foreign);
});

test("Preparing a PR never runs checkout hooks, external filters, or recursive submodule checkout", async t => {
  const { cwd, home, git, sha, base, prepare } = fixture(t);
  const marker = join(home, "executed");
  git("replace", sha, base);
  const script = 'echo ran >>"$HOME/executed"\nexit 1\n';
  for (const name of ["post-checkout", "post-index-change", "reference-transaction"])
    writeFileSync(join(cwd, ".git", "hooks", name), "#!/bin/sh\n" + script, { mode: 0o700 });
  git("config", "submodule.recurse", "true");
  git("config", "filter.custom.smudge", script);
  git("config", "filter.custom.required", "true");
  git("config", "filter.lfs.process", script);
  git("config", "filter.lfs.required", "true");
  const path = await prepare();
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "review");
  assert.equal(readFileSync(join(path, "data.lfs"), "utf8"), "pointer");
  assert.equal(existsSync(join(path, "submodule", ".git")), false);
  assert.equal(existsSync(marker), false);
});

test("Worktree creation refuses an absent object even when a local branch looks like the requested SHA", async t => {
  const { ctx, git, prepare, home } = fixture(t);
  const missing = "a".repeat(40);
  git("update-ref", "refs/heads/" + missing, "HEAD");
  await assert.rejects(prepare(ctx, { number: 44, head: { sha: missing } }), /Refresh/);
  assert.equal(existsSync(join(home, ".herdr")), false);
});

test("Review worktrees never reset attached branches, changed HEADs, missing folders or unrelated paths", async t => {
  const { cwd, home, git, base, state, prepare } = fixture(t);
  const path = await prepare();
  const admin = git("-C", path, "rev-parse", "--absolute-git-dir");
  const marker = join(admin, "herdr-review-ready");
  renameSync(marker, marker + ".pending");
  await assert.rejects(prepare(), /incomplete/);
  renameSync(marker + ".pending", marker);
  git("-C", path, "switch", "-qc", "keep");
  await assert.rejects(prepare(), /worktree/);
  assert.equal(git("-C", path, "branch", "--show-current"), "keep");
  git("-C", path, "switch", "-q", "--detach", base);
  await assert.rejects(prepare(), /worktree/);
  assert.equal(git("-C", path, "rev-parse", "HEAD"), base);
  renameSync(path, path + ".moved");
  await assert.rejects(prepare(), /worktree/);
  assert.equal(existsSync(path), false);

  const occupied = join(home, "occupied");
  state.raw = JSON.stringify({ worktrees: { directory: occupied } });
  const conflict = join(occupied, basename(cwd), basename(path));
  mkdirSync(conflict, { recursive: true });
  await assert.rejects(prepare(), /worktree/);
  assert.equal(existsSync(join(conflict, ".git")), false);
  writeFileSync(join(conflict, "private"), "untouched");
  await assert.rejects(prepare(), /worktree/);
  assert.equal(readFileSync(join(conflict, "private"), "utf8"), "untouched");
  const alias = join(home, "alias");
  symlinkSync(cwd, alias);
  for (const directory of [cwd, alias, "relative"]) {
    state.raw = JSON.stringify({ worktrees: { directory } });
    await assert.rejects(prepare(), /worktrees\.directory/);
  }
  assert.equal(existsSync(join(cwd, basename(cwd))), false);
});

test("Invalid requests never start a process and host failures exclude diagnostic output", async () => {
  let calls = 0, reply;
  const { prepareWorktree } = functionsFrom(mod, {
    appHome: () => "/profile", shared: () => null, readTextFile: async () => null,
    exec() { calls++; if (!reply) throw new Error("secret"); return reply; },
  }, ["prepareWorktree"]);
  const ctx = { cwd: "/project", on: null }, pr = { number: 1, head: { sha: "a".repeat(40) } };
  await assert.rejects(prepareWorktree(ctx, { ...repo, remote: null }, pr), /remote/);
  await assert.rejects(prepareWorktree(ctx, repo, { ...pr, number: -1 }), /revision/);
  await assert.rejects(prepareWorktree(ctx, repo, { ...pr, head: { sha: "--orphan" } }), /revision/);
  assert.equal(calls, 0);
  await assert.rejects(prepareWorktree(ctx, repo, pr), e => /Python 3/.test(e.message) && !e.message.includes("secret"));
  for (const code of [0, 3, 6, 127]) {
    reply = { code, stdout: "secret", stderr: "secret" };
    await assert.rejects(prepareWorktree(ctx, repo, pr), e => !e.message.includes("secret"));
  }
});

test("Copy once can still add a missing .env privately and preserves edits on subsequent visits", async t => {
  const { cwd, ctx, state, prepare, environment } = fixture(t);
  const nested = join(cwd, "nested");
  mkdirSync(nested);
  writeFileSync(join(nested, ".env"), "IGNORE_NESTED=1");
  const where = { ...ctx, cwd: nested };
  const { path, env } = await environment(true, where);
  assert.equal(env, "missing");
  const src = join(cwd, ".env"), dst = join(path, ".env");
  const sample = Buffer.from("DEMO_ONLY=fixture-value\r\nLANGUAGE=тест\n");
  writeFileSync(src, sample);
  chmodSync(src, 0o644);
  writeFileSync(join(cwd, ".env.local"), "IGNORE_SIBLING=1");
  const [legacy, check] = await Promise.all([prepare(where), environment(false, where)]);
  assert.equal(legacy, path);
  const branch = "herdr/" + basename(path);
  assert.deepEqual({ ...check }, { path, env: "available", branch });
  assert.equal((await environment("true", where)).env, "available");
  assert.ok(!existsSync(dst));
  assert.equal((await environment(true, { ...ctx, cwd: path })).env, "missing");
  const [copy, duplicate] = await Promise.all([environment(true, where), environment(true, where)]);
  assert.equal(copy, duplicate);
  assert.deepEqual({ ...copy }, { path, env: "ready", branch });
  assert.equal(statSync(dst).mode & 0o777, 0o600);
  assert.equal(statSync(dst).nlink, 1);
  assert.equal(statSync(src).mode & 0o777, 0o644);
  assert.deepEqual(readFileSync(dst), sample);
  assert.ok(!existsSync(join(path, ".env.local")));
  writeFileSync(dst, "developer edit");
  assert.equal((await environment(true, where)).env, "ready");
  assert.equal((await environment(false, { ...ctx, cwd: path })).env, "ready");
  assert.equal(readFileSync(dst, "utf8"), "developer edit");
  assert.deepEqual(readFileSync(src), sample);
  assert.doesNotMatch(JSON.stringify(state.calls), /fixture-value|IGNORE_NESTED|IGNORE_SIBLING|developer edit/);
  for (const call of state.calls) {
    assert.ok(!call.args.includes(src) && !call.args.includes(dst));
    assert.equal(call.options.on, "build");
  }
});

test("Source and destination symlinks, hardlinks, public destinations and staged files are blocked without writes", async t => {
  const { home, cwd, git, prepare, environment } = fixture(t);
  const path = await prepare();
  const src = join(cwd, ".env"), dst = join(path, ".env");
  const foreign = join(home, "unrelated");
  writeFileSync(foreign, "keep this", { mode: 0o600 });
  for (const name of [src, dst]) {
    for (const link of [symlinkSync, linkSync]) {
      link(foreign, name);
      assert.equal((await environment(true)).env, "blocked");
      assert.equal(readFileSync(foreign, "utf8"), "keep this");
      if (name === src) assert.ok(!existsSync(dst));
      renameSync(name, name + "." + link.name);
    }
    writeFileSync(name, "local fixture");
    chmodSync(name, name === src ? 0o666 : 0o644);
    assert.equal((await environment(true)).env, "blocked");
    assert.equal(readFileSync(name, "utf8"), "local fixture");
    chmodSync(name, 0o600);
    git("-C", dirname(name), "add", "--", ".env");
    assert.equal((await environment(true)).env, "blocked");
    if (name === src) {
      assert.ok(!existsSync(dst));
      git("restore", "--staged", "--", ".env");
    }
  }
  renameSync(dst, dst + ".moved");
  assert.equal((await environment(true)).env, "blocked");
  assert.ok(!existsSync(dst));
});

test("A committed .env remains blocked after staged removal and an index error leaves the worktree usable", async t => {
  const { cwd, ctx, git, prepare, environment } = fixture(t);
  const clean = await prepare();
  const admin = git("-C", clean, "rev-parse", "--absolute-git-dir");
  writeFileSync(join(admin, "index"), "invalid index fixture");
  assert.deepEqual({ ...await environment(true) }, { path: clean, env: "error", branch: "herdr/" + basename(clean) });
  assert.equal(await prepare(), clean);

  writeFileSync(join(cwd, ".env"), "committed fixture");
  git("add", "--", ".env");
  git("commit", "-qm", "tracked configuration");
  const request = { number: 8, head: { sha: git("rev-parse", "HEAD") } };
  git("switch", "-q", "topic");
  writeFileSync(join(cwd, ".env"), "local only");
  const { path, env } = await environment(true, ctx, request);
  assert.equal(env, "blocked");
  assert.equal(readFileSync(join(path, ".env"), "utf8"), "committed fixture");
  renameSync(join(path, ".env"), join(path, "backup"));
  git("-C", path, "add", "-u", "--", ".env");
  assert.equal((await environment(true, ctx, request)).env, "blocked");
  git("-C", path, "commit", "-qm", "remove tracked configuration");
  assert.equal((await environment(true, ctx, request)).env, "blocked");
  assert.ok(!existsSync(join(path, ".env")));
});

test("A tracked .env in a local review commit blocks copying after staged removal", async t => {
  const { cwd, git, prepare, environment } = fixture(t);
  const path = await prepare();
  writeFileSync(join(cwd, ".env"), "local only");
  writeFileSync(join(path, ".env"), "tracked fixture");
  git("-C", path, "add", ".env");
  git("-C", path, "commit", "-qm", "tracked configuration");
  renameSync(join(path, ".env"), join(path, "backup"));
  git("-C", path, "add", "-u", "--", ".env");
  assert.equal((await environment(true)).env, "blocked");
  assert.equal(existsSync(join(path, ".env")), false);
});

test("Restoring a review validates the pinned path without recreating a removed checkout or copying .env", async t => {
  const { cwd, git, sha, prepare, environment, verify } = fixture(t);
  const path = await prepare();
  writeFileSync(join(cwd, ".env"), "LOCAL=test");
  assert.equal((await verify(path)).path, path);
  assert.equal(existsSync(join(path, ".env")), false);
  await assert.rejects(verify(cwd), /worktree/);
  writeFileSync(join(path, "app.js"), "commit to keep");
  git("-C", path, "commit", "-am", "developer change");
  const tip = git("-C", path, "rev-parse", "HEAD");
  const branch = git("-C", path, "branch", "--show-current");
  git("worktree", "remove", path);
  git("pack-refs", "--all", "--prune");
  await assert.rejects(verify(path), /worktree/);
  assert.equal(existsSync(path), false);
  assert.deepEqual({ ...await environment(false) }, { path, branch: branch + "-2", env: "ready" });
  assert.equal((await verify(path)).branch, branch + "-2");
  assert.equal(git("rev-parse", branch), tip);
  assert.equal(git("-C", path, "rev-parse", "HEAD"), sha);
  assert.equal(readFileSync(join(path, "app.js"), "utf8"), "review");
});

test("New review worktrees copy .env once, link both environments and leave later edits and removals alone", async t => {
  const { cwd, state, environment, verify } = fixture(t);
  writeFileSync(join(cwd, ".env"), "review-fixture-only");
  for (const name of [".venv", "venv"]) mkdirSync(join(cwd, name));
  const { path, env, warning } = await environment(false);
  assert.equal(env, "ready");
  assert.equal(warning, undefined);
  assert.equal(statSync(join(path, ".env")).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(path, ".env"), "utf8"), "review-fixture-only");
  for (const name of [".venv", "venv"])
    assert.equal(realpathSync(join(path, name)), join(cwd, name));
  unlinkSync(join(path, ".venv"));
  writeFileSync(join(path, ".env"), "modified in review");
  await environment(false);
  await verify(path);
  assert.equal(existsSync(join(path, ".venv")), false);
  assert.equal(readFileSync(join(path, ".env"), "utf8"), "modified in review");
  assert.equal(readFileSync(join(cwd, ".env"), "utf8"), "review-fixture-only");
  assert.doesNotMatch(JSON.stringify(state.calls), /review-fixture-only|modified in review/);
});

test("New PRs respect shared custom rules, disabled defaults and a subsequent explicit Copy once", async t => {
  const { cwd, ctx, pr, state, environment } = fixture(t);
  writeFileSync(join(cwd, ".env"), "override example");
  mkdirSync(join(cwd, ".venv"));
  mkdirSync(join(cwd, "local"));
  writeFileSync(join(cwd, "local", "custom"), "custom example");
  state.rules = { copy: [], link: [] };
  const first = await environment(false);
  assert.equal(first.env, "available");
  assert.equal(existsSync(join(first.path, ".env")), false);
  assert.equal(existsSync(join(first.path, ".venv")), false);
  assert.equal((await environment(true)).env, "ready");
  state.rules = { copy: ["local/custom"], link: [".venv"] };
  const second = await environment(false, ctx, { ...pr, number: 8 });
  assert.equal(second.env, "available");
  assert.equal(second.warning, undefined);
  assert.equal(realpathSync(join(second.path, ".venv")), join(cwd, ".venv"));
  assert.equal(readFileSync(join(second.path, "local/custom"), "utf8"), "custom example");
  assert.equal(existsSync(join(second.path, ".env")), false);
  assert.doesNotMatch(JSON.stringify(state.calls), /override example|custom example/);
});

test("A missing worktree helper still leaves the review usable without automatic copies", async t => {
  const { cwd, state, environment } = fixture(t);
  writeFileSync(join(cwd, ".env"), "private example");
  state.noHelper = true;
  const result = await environment(false);
  assert.equal(result.env, "error");
  assert.match(result.warning, /Worktree settings/);
  assert.equal(existsSync(join(result.path, ".env")), false);
  assert.equal(existsSync(join(result.path, ".git")), true);
});
