import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";
import { parseRemote, resolveRemote } from "../packages/gitverse/mods/gitverse/hosts.js";

const mod = new URL("../packages/gitverse/mods/gitverse/project.js", import.meta.url);
const { oid } = functionsFrom(new URL("gitverse-diff.js", mod), {}, ["oid"]);

test("Git reviews follow the editor, mapped SSH project or current terminal block", () => {
  const focus = { pane: "p", cwd: null };
  const pane = { pane: "p", mod: "files-code" };
  const doc = { root: "/files", on: "build", diff: { cwd: "/files/submodule" } };
  const folders = { "/local/app": { root: "/srv", machine: "cloud" } };
  const space = { active: true, folder: "/local/app" };
  const { projectContext } = functionsFrom(mod, {
    focused: () => focus, panes: () => [pane], spaces: () => [space],
    shared: key => ({ "files-code.documents": { p: doc }, "remote.folders": folders })[key],
  }, ["projectContext"]);
  assert.deepEqual({ ...projectContext() }, { cwd: "/files/submodule", on: "build" });
  delete doc.diff;
  assert.deepEqual({ ...projectContext() }, { cwd: "/files", on: "build" });
  Object.assign(pane, { mod: null, cwd: "/local/app/src" });
  assert.deepEqual({ ...projectContext() }, { cwd: "/srv", on: "cloud" });
  pane.cwd = "/local/apple";
  assert.deepEqual({ ...projectContext() }, { cwd: "/local/apple", on: null });
  space.machine = "work";
  pane.cwd = "/local/app";
  assert.deepEqual({ ...projectContext() }, { cwd: "/local/app", on: "work" });
  Object.assign(focus, { pane: null, terminal: "other/t2", cwd: "/other" });
  assert.deepEqual({ ...projectContext() }, { cwd: "/other", on: "other" });
  focus.cwd = null;
  assert.equal(projectContext(), null);
});

test("Git reviews read only project remotes, preferring origin and the first fetch URL", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "gitverse remotes "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" };
  const { repositories } = functionsFrom(mod, {
    parseRemote,
    exec: async (cmd, args, options) => {
      assert.equal(cmd, "git");
      assert.equal(args[0], "config");
      assert.ok(args.includes("--local"));
      assert.equal(options.on, "server");
      assert.equal(options.cwd, cwd);
      const { status, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
      return { code: status, stdout, stderr };
    },
  }, ["repositories"]);
  const context = { cwd, on: "server" };
  assert.equal((await repositories(null)).length, 0);
  assert.equal((await repositories(context)).length, 0);
  const git = (...args) => execFileSync("git", args, { cwd, env });
  git("init", "--quiet");
  assert.equal((await repositories(context)).length, 0);
  git("remote", "add", "other.team", "git@gitverse.ru:upstream/app.git");
  git("remote", "add", "local", "relative/path");
  git("remote", "add", "elsewhere", "https://example.org/owner/app");
  git("remote", "add", "origin", "https://token@gitverse.ru/fork/app.git");
  git("remote", "set-url", "--add", "origin", "https://gitverse.ru/duplicate/app");
  git("remote", "set-url", "--add", "--push", "elsewhere", "https://gitverse.ru/mirror/app");
  const remotes = await repositories(context);
  assert.deepEqual(Array.from(remotes, r => ({ ...r })), [
    { remote: "origin", scheme: "https", host: "gitverse.ru", parts: ["fork", "app"] },
    { remote: "other.team", scheme: "ssh", host: "gitverse.ru", parts: ["upstream", "app"] },
    { remote: "elsewhere", scheme: "https", host: "example.org", parts: ["owner", "app"] },
  ]);
  assert.equal(resolveRemote(remotes[0], []).profile.kind, "gitverse");
  assert.equal(resolveRemote(remotes[2], []), null);
});

test("An unrecognized origin is never silently replaced with an unrelated upstream", async () => {
  const { repositories } = functionsFrom(mod, {
    parseRemote,
    exec: async () => ({ code: 0, stdout: "remote.upstream.url\ngit@github.com:other/app.git\0remote.origin.url\n../local\0" }),
  }, ["repositories"]);
  const [origin, upstream] = await repositories({ cwd: "/project", on: null });
  assert.deepEqual({ ...origin }, { remote: "origin" });
  assert.equal(resolveRemote(origin, []), null);
  assert.equal(resolveRemote(upstream, []).profile.kind, "github");
});

