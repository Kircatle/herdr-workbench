import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { functionsFrom } from "./mod-view.mjs";

const source = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const execute = promisify(execFile);
const account = "account_01", key = "private/project";
const owner = { id: "a", on: null };
const opts = { slot: account, key, owners: [owner], versions: ["v1"], data: { title: "private" } };
const rev = { slot: account, key, version: "v1" };
const posix = { skip: process.platform === "win32" };

async function fixture(t) {
  const home = await mkdtemp(tmpdir() + "/review store ");
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(home + "/mods/gitverse", { recursive: true });
  for (const name of ["credentials.py", "cache_store.py"])
    await copyFile(new URL(name, source), home + "/mods/gitverse/" + name);
  const dir = home + "/git-hosts-private/";
  await mkdir(dir, { mode: 0o700 });
  await writeFile(dir + account, "credential", { mode: 0o600 });
  const calls = [], writes = [];
  const host = {
    checking: () => false, appHome: () => home,
    async exec(command, args) {
      assert.equal(command, "python3");
      assert.ok(!args.join(" ").includes(key));
      calls.push(args[5]);
      return execute(command, Array.from(args), { maxBuffer: 8 * 1024 ** 2 }).then(
        out => ({ ...out, code: 0 }), err => ({ code: err.code, stderr: err.stderr }));
    },
    async writeTextFile(path, text, expected) {
      assert.ok(Buffer.byteLength(text) <= 1024 ** 2);
      assert.ok(!/[\ud800-\udbff]$/.test(text));
      writes.push(path);
      if (host.failWrite === writes.length) throw new Error("interrupted");
      assert.equal(await readFile(path, "utf8"), expected);
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      await writeFile(path, text);
      await chmod(path, 0o644);
    },
  };
  const { storeCache } = functionsFrom(new URL("cache-store.js", source), host, ["storeCache"]);
  const store = async (...args) => JSON.parse(JSON.stringify(await storeCache(...args)));
  return { home, dir, store, calls, writes, host };
}

test("Compressed PR cache spans exec chunks, reuses exact revisions and drops obsolete patches", posix, async t => {
  const { store, dir, calls } = await fixture(t);
  assert.equal(await store("index", rev), null);
  assert.deepEqual(await store("save", opts), { patches: [] });
  const prefix = JSON.stringify({ ...rev, data: [""] }).indexOf('"]');
  const data = ["漢".repeat(339999 - prefix) + "🚀" + "+漢".repeat(2200000)];
  assert.equal(await store("put", { ...rev, data }), true);
  const files = (await readdir(dir)).filter(name => name !== account);
  assert.equal(files.length, 2);
  for (const name of files) {
    assert.match(name, /^open\.account_01\.[a-f0-9.]+\.json\.gz$/);
    const info = await stat(dir + name);
    assert.equal(info.mode & 0o777, 0o600);
    assert.ok(info.size < 128 * 1024);
  }
  calls.length = 0;
  assert.deepEqual(await store("patch", rev), data);
  assert.deepEqual(calls, ["cached", "next"]);
  assert.deepEqual(await store("index", rev), { data: opts.data, patches: ["v1"] });
  assert.deepEqual(await store("save", opts), { patches: ["v1"] });
  assert.deepEqual(await store("save", { ...opts, versions: ["v2"] }), { patches: [] });
  assert.equal(await store("put", { ...rev, data: ["late"] }), null);
  assert.equal(await store("patch", rev), null);
  assert.equal((await readdir(dir)).length, 2);
});

test("An interrupted multi-part write cleans every allocated file and leaves the last good revision", posix, async t => {
  const { store, dir, host, writes } = await fixture(t);
  await store("save", opts);
  await store("put", { ...rev, data: ["good"] });
  host.failWrite = writes.length + 2;
  await assert.rejects(store("put", { ...rev, data: ["漢".repeat(1000000)] }), /local review cache/);
  assert.deepEqual(await store("patch", rev), ["good"]);
  assert.ok((await readdir(dir)).every(name => !name.startsWith(".review-")));
});

test("Pruning retains a second worktree, uncertain origins and offline machines", posix, async t => {
  const { store, dir } = await fixture(t);
  await store("save", opts);
  const ssh = { id: "worktree", on: "host" };
  await store("prune", { ready: [""], live: [ssh.id], known: [{ slot: account, key, owners: [ssh] }] });
  await store("prune", { ready: [""], live: [], known: [] });
  await store("prune", { ready: ["host"], live: [ssh.id], known: [] });
  assert.ok(await store("index", rev));
  await store("prune", { ready: ["host"], live: [], known: [] });
  assert.equal(await store("put", { ...rev, data: ["late"] }), null);
  assert.deepEqual(await readdir(dir), [account]);
});

test("Account retirement purges just that slot, including patches, and rejects background writes", posix, async t => {
  const { store, dir, home } = await fixture(t);
  await store("save", opts);
  await store("put", { ...rev, data: ["private"] });
  const other = { ...opts, slot: "account_02" };
  await writeFile(dir + other.slot, "credential2", { mode: 0o600 });
  assert.equal(await store("index", other), null);
  await store("save", other);
  await execute("python3", ["-I", home + "/mods/gitverse/credentials.py", home, "remove", account]);
  assert.ok(await store("index", other));
  await assert.rejects(store("save", opts), /local review cache/);
  assert.equal((await readdir(dir)).length, 2);
});

test("Corrupt or redirected entries are misses, and writes require a private account", posix, async t => {
  const { store, dir, home } = await fixture(t);
  await store("save", opts);
  const path = dir + (await readdir(dir)).find(name => name.startsWith("open."));
  await writeFile(path, "bad gzip");
  assert.equal(await store("index", rev), null);
  const outside = home + "/other";
  await writeFile(outside, "private", { mode: 0o600 });
  await symlink(outside, path);
  assert.equal(await store("index", rev), null);
  assert.equal(await readFile(outside, "utf8"), "private");
  await assert.rejects(store("save", { ...opts, slot: "../other" }), /local review cache/);
  await unlink(dir + account);
  await symlink(outside, dir + account);
  await assert.rejects(store("save", opts), /local review cache/);
  await chmod(dir, 0o755);
  await assert.rejects(store("save", opts), /local review cache/);
  assert.deepEqual(await readdir(dir), [account]);
});
