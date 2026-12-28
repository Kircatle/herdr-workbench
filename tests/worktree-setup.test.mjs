import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/spaces/mods/worktree-code/", import.meta.url);
const marker = "TEST_ONLY=private-worktree-value\r\n";
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const text = path => readFileSync(path, "utf8");

function put(path, value = marker) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

function fixture(t, config) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "worktree setup ")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home, TMPDIR: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: home, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const main = join(home, "main checkout"), source = join(home, "source branch"), target = join(home, "new branch");
  git("init", "-q", "-b", "main", main);
  git("-C", main, "commit", "-qm", "base", "--allow-empty");
  git("-C", main, "worktree", "add", "-qb", "source", source);
  git("-C", main, "worktree", "add", "-qb", "target", target);

  const shared = key => {
    assert.equal(key, "worktree-code.rules");
    return config;
  };
  const calls = [];
  const { setupWorktree } = functionsFrom(new URL("setup.js", mod), {
    ...functionsFrom(new URL("rules.js", mod), { shared }, ["rules"]),
    shared, appHome: () => "/profile",
    readTextFile: async path => {
      assert.equal(path, "/profile/mods/worktree-code/setup.py");
      return text(new URL("setup.py", mod));
    },
    exec: async (cmd, args, options) => {
      assert.equal(cmd, "python3");
      assert.equal(options.cwd, source);
      assert.equal(options.on, "build");
      assert.ok(options.timeout > 0);
      const result = spawnSync(cmd, args, { env, cwd: options.cwd, encoding: "utf8", timeout: 20000 });
      calls.push({ args, stdout: result.stdout, stderr: result.stderr });
      assert.ok(result.status !== null, result.error?.message);
      return { code: result.status, stdout: result.stdout, stderr: result.stderr };
    },
  }, ["setupWorktree"]);
  async function setup(destination = target) {
    const warning = await setupWorktree(source, destination, "build");
    assert.equal(typeof warning, "string");
    assert.doesNotMatch(JSON.stringify([calls, warning]), /private-worktree-value/);
    return warning;
  }
  return { home, main, source, target, git, calls, setup };
}

test("Creating a worktree from another linked one points directly to the original environment", async t => {
  const { main, source, target, setup } = fixture(t);
  put(join(main, ".venv/bin/python"));
  symlinkSync(join(main, ".venv"), join(source, ".venv"));
  assert.equal(await setup(), "");
  assert.equal(realpathSync(join(target, ".venv")), join(main, ".venv"));
  unlinkSync(join(source, ".venv"));
  assert.equal(text(join(target, ".venv/bin/python")), marker);
});

for (const names of [[], [".venv"], ["venv"], [".venv", "venv"]]) {
  test("Default setup links only present Python environments · " + (names.join(" and ") || "neither"), async t => {
    const { source, target, calls, setup } = fixture(t);
    for (const name of names) put(join(source, name, "bin", "python"), "test");
    assert.equal(await setup(), "");
    assert.equal(calls.length, 1);
    assert.equal(stat(join(target, ".env")), undefined);
    for (const name of [".venv", "venv"]) {
      const dest = join(target, name);
      if (!names.includes(name)) assert.equal(stat(dest), undefined);
      else {
        assert.ok(stat(dest).isSymbolicLink());
        assert.equal(realpathSync(dest), join(source, name));
      }
    }
  });
}

test("Default .env is a private independent copy and a second setup preserves edits", async t => {
  const { source, target, setup } = fixture(t);
  const from = join(source, ".env"), dest = join(target, ".env");
  put(from);
  assert.equal(await setup(), "");
  assert.ok(stat(dest).isFile());
  assert.equal(stat(dest).mode & 0o777, 0o600);
  assert.notEqual(stat(dest).ino, stat(from).ino);
  assert.equal(text(dest), marker);
  put(dest, "local changes");
  await setup();
  assert.equal(text(dest), "local changes");
  assert.equal(text(from), marker);
});

