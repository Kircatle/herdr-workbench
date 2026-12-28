import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";
import { parseRemote } from "../packages/gitverse/mods/gitverse/hosts.js";

const source = new URL("../packages/gitverse/mods/gitverse/origins.js", import.meta.url);
const project = new URL("project.js", source);
const local = { cwd: "/workspace", on: null };
const command = url => ({ code: 0, stdout: "remote.origin.url\n" + url + "\0" });

function setup(exec) {
  const data = new Map();
  const state = { now: 100, calls: [], reply: command("git@github.com:team/repo.git"), fetches: [], fetchReply: { code: 0 } };
  const { repositories } = functionsFrom(project, {
    parseRemote, exec: exec ?? (async (cmd, args, { cwd, on }) => {
      if (cmd === "env" && args.includes("fetch")) {
        state.fetches.push([cwd, on]);
        return state.fetchReply;
      }
      assert.equal(cmd, "git");
      assert.equal(args[0], "config");
      if (args.includes("--name-only")) return { code: 1 };
      state.calls.push([cwd, on]);
      return state.reply;
    }),
  }, ["repositories"]);
  const load = () => functionsFrom(source, {
    repositories, exec, Date: class extends Date { static now() { return state.now; } },
    shared: key => structuredClone(data.get(key)),
    setShared: (key, value) => data.set(key, structuredClone(value)),
  }, ["cachedOrigin", "originSnapshot", "refreshOrigins", "formatTimestamp"]);
  return { data, state, load, ...load() };
}