test("Only no matches and no repository become successful empty remote lists", async () => {
  const context = { cwd: "/project", on: null };
  let result;
  const { repositories } = functionsFrom(mod, { parseRemote, exec: async () => result }, ["repositories"]);
  result = { code: 1, stdout: "", stderr: "" };
  assert.equal((await repositories(context)).length, 0);
  result = { code: 128, stdout: "", stderr: "fatal: not a git repository" };
  assert.equal((await repositories(context)).length, 0);
  for (const code of [128, 2, 127]) {
    result = { code, stdout: "", stderr: "fatal: invalid config file containing secret" };
    await assert.rejects(repositories(context), e => /Git remotes/.test(e.message) && !e.message.includes("secret"));
  }
});

test("An empty first origin URL cannot accidentally enable the second URL", async () => {
  const { repositories } = functionsFrom(mod, {
    parseRemote,
    exec: async () => ({ code: 0, stdout: "remote.origin.url\n\0remote.origin.url\ngit@github.com:team/app\0" }),
  }, ["repositories"]);
  const remotes = await repositories({ cwd: "/project" });
  assert.deepEqual(structuredClone(remotes), [{ remote: "origin" }]);
});

test("Manual fetch updates origin tracking refs only, even with custom mappings and automatic pruning", async t => {
  const root = mkdtempSync(join(tmpdir(), "git origin fetch "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    HOME: root, TMPDIR: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const remote = join(root, "origin"), cwd = join(root, "checkout");
  const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
  git(root, "init", "-q", "-b", "main", remote);
  writeFileSync(join(remote, "note"), "base\n");
  git(remote, "add", "note");
  git(remote, "commit", "-qm", "base");
  git(remote, "branch", "obsolete");
  const base = git(remote, "rev-parse", "HEAD");
  git(root, "clone", "-q", remote, cwd);
  git(remote, "branch", "-D", "obsolete");
  git(remote, "commit", "--allow-empty", "-qm", "updated");
  git(remote, "branch", "topic");
  git(remote, "tag", "remote-tag");
  const tip = git(remote, "rev-parse", "HEAD");

  git(cwd, "tag", "local-tag");
  git(cwd, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
  git(cwd, "config", "remote.origin.tagOpt", "--tags");
  git(cwd, "config", "fetch.prune", "true");
  git(cwd, "config", "fetch.pruneTags", "true");
  writeFileSync(join(cwd, "note"), "staged\n");
  git(cwd, "add", "note");
  writeFileSync(join(cwd, "note"), "working\n");
  writeFileSync(join(cwd, ".git", "FETCH_HEAD"), "previous fetch\n");
  const index = readFileSync(join(cwd, ".git", "index"));
  const localRefs = () => git(cwd, "for-each-ref", "refs/heads", "refs/tags");
  const previous = localRefs();
  const { repositories } = functionsFrom(mod, {
    parseRemote,
    exec: async (cmd, args, opts) => {
      assert.equal(opts.cwd, cwd);
      assert.equal(opts.on, "build");
      assert.ok(opts.timeout > 0 && opts.timeout <= 60000);
      if (cmd === "env") {
        assert.ok(args.includes("GIT_TERMINAL_PROMPT=0") && args.includes("GIT_ASKPASS=false"));
        assert.ok(args.some(a => a.startsWith("GIT_SSH_COMMAND=") && a.includes("BatchMode=yes")));
        assert.ok(args.includes("--no-recurse-submodules"));
      }
      const { status, stdout, stderr } = spawnSync(cmd, args, { cwd, env, timeout: 10000, encoding: "utf8" });
      return { code: status, stdout, stderr };
    },
  }, ["repositories"]);
  const context = { cwd, on: "build" };
  await repositories(context);
  assert.equal(git(cwd, "rev-parse", "origin/main"), base);
  await repositories(context, true);
  assert.equal(git(cwd, "rev-parse", "origin/main"), tip);
  assert.equal(git(cwd, "rev-parse", "origin/topic"), tip);
  assert.equal(git(cwd, "rev-parse", "origin/obsolete"), base);
  assert.equal(localRefs(), previous);
  assert.deepEqual(readFileSync(join(cwd, ".git", "index")), index);
  assert.equal(readFileSync(join(cwd, "note"), "utf8"), "working\n");
  assert.equal(readFileSync(join(cwd, ".git", "FETCH_HEAD"), "utf8"), "previous fetch\n");
  git(cwd, "config", "remote.origin.vcs", "custom");
  await assert.rejects(repositories(context, true), /custom remote helper/);
});

test("Fetch rejects helper URLs and does not expose credentials or exec errors", async () => {
  const context = { cwd: "/project", on: "build" };
  let url;
  const fetches = [];
  const { repositories } = functionsFrom(mod, {
    parseRemote, exec: async (cmd, args) => {
      if (cmd === "git" && args.includes("--local"))
        return { code: 0, stdout: "remote.origin.url\n" + url + "\0" };
      if (cmd === "git") return { code: 1 };
      fetches.push(args);
      throw new Error("secret from command failure");
    },
  }, ["repositories"]);
  for (url of ["ext::secret", "custom://secret/team/repo", ""]) {
    await assert.rejects(repositories(context, true), /Unsupported Git origin/);
  }
  assert.equal(fetches.length, 0);
  url = "https://user:secret@github.com/team/repo.git";
  await assert.rejects(repositories(context, true), error =>
    /Git fetch origin failed/.test(error.message) && !error.message.includes("secret"));
  assert.equal(fetches.length, 1);
  assert.doesNotMatch(fetches[0].join(" "), /secret/);
});

test("Batch fetch verifies Git's effective URL, local helpers and account scope before any network call", async t => {
  const root = mkdtempSync(join(tmpdir(), "configured origins "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" };
  const git = (...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
  git("init", "-q");
  git("remote", "add", "origin", "https://user:secret@github.com/team/project.git");
  const commands = [], accepted = [];
  const { repositories } = functionsFrom(mod, {
    parseRemote, exec: async (cmd, args, { cwd }) => {
      commands.push([cmd, ...args]);
      if (cmd === "env") return { code: 0 };
      assert.equal(cmd, "git");
      const { status, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 10000 });
      return { code: status, stdout, stderr };
    },
  }, ["repositories"]);
  const refresh = () => repositories({ cwd: root }, true, {
    fetches: new Map(), valid: () => true,
    allowed(remote) { accepted.push(structuredClone(remote)); return remote.host === "github.com"; },
  });
  git("config", "url.https://other.example/.insteadOf", "https://user:secret@github.com/");
  await assert.rejects(refresh(), error => /URL rewrites/.test(error.message) && !/secret/.test(error.message));
  git("config", "--unset", "url.https://other.example/.insteadOf");
  git("config", "credential.https://github.com.helper", "!project-helper");
  await assert.rejects(refresh(), /project credential helper/);
  git("config", "--unset", "credential.https://github.com.helper");
  git("remote", "set-url", "origin", "ssh://git@unconfigured.example/team/project");
  await refresh();
  assert.ok(!commands.some(([cmd]) => cmd === "env"));
  git("remote", "set-url", "origin", "https://user:secret@github.com/team/project.git");
  git("config", "--global", "credential.helper", "mock-user-helper");
  await refresh();
  const fetches = commands.filter(([cmd]) => cmd === "env");
  assert.equal(fetches.length, 1);
  assert.ok(fetches[0].includes("GIT_ALLOW_PROTOCOL=https:http:ssh"));
  assert.deepEqual(accepted.at(-1), { remote: "origin", scheme: "https", host: "github.com", parts: ["team", "project"] });
  assert.doesNotMatch(JSON.stringify([commands, accepted]), /secret|project-helper/);
});

function historyProject(t, format = "sha1") {
  const cwd = mkdtempSync(join(tmpdir(), "GitVerse history "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const url = "https://user:secret@gitverse.ru/team/project.git";
  const repo = resolveRemote({ remote: "origin", ...parseRemote(url) }, []);
  const context = { cwd, on: "build" };
  git("init", "-q", "--object-format=" + format);
  git("remote", "add", "origin", url);
  const state = { git, repo, url, context, commands: [], current: true, fetch: () => ({ code: 0 }) };
  const { fetchReviewObjects } = functionsFrom(mod, {
    parseRemote, resolveRemote, oid,
    exec: async (cmd, args, opts) => {
      state.commands.push({ cmd, args: [...args], opts });
      if (cmd === "env") return state.fetch(args);
      assert.equal(cmd, "git");
      const { status, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 10000 });
      return { code: status, stdout, stderr };
    },
  }, ["fetchReviewObjects"]);
  state.load = (ids, project = repo, valid = () => state.current) => fetchReviewObjects(context, project, ids, valid);
  return state;
}

test("GitVerse history fetches only the requested objects, with no branch, tag, index or FETCH_HEAD updates", async t => {
  const state = historyProject(t);
  const { git, context, url } = state;
  git("init", "-q", "-b", "main", "source");
  const source = (...args) => git("-C", "source", ...args);
  const hashes = ["one", "two", "later"].map(message => {
    source("commit", "--allow-empty", "-qm", message);
    return source("rev-parse", "HEAD");
  });
  source("tag", "remote-tag", hashes[0]);
  git("config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
  git("config", "remote.origin.tagOpt", "--tags");
  git("config", "fetch.prune", "true");
  git("commit", "--allow-empty", "-qm", "local");
  const refs = git("for-each-ref");
  const index = readFileSync(join(context.cwd, ".git", "index"));
  const head = join(context.cwd, ".git", "FETCH_HEAD");
  writeFileSync(head, "previous\n");
  state.fetch = args => {
    // Run the real fetch against the fixture only, with no network protocols.
    git("-c", "url." + join(context.cwd, "source") + ".insteadOf=" + url, ...args.slice(args.indexOf("git") + 1));
    return { code: 0 };
  };
  const wanted = hashes.slice(0, 2);
  await state.load(wanted);
  const [{ args }] = state.commands.filter(c => c.cmd === "env");
  assert.deepEqual(args.slice(args.indexOf("origin")), ["origin", ...wanted]);
  for (const flag of ["GIT_ALLOW_PROTOCOL=https:http:ssh", "GIT_TERMINAL_PROMPT=0", "core.hooksPath=/dev/null",
    "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "--no-prune"])
    assert.ok(args.includes(flag), flag);
  assert.ok(state.commands.every(({ opts }) => opts.cwd === context.cwd && opts.on === context.on));
  assert.doesNotMatch(JSON.stringify(state.commands), /secret|--depth|refs\//);
  for (const id of wanted) assert.equal(git("cat-file", "-t", id), "commit");
  assert.equal(git("cat-file", "--batch-check", "--batch-all-objects").includes(hashes[2]), false);
  assert.equal(git("for-each-ref"), refs);
  assert.deepEqual(readFileSync(join(context.cwd, ".git", "index")), index);
  assert.equal(readFileSync(head, "utf8"), "previous\n");
});

test("History checks GitVerse identity, URL rewrites, helpers and hash length before fetching", async t => {
  const { git, repo, load, commands, url } = historyProject(t, "sha256");
  const sha = "a".repeat(64);
  for (const ids of [null, [], new Array(1), ["main"], ["-f"], [sha + ":refs/heads/main"], [sha, sha, sha],
    [sha, "b".repeat(40)], [sha.slice(1)]]) await assert.rejects(load(ids), /Invalid review revision/);
  for (const project of [{ ...repo, remote: "fork" }, { ...repo, profile: { ...repo.profile, kind: "github" } }])
    await assert.rejects(load([sha], project), /GitVerse origin/);
  assert.equal(commands.length, 0);
  await assert.rejects(load(["a".repeat(40)]), /object format/);
  for (const project of [{ ...repo, owner: "other" }, { ...repo, repo: "other" },
    { ...repo, profile: { ...repo.profile, site: "https://private.example" } }])
    await assert.rejects(load([sha], project), /no longer matches/);
  git("config", "url.https://other.example/.insteadOf", url);
  await assert.rejects(load([sha]), /URL rewrites/);
  git("config", "--unset", "url.https://other.example/.insteadOf");
  git("config", "credential.helper", "!secret");
  await assert.rejects(load([sha]), /project credential helper/);
  git("config", "--unset", "credential.helper");
  git("config", "remote.origin.vcs", "custom");
  await assert.rejects(load([sha]), /custom remote helper/);
  git("config", "--unset", "remote.origin.vcs");
  git("remote", "set-url", "origin", "git@github.com:team/project.git");
  await assert.rejects(load([sha]), /no longer matches/);
  assert.ok(commands.every(c => c.cmd !== "env"));
  git("remote", "set-url", "origin", "git@gitverse.ru:team/project.git");
  await load([sha]);
  const args = commands.at(-1).args;
  assert.deepEqual(args.slice(args.indexOf("origin")), ["origin", sha]);
  assert.doesNotMatch(JSON.stringify(commands), /secret/);
});

test("History stops on account changes and never exposes Git diagnostics", async t => {
  const state = historyProject(t);
  const { commands, load, repo } = state;
  const ids = ["b".repeat(40)];
  for (const valid of [null, false, () => false, async () => true, () => { throw new Error("secret"); }])
    await assert.rejects(load(ids, repo, valid), /Git accounts changed/);
  assert.equal(commands.length, 0);
  await assert.rejects(load(ids, repo, () => !commands.some(c => c.args.includes("--show-scope"))), /Git accounts changed/);
  assert.ok(commands.every(c => c.cmd !== "env"));
  state.fetch = () => { state.current = false; return { code: 0 }; };
  await assert.rejects(load(ids), /Git accounts changed/);
  state.current = true;
  state.fetch = () => ({ code: 128, stderr: "secret diagnostic" });
  await assert.rejects(load(ids), e => /Git fetch origin failed/.test(e.message) && !/secret/.test(e.message));
});