test("Custom rules copy nested files and folders independently and link only the requested path", async t => {
  const { source, target, setup } = fixture(t, {
    copy: ["config/local config.ini", "cache/templates"], link: ["tools/env"],
  });
  for (const file of [".env", "venv/python", "config/local config.ini", "cache/templates/a/b.txt", "tools/env/python"])
    put(join(source, file));
  assert.equal(await setup(), "");
  assert.equal(stat(join(target, ".env")), undefined);
  assert.equal(stat(join(target, "venv")), undefined);
  assert.ok(stat(join(target, "cache/templates")).isDirectory());
  for (const file of ["config/local config.ini", "cache/templates/a/b.txt"]) {
    const dest = join(target, file);
    assert.ok(stat(dest).isFile());
    assert.equal(text(dest), marker);
    put(dest, "local changes");
    assert.equal(text(join(source, file)), marker);
  }
  assert.ok(stat(join(target, "tools/env")).isSymbolicLink());
  assert.equal(realpathSync(join(target, "tools/env")), join(source, "tools/env"));
});

test("Disabling both lists does not fall back to defaults", async t => {
  const { source, target, setup } = fixture(t, { copy: [], link: [] });
  for (const file of [".env", ".venv/python", "venv/python"]) put(join(source, file));
  assert.equal(await setup(), "");
  for (const file of [".env", ".venv", "venv"]) assert.equal(stat(join(target, file)), undefined);
});

test("Existing worktree files and directories are not replaced by copies or links", async t => {
  const { source, target, setup } = fixture(t);
  for (const file of [".env", ".venv/python", "venv/python"]) put(join(source, file));
  for (const file of [".env", ".venv/python", "venv"]) put(join(target, file), "keep");
  await setup();
  assert.ok(stat(join(target, ".venv")).isDirectory());
  for (const file of [".env", ".venv/python", "venv"]) assert.equal(text(join(target, file)), "keep");
});

test("Setup refuses source links and a symlinked parent in the destination", async t => {
  const { source, target, home, calls, setup } = fixture(t, { copy: [".env", "config/local"], link: ["venv"] });
  const outside = join(home, "outside");
  put(join(outside, "secret"));
  symlinkSync(join(outside, "secret"), join(source, ".env"));
  symlinkSync(outside, join(source, "venv"));
  put(join(source, "config/local"));
  symlinkSync(outside, join(target, "config"));
  assert.ok(await setup());
  assert.equal(calls.length, 1);
  assert.equal(stat(join(target, ".env")), undefined);
  assert.equal(stat(join(target, "venv")), undefined);
  assert.equal(stat(join(outside, "local")), undefined);
  assert.equal(text(join(outside, "secret")), marker);
  assert.ok(stat(join(target, "config")).isSymbolicLink());
});

test("An existing .env symlink cannot redirect a copy outside the target", async t => {
  const { source, target, home, setup } = fixture(t);
  const outside = join(home, "unrelated");
  put(outside, "keep");
  put(join(source, ".env"));
  symlinkSync(outside, join(target, ".env"));
  await setup();
  assert.ok(stat(join(target, ".env")).isSymbolicLink());
  assert.equal(text(outside), "keep");
});

test("A linked checkout of a different repository is rejected before any setup", async t => {
  const { home, source, git, calls, setup } = fixture(t);
  const other = join(home, "other"), dest = join(home, "other linked");
  git("init", "-q", "-b", "main", other);
  git("-C", other, "commit", "-qm", "base", "--allow-empty");
  git("-C", other, "worktree", "add", "-qb", "topic", dest);
  put(join(source, ".env"));
  put(join(source, ".venv/python"));
  assert.ok(await setup(dest));
  assert.equal(calls.length, 1);
  assert.equal(stat(join(dest, ".env")), undefined);
  assert.equal(stat(join(dest, ".venv")), undefined);
});

for (const tracked of ["source", "target"]) {
  test("A tracked .env in the " + tracked + " blocks copying even when the destination is missing", async t => {
    const { source, target, git, setup } = fixture(t);
    const root = tracked === "source" ? source : target;
    put(join(source, ".env"));
    if (root === target) put(join(target, ".env"), "tracked");
    git("-C", root, "add", ".env");
    if (root === target) unlinkSync(join(target, ".env"));
    const before = git("-C", root, "ls-files", "--stage");
    assert.ok(await setup());
    assert.equal(stat(join(target, ".env")), undefined);
    assert.equal(text(join(source, ".env")), marker);
    assert.equal(git("-C", root, "ls-files", "--stage"), before);
  });
}