test("Origin cache survives restarts without storing credentials or re-reading Git", async () => {
  const { data, state, load, originSnapshot } = setup();
  state.reply = command("https://alice:secret@gitverse.ru/team/repo.git");
  const snapshot = await originSnapshot(local);
  assert.deepEqual(structuredClone(snapshot), {
    updatedAt: 100, remotes: [{ remote: "origin", host: "gitverse.ru", scheme: "https", parts: ["team", "repo"] }],
  });
  assert.doesNotMatch(JSON.stringify([...data]), /alice|secret|https:\/\//);
  state.now = 9999999;
  const reopened = load();
  assert.deepEqual(structuredClone(reopened.cachedOrigin(local)), structuredClone(snapshot));
  assert.deepEqual(structuredClone(await reopened.originSnapshot(local)), structuredClone(snapshot));
  assert.equal(state.calls.length, 1);
  assert.deepEqual(state.fetches, []);
});

test("No remotes, no repo and unsupported origin are cached by exact directory and machine", async () => {
  const { state, originSnapshot, load } = setup();
  const contexts = [local, { ...local, on: "local" }, { cwd: "/repo", on: "a:/b" }, { cwd: "/b:/repo", on: "a" }];
  state.reply = { code: 1 };
  await originSnapshot(local);
  state.reply = { code: 128, stderr: "fatal: not a git repository" };
  await originSnapshot(contexts[1]);
  state.reply = command("../relative");
  await originSnapshot(contexts[2]);
  state.reply = command("ssh://git@corp.test:22/group/unit/app");
  await originSnapshot(contexts[3]);
  const reopened = load();
  const results = await Promise.all(contexts.map(ctx => reopened.originSnapshot(ctx)));
  assert.deepEqual(results.map(s => s.remotes.length), [0, 0, 1, 1]);
  assert.equal(results[3].remotes[0].host, "corp.test:22");
  assert.equal(reopened.cachedOrigin(null), null);
  assert.equal((await reopened.originSnapshot(null)).updatedAt, 0);
  assert.equal(state.calls.length, 4);
  assert.deepEqual(state.fetches, []);
});

test("Only a manual refresh fetches origin on the project machine and persists its success time", async () => {
  const { state, originSnapshot, load } = setup();
  const context = { cwd: "/app", on: "build" };
  const initial = await originSnapshot(context);
  assert.equal(initial.fetchedAt, undefined);
  assert.deepEqual(state.fetches, []);
  state.now = 450;
  const result = await originSnapshot(context, true);
  assert.equal(result.updatedAt, 450);
  assert.equal(result.fetchedAt, 450);
  assert.equal((await load().originSnapshot(context)).fetchedAt, 450);
  state.now = 550;
  state.reply = { code: 0, stdout: "remote.upstream.url\ngit@github.com:upstream/repo.git\0" };
  const changed = await originSnapshot(context, true);
  assert.equal(changed.updatedAt, 550);
  assert.equal(changed.remotes[0].remote, "upstream");
  assert.equal(load().cachedOrigin(context).fetchedAt, undefined);
  assert.deepEqual(state.fetches, [["/app", "build"]]);
});

test("Failed fetch keeps the previous remotes, both timestamps and cache signal", async () => {
  const { state, data, originSnapshot, load } = setup();
  const before = await originSnapshot(local, true);
  const signal = data.get("git-reviews.origins.changed");
  state.now = 999;
  state.reply = command("https://secret@other.example.org/new/repo.git");
  state.fetchReply = { code: 128, stderr: "secret from Git" };
  await assert.rejects(originSnapshot(local, true), error =>
    /fetch origin failed/.test(error.message) && !error.message.includes("secret"));
  assert.equal(data.get("git-reviews.origins.changed"), signal);
  assert.deepEqual(structuredClone(await load().originSnapshot(local)), structuredClone(before));
  assert.deepEqual(structuredClone(await originSnapshot(local)), structuredClone(before));
  assert.doesNotMatch(JSON.stringify([...data]), /secret|other\.example/);
  assert.equal(state.fetches.length, 2);
});

test("A manual refresh during discovery queues one fresh config read and fetch, even after a failed read", async () => {
  for (const failed of [false, true]) {
    const { state, originSnapshot } = setup();
    let finish;
    state.reply = new Promise(resolve => { finish = resolve; });
    const first = originSnapshot(local);
    const manual = originSnapshot(local, true), repeated = originSnapshot(local, true);
    assert.equal(state.calls.length, 1);
    assert.equal(state.fetches.length, 0);
    state.reply = command("git@github.com:team/new.git");
    finish(failed ? { code: 127 } : command("git@github.com:team/old.git"));
    if (failed) await assert.rejects(first, /Git/);
    else assert.equal((await first).fetchedAt, undefined);
    const result = await manual;
    assert.equal(await repeated, result);
    assert.equal(result.fetchedAt, 100);
    assert.equal(result.remotes[0].parts[1], "new");
    assert.equal(state.calls.length, 2);
    assert.deepEqual(state.fetches, [[local.cwd, local.on]]);
  }
});

test("Opening a dialog during discovery or manual refresh joins the in-flight read", async () => {
  const { state, data, originSnapshot } = setup();
  let resolve;
  for (const force of [false, true]) {
    state.reply = new Promise(done => { resolve = done; });
    const a = originSnapshot(local, force), b = originSnapshot({ ...local });
    assert.equal(state.calls.length, force ? 2 : 1);
    state.now += 50;
    resolve(command("git@github.com:org/app.git"));
    assert.equal((await a).updatedAt, state.now);
    assert.equal((await b).updatedAt, state.now);
  }
  assert.ok(data.has("git-reviews.origins.changed"));
});

test("Discovery failures require a manual retry and preserve good snapshots and timestamps", async () => {
  const { state, cachedOrigin, originSnapshot } = setup();
  state.reply = { code: 128, stderr: "fatal: unexpected error" };
  await assert.rejects(originSnapshot(local), /Git/);
  await assert.rejects(originSnapshot(local), /Refresh/);
  assert.equal(cachedOrigin(local), null);
  assert.equal(state.calls.length, 1);
  state.reply = command("git@github.com:org/app.git");
  await originSnapshot(local, true);
  state.now += 1;
  state.reply = { code: 127 };
  await assert.rejects(originSnapshot(local, true), /Git/);
  const snapshot = await originSnapshot(local);
  assert.equal(snapshot.remotes[0].host, "github.com");
  assert.equal(snapshot.updatedAt, 100);
  assert.equal(state.calls.length, 3);
});

test("Origin snapshots evict the least recently refreshed project and format local dates", async () => {
  const { cachedOrigin, originSnapshot, formatTimestamp } = setup();
  for (let i = 0; i <= 128; i++) await originSnapshot({ cwd: "/repo-" + i });
  assert.equal(cachedOrigin({ cwd: "/repo-0" }), null);
  assert.ok(cachedOrigin({ cwd: "/repo-1" }));
  assert.equal(formatTimestamp(new Date(2026, 0, 2, 3, 4).getTime()), "02.01.2026 03:04");
  assert.equal(formatTimestamp(0), "Never");
});

const keyOf = ({ cwd, on }) => JSON.stringify([on ?? null, cwd]);
const origin = "git@github.com:team/app.git";
const cached = (context, url = origin) => ({
  key: keyOf(context), remotes: [{ remote: "origin", ...parseRemote(url) }], updatedAt: 42, fetchedAt: 40,
});
const allowed = raw => raw.host === "github.com" && raw.remote === "origin";

function batch() {
  const app = { reads: [], fetches: [], progress: [], valid: true, peak: 0, active: 0,
    probes: [], probe: () => ({ code: 0, stdout: "" }),
    url: () => origin, common: cwd => cwd + "/.git", fetch: async () => ({ code: 0 }) };
  const storage = setup(async (cmd, args, { cwd, on }) => {
    if (cmd === "python3") {
      app.probes.push({ args: [...args], cwd, on });
      return app.probe(cmd, args);
    }
    if (cmd === "env") {
      app.fetches.push([cwd, on]);
      app.peak = Math.max(app.peak, ++app.active);
      await new Promise(resolve => setImmediate(resolve));
      app.active--;
      return app.fetch(cwd);
    }
    if (args[0] === "rev-parse") return { code: 0, stdout: app.common(cwd) + "\n" };
    if (args[0] === "remote") return { code: 0, stdout: app.url(cwd) + "\n" };
    if (args.includes("--name-only")) return { code: 1 };
    app.reads.push([cwd, on]);
    const url = app.url(cwd);
    return url ? command(url) : { code: 1 };
  });
  app.seed = rows => storage.data.set("git-reviews.origins", rows);
  app.run = contexts => storage.refreshOrigins(contexts, () => app.valid, (...args) => app.progress.push(args), allowed);
  return Object.assign(app, storage);
}

test("Global refresh drops deleted cached folders before reading Git, keeping live clones and the same path on SSH", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cached origins "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = batch(), live = { cwd: dir }, deleted = { cwd: join(dir, "ааа") }, ssh = { ...deleted, on: "build" };
  app.seed([cached(deleted), cached(live), cached(ssh), cached(deleted)]);
  app.probe = (cmd, args) => {
    const { status, stdout } = spawnSync(cmd, args, { encoding: "utf8" });
    return { code: status, stdout };
  };
  const { issues, checked } = await app.run([]);
  assert.equal(issues.length, 0);
  assert.deepEqual([...checked.keys()].sort(), [keyOf(ssh), keyOf(live)].sort());
  assert.equal(app.probes.length, 1);
  const [{ args, cwd, on }] = app.probes;
  assert.deepEqual(args.slice(0, 4), ["-I", "-B", "-S", "-c"]);
  assert.deepEqual(args.slice(5), [deleted.cwd, live.cwd]);
  assert.ok(!cwd && !on);
  assert.deepEqual(app.reads, [[live.cwd, null], [ssh.cwd, ssh.on]]);
  assert.deepEqual(app.fetches, app.reads);
  assert.deepEqual(app.progress.at(-1), [2, 2]);
  assert.equal(app.load().cachedOrigin(deleted), null);
  assert.equal(app.data.get("git-reviews.origins.changed"), 3);
  await app.run([]);
  assert.deepEqual(app.probes.at(-1).args.slice(5), [live.cwd]);
});

test("Missing active folders, inaccessible cached folders and offline machines retain snapshots and report errors", async () => {
  const app = batch(), denied = { cwd: "/denied" }, ssh = { cwd: "/offline", on: "build" };
  app.seed([cached(local), cached(denied), cached(ssh)]);
  app.url = () => { throw new Error("private launch details"); };
  const { issues, checked } = await app.run([local]);
  assert.deepEqual(app.probes[0].args.slice(5), [denied.cwd]);
  assert.equal(issues.length, 3);
  assert.doesNotMatch(issues.join(" "), /private launch details/);
  assert.equal(checked.size, 0);
  for (const ctx of [local, denied, ssh]) assert.equal(app.cachedOrigin(ctx).fetchedAt, 40);
  assert.equal(app.data.has("git-reviews.origins.changed"), false);
});

test("An unavailable folder check falls back to Git and account changes cancel cache expiry", async () => {
  const app = batch();
  app.seed([cached(local)]);
  app.probe = () => { throw new Error("private launch details"); };
  assert.equal((await app.run([])).checked.size, 1);
  app.probe = () => { app.valid = false; return { code: 0, stdout: local.cwd + "\n" }; };
  await assert.rejects(app.run([]), /Git accounts changed/);
  assert.ok(app.cachedOrigin(local));
  assert.equal(app.reads.length, 1);
});

test("Global origin refresh fetches once per Git directory and machine and checks every successful checkout", async () => {
  const app = batch();
  const linked = { cwd: "/linked" }, sub = { cwd: "/workspace/src" };
  const remote = { ...local, on: "build" }, clone = { cwd: "/other clone" };
  app.common = cwd => cwd === clone.cwd ? "/other clone/.git" : "/workspace/.git";
  app.seed([cached(sub), cached(local), cached(remote), cached(clone), cached(clone)]);
  const { checked, issues } = await app.run([local, linked, { ...local }]);
  const contexts = [local, linked, sub, clone, remote];
  assert.equal(issues.length, 0);
  assert.equal(app.reads.length, contexts.length);
  assert.equal(app.fetches.length, 3);
  assert.equal(app.peak, 2);
  assert.ok(app.fetches.some(([cwd, on]) => cwd === clone.cwd && !on));
  assert.ok(app.fetches.some(([cwd, on]) => cwd === remote.cwd && on === "build"));
  assert.equal(checked.size, contexts.length);
  for (const ctx of contexts) {
    assert.equal(checked.get(keyOf(ctx)).fetchedAt, app.state.now);
    assert.deepEqual(structuredClone(checked.get(keyOf(ctx))), structuredClone(app.cachedOrigin(ctx)));
  }
  assert.deepEqual(app.progress, Array.from({ length: 6 }, (_, done) => [done, 5]));
});

test("Global refresh verifies live remotes and skips malformed and unrelated remembered contexts", async () => {
  const app = batch();
  const other = "https://user:secret@unconfigured.example/team/not-mine";
  const changed = { cwd: "/changed" }, missing = { cwd: "/missing" };
  app.url = cwd => cwd === changed.cwd ? other : cwd === missing.cwd ? null : "ext::helper";
  app.seed([null, {}, { key: "bad" }, cached({ cwd: "relative" }), cached({ cwd: "/a\nb" }),
    cached({ cwd: "/bad-machine", on: [] }), cached({ cwd: "/empty-machine", on: "" }),
    cached({ cwd: "/unconfigured" }, other), { ...cached({ cwd: "/no-origin" }), remotes: [] },
    { ...cached({ cwd: "/bad" }), remotes: [{ remote: "origin", host: "github.com", scheme: "ssh", parts: [null, "app"] }] },
    cached(changed), cached(missing)]);
  const result = await app.run([local, { cwd: "bad" }, null]);
  assert.equal(result.issues.length, 0);
  assert.equal(result.checked.size, 0);
  assert.deepEqual(app.fetches, []);
  assert.deepEqual(app.reads.map(([cwd]) => cwd).sort(), ["/changed", "/missing", "/workspace"]);
  assert.equal(app.cachedOrigin(changed).remotes[0].host, "unconfigured.example");
  assert.equal(app.cachedOrigin(changed).fetchedAt, undefined);
  assert.equal(app.cachedOrigin(missing).remotes.length, 0);
  assert.equal(app.cachedOrigin(local).fetchedAt, undefined);
  assert.doesNotMatch(JSON.stringify([...app.data]), /secret|ext::/);
});

test("A failed origin fetch preserves every linked snapshot and does not stop the other clones", async () => {
  const app = batch();
  const linked = { cwd: "/linked" }, other = { cwd: "/healthy" };
  app.common = cwd => cwd === other.cwd ? "/healthy/.git" : "/workspace/.git";
  app.fetch = async cwd => cwd === other.cwd ? { code: 0 } : { code: 128, stderr: "private Git output" };
  app.seed([cached(local), cached(linked), cached(other)]);
  const { checked, issues } = await app.run([local]);
  assert.equal(app.fetches.length, 2);
  assert.deepEqual([...checked.keys()], [keyOf(other)]);
  assert.match(issues.join("\n"), /fetch origin failed/);
  assert.doesNotMatch(issues.join("\n"), /private Git output/);
  for (const context of [local, linked]) {
    assert.equal(app.cachedOrigin(context).updatedAt, 42);
    assert.equal(app.cachedOrigin(context).fetchedAt, 40);
  }
  assert.deepEqual(app.progress.at(-1), [3, 3]);
});

test("Account changes before or during a batch stop future fetches and discard stale results", async () => {
  for (const phase of ["before", "config", "fetch"]) {
    const app = batch();
    app.seed([cached(local), cached({ cwd: "/second" }), cached({ cwd: "/queued" })]);
    if (phase === "before") app.valid = false;
    if (phase === "config") app.url = () => { app.valid = false; return origin; };
    if (phase === "fetch") app.fetch = async () => { app.valid = false; return { code: 0 }; };
    await assert.rejects(app.run([local]), /Git accounts changed/);
    if (phase !== "fetch") assert.equal(app.fetches.length, 0);
    assert.ok(!app.reads.some(([cwd]) => cwd === "/queued"));
    assert.equal(app.cachedOrigin(local).fetchedAt, 40);
    assert.equal(app.data.has("git-reviews.origins.changed"), false);
  }
});
