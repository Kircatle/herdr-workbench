import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { account, parseRemote, resolveRemote } from "../packages/gitverse/mods/gitverse/hosts.js";
import { events, functionsFrom } from "./mod-view.mjs";
import { refreshHost } from "./review-refresh-host.mjs";

const mod = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const helper = readFileSync(new URL("../packages/spaces/mods/worktree-code/setup.py", import.meta.url), "utf8");
const url = "https://code.example.org/team/app.git";
const profile = account({ kind: "github", site: "https://code.example.org", slot: "github-01" });
const repo = resolveRemote({ remote: "origin", ...parseRemote(url) }, [profile]);

// Exercise the picker, the persistent space mapping and real Git together.
// The test transport can only fetch from a second, local fixture repository.
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "advance-review-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, "project"), upstream = join(home, "provider");
  for (const folder of [cwd, upstream]) mkdirSync(folder);
  const env = { HOME: home, PATH: process.env.PATH, TMPDIR: home,
    GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
  function command(cmd, args, folder) {
    const r = spawnSync(cmd, args, { cwd: folder, env, encoding: "utf8", timeout: 20000 });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  function git(folder, ...args) {
    const r = command("git", args, folder);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  }
  const ctx = { cwd, on: null, space: 1 };
  const app = { ctx, git, upstream, shared: {}, commands: [], spaces: [{ id: 1, folder: cwd, tabs: [] }], focus: 1, fetches: 0 };
  const commit = (path, content) => {
    writeFileSync(join(upstream, path), content);
    git(upstream, "add", ".");
    git(upstream, "commit", "-qm", path);
    return git(upstream, "rev-parse", "HEAD");
  };
  git(upstream, "init", "-q", "-b", "main");
  const base = { ref: "main", sha: commit("app.js", "main\n") };
  git(upstream, "switch", "-qc", "feature");
  app.push = (path, content) => app.pr = { number: 8, state: "open", title: content, base,
    head: { ref: "feature", sha: commit(path, content) } };
  app.push("app.js", "first\n");
  git(cwd, "clone", "-qb", "main", upstream, ".");
  git(cwd, "remote", "set-url", "origin", url);
  writeFileSync(join(cwd, ".env"), "example");
  const info = { full_name: "team/app" };
  app.state = { repo, pr: app.pr, info, list: { items: [app.pr] }, updatedAt: 123 };
  const request = {
    info: async () => info, pulls: async () => ({ items: [app.pr] }), pull: async () => app.pr,
    thread: async () => ({ comments: [] }), lineComments: async () => app.notes ?? [],
    files: async () => ({ items: [{ filename: "app.js", status: "modified" }] }),
  };
  app.request = request;
  app.start = () => {
    const host = {
      globalThis: { [Symbol.for("herdr.files-code.reviews")]: { open() {}, canAdvance: () => !app.unsaved } },
      projectContext: () => ctx, focused: () => ({ space: app.focus }), layout: () => null, panes: () => [],
      spaces: () => structuredClone(app.spaces), shared: key => structuredClone(app.shared[key]),
      setShared: (key, value) => { app.shared[key] = structuredClone(value); },
      run(name, args) {
        app.commands.push([name, args]);
        if (name === "space.new") app.spaces.push({ id: 2, folder: args.folder, name: args.name, tabs: [{ id: 3, name: args.tab }] });
        if (name === "space.select") app.focus = args.id;
        if (name === "space.rename") app.spaces[1].name = args.name;
        if (name === "tab.rename") app.spaces[1].tabs[0].name = args.name;
      },
      resolveRemote, parseRemote, appHome: () => "/test", readAccounts: async () => ({ saved: [profile] }),
      readTextFile: async path => path === "/test/mods/worktree-code/setup.py" ? helper : null,
      credential: async () => "fixture", provider: () => request,
      savePage: async () => {}, savedPage: async () => null,
      async exec(cmd, args, options) {
        assert.equal(options.cwd, cwd);
        if (cmd === "env") {
          app.fetches++;
          if (app.offline) return { code: 128 };
          const gitArgs = args.slice(args.indexOf("git") + 1);
          assert.ok(gitArgs.includes("fetch") && gitArgs.includes("origin"));
          gitArgs[gitArgs.indexOf("origin")] = upstream;
          return command("git", gitArgs, cwd);
        }
        assert.ok(cmd === "git" || cmd === "python3");
        return command(cmd, args, cwd);
      },
    };
    const load = (file, ...names) => Object.assign(host, functionsFrom(new URL(file + ".js", mod), { ...host }, names));
    load("project", "repositories");
    load("origins", "refreshOrigins", "cachedOrigin", "originSnapshot");
    load("gitverse-diff", "commitFiles", "readCommitDiff", "oid", "reviewGit");
    load("comparisons", "prCommits", "compareCommits");
    load("review-source", "reviewFolder", "reviewSource");
    load("review", "revision");
    load("published", "publishedIndex");
    load("batch", "ReviewBatch");
    load("branches", "validBranchName");
    load("review-worktree", "prepareWorktree", "fastForwardWorktree");
    load("review-restore", "reviewRecord", "validRecord", "savedReviewTarget", "restoreReview");
    load("review-mode", "ReviewMode");
    Object.assign(host, refreshHost(host));
    load("workspace", "reviewUpdates", "comparisonFiles", "mountReviews", "showInChanges", "refreshAll", "reviewState", "pendingReview", "remember");
    const rail = { repo };
    host.mountReviews(rail);
    const { cx, settle } = events();
    app.drain = async () => { rail.reviews.drain(cx); await settle(); };
    app.api = host.globalThis[Symbol.for("herdr.git-reviews")];
    app.open = async () => {
      await host.originSnapshot(ctx);
      await host.showInChanges(ctx, app.state, request, true);
      await app.drain();
      return app.api.mode(2);
    };
    app.refresh = () => host.refreshAll(app.state, request, ctx);
    app.host = host;
  };
  app.start();
  return app;
}

test("Refresh fetches before diffing, advances the same review twice and restores its new revision after restart", async t => {
  const a = fixture(t);
  const first = await a.open();
  assert.ok(first?.worktree);
  const { id, worktree, branch } = first;
  assert.equal(a.fetches, 0);
  writeFileSync(join(worktree, ".env"), "worktree only");
  const newer = a.push("new.js", "latest\n");
  a.notes = [{ id: 11, body: "visible", path: "new.js", side: "RIGHT", line: 1, author: "sam" }];
  const result = await a.refresh();
  assert.equal(result.warning, undefined);
  assert.equal(result.advanced, 1);
  assert.equal(a.api.mode(2), first);
  assert.equal(first.fileAt("new.js").status, "added");
  assert.equal(first.comments.count("new.js"), 1);
  assert.equal(first.version, 1);
  assert.equal(a.host.reviewState(a.ctx, id).pr.head.sha, newer.head.sha);
  assert.ok(a.spaces[1].name.endsWith(newer.head.sha.slice(0, 8)));
  assert.ok(a.spaces[1].tabs[0].name.endsWith(newer.head.sha.slice(0, 8)));
  assert.equal(a.git(worktree, "rev-parse", "HEAD"), newer.head.sha);
  assert.equal(a.git(a.ctx.cwd, "rev-parse", "origin/feature"), newer.head.sha);
  assert.equal(a.git(a.ctx.cwd, "rev-parse", "HEAD"), newer.base.sha);
  assert.equal(a.fetches, 1);
  a.focus = 1;
  a.start();
  a.spaces[1].name = "my space";
  a.spaces[1].tabs[0].name = "server";
  const last = a.push("app.js", "main\n");
  a.commands.length = 0;
  delete a.shared["git-reviews.origins"];
  const update = await a.host.refreshAll(null, null, null);
  assert.equal(update.warning, undefined);
  assert.equal(update.advanced, 1);
  assert.equal(a.focus, 1);
  assert.deepEqual(a.commands, []);
  assert.equal(a.api.mode(2).fileAt("app.js"), undefined);
  assert.equal(a.git(worktree, "rev-parse", "HEAD"), last.head.sha);
  assert.equal(a.shared["git-reviews.spaces"][0].headSha, last.head.sha);
  assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "worktree only");
  a.start();
  a.focus = 2;
  await a.drain();
  const restored = a.api.mode(2);
  assert.deepEqual([restored.id, restored.branch, restored.worktree, restored.headSha], [id, branch, worktree, last.head.sha]);
  assert.equal(a.fetches, 2, "reopening is local");
  a.push("new.js", "changes\n");
  await restored.refresh();
  assert.equal(restored.headSha, a.pr.head.sha);
  restored.batch.start();
  assert.ok(a.host.pendingReview(a.ctx, repo, a.pr), "a new draft uses the updated revision");
  assert.deepEqual(a.commands, []);
});

test("Refresh keeps the old worktree and session when blocked, with no replacement tab or checkout", async t => {
  const a = fixture(t);
  const session = await a.open(), old = session.headSha;
  a.commands.length = 0;
  a.push("app.js", "updated\n");
  a.offline = true;
  await assert.rejects(session.refresh(), /fetch/i);
  a.offline = false;
  a.unsaved = true;
  await assert.rejects(session.refresh(), /editing files/);
  a.unsaved = false;
  const typing = await a.host.refreshAll({ ...a.state, restoredOnly: true }, a.request, a.ctx, () => true);
  assert.match(typing.warning, /draft comments/);
  const drafts = new Map([[a.host.revision(a.state.pr), { text: "in progress" }]]);
  a.host.remember(a.ctx, { ...a.state, drafts });
  await assert.rejects(session.refresh(), /draft comments/);
  drafts.clear();
  const file = join(session.worktree, "app.js");
  writeFileSync(file, "dirty\n");
  await assert.rejects(session.refresh(), /local changes/);
  assert.equal(session.advancing, false);
  assert.equal(readFileSync(file, "utf8"), "dirty\n");
  writeFileSync(file, "first\n");
  session.batch.start();
  await assert.rejects(session.refresh(), /pending review/);
  assert.equal(session.version, 0);
  assert.equal(session.headSha, old);
  assert.equal(a.git(session.worktree, "rev-parse", "HEAD"), old);
  assert.deepEqual(a.commands, []);
  assert.equal(a.api.mode(2), session);
  assert.equal(a.spaces.length, 2);
});

test("A failed selected card does not block independent worktrees and a moving head never advances", async t => {
  const a = fixture(t);
  const session = await a.open(), first = session.headSha;
  const next = a.push("new.js", "advance\n");
  a.notes = [{ id: 1, body: "note", path: "new.js", side: "RIGHT", line: 1, author: "sam" }];
  let reads = 0;
  a.request.pull = async () => ++reads === 1 ? next : { ...next, head: { ...next.head, sha: "d".repeat(40) } };
  await assert.rejects(session.refresh(), /request changed/);
  assert.equal(session.headSha, first);
  a.request.pull = async n => {
    if (n !== next.number) throw new Error("No access to selected PR");
    return next;
  };
  a.state = { ...a.state, pr: { ...next, number: 9 } };
  a.request.pulls = async () => ({ items: [a.state.pr, next] });
  await assert.rejects(a.refresh(), /No access/);
  assert.equal(session.headSha, next.head.sha);
  assert.equal(a.git(session.worktree, "rev-parse", "HEAD"), next.head.sha);
});

test("Switching between all, a commit and an update keeps the checkout, comments and full review intact", async t => {
  const a = fixture(t);
  const session = await a.open(), first = session.headSha;
  const second = a.push("second.js", "second\n");
  a.notes = [{ id: 1, body: "visible", path: "second.js", side: "RIGHT", line: 1, author: "sam" }];
  await session.refresh();
  const all = session.files;
  assert.equal(all.length, 2);
  assert.equal(session.updates.length, 1);
  assert.equal(session.updates[0].from, first);
  assert.equal(session.updates[0].to, second.head.sha);
  assert.deepEqual(Array.from(await session.commits(), c => c.sha), [second.head.sha, first]);
  const spec = { kind: "commit", sha: first };
  a.unsaved = true;
  await assert.rejects(session.compare(spec), /editing files/);
  a.unsaved = false;
  const batch = session.batch;
  batch.start();
  batch.add("private draft", { path: "second.js", line: 1, side: "RIGHT" });
  await session.compare(spec);
  assert.equal(session.comparison.to, first);
  assert.equal(session.files.length, 1);
  assert.equal(session.fileAt("second.js"), undefined);
  assert.equal(await session.source(session.files[0]), "first\n");
  assert.deepEqual(Array.from(await session.folder(), f => f.name), ["app.js"]);
  assert.equal(session.headSha, second.head.sha);
  assert.equal(session.comments, undefined);
  assert.equal(session.batch, null);
  assert.throws(() => batch.start(), /all changes/);
  await assert.rejects(session.comment("not here", { path: "app.js", line: 1, side: "RIGHT" }), /all changes/);
  const update = { kind: "update", ...session.updates[0] };
  await session.compare(update);
  assert.equal(session.files[0].filename, "second.js");
  assert.equal(session.files.length, 1);
  assert.equal(await session.source(session.files[0]), "second\n");
  await assert.rejects(session.compare({ ...update, from: second.base.sha }), /no longer available/);
  await assert.rejects(session.compare({ ...spec, sha: second.base.sha }), /not in this request/);
  assert.equal(session.comparison.kind, "update");
  await session.compare(null);
  assert.equal(session.files, all);
  assert.equal(session.batch.items[0].body, "private draft");
  assert.equal(session.comments.count("second.js"), 1);
  assert.equal(a.git(session.worktree, "rev-parse", "HEAD"), second.head.sha);
  assert.equal(a.fetches, 1);
  assert.equal(a.spaces.length, 2);
  assert.doesNotMatch(JSON.stringify(a.shared["git-reviews.versions"]), /private draft|second.js|github-01|visible|team|sam/);
});

test("A rewritten PR with identical files has an empty update, even after restart and repeated refresh", async t => {
  const a = fixture(t);
  const session = await a.open();
  a.push("second.js", "unchanged\n");
  await session.refresh();
  const before = session.headSha, tree = a.git(a.upstream, "rev-parse", "HEAD^{tree}");
  const after = a.git(a.upstream, "commit-tree", tree, "-p", a.pr.base.sha, "-m", "Squash two commits");
  a.git(a.upstream, "update-ref", "refs/heads/feature", after);
  a.pr = { ...a.pr, head: { ...a.pr.head, sha: after } };
  for (let i = 0; i < 2; i++) {
    const result = await a.refresh();
    assert.ok(result.warning);
    assert.equal(result.advanced, 0);
    assert.equal(session.updates.length, 2);
    assert.equal(session.updates[0].from, before);
    assert.equal(session.updates[0].to, after);
  }
  const spec = { kind: "update", from: before, to: after };
  await a.host.showInChanges(a.ctx, { ...a.state, pr: a.pr }, a.request, false, spec);
  assert.equal(a.api.mode(2), session);
  assert.equal(session.files.length, 0);
  assert.equal(session.headSha, before);
  assert.equal(a.git(session.worktree, "rev-parse", "HEAD"), before);
  assert.equal(a.spaces.length, 2);
  a.start();
  await a.drain();
  const restored = a.api.mode(2);
  assert.equal(restored.updates.length, 2);
  await restored.compare(spec);
  assert.equal(restored.files.length, 0);
  await restored.compare(null);
  assert.equal(restored.files.length, 2);
  assert.equal(a.fetches, 3);
  assert.equal(a.git(restored.worktree, "rev-parse", "HEAD"), before);
});

test("View diff across rewrites reads a deletion from the previous source, not the merge base", async t => {
  const a = fixture(t);
  const session = await a.open();
  a.git(a.upstream, "switch", "-qc", "replacement", a.pr.base.sha);
  a.git(a.upstream, "rm", "app.js");
  const newer = a.push("other.js", "changed\n");
  a.git(a.upstream, "branch", "-f", "feature", newer.head.sha);
  assert.ok((await a.refresh()).warning);
  await session.compare({ kind: "update", ...session.updates[0] });
  const file = session.fileAt("app.js");
  assert.equal(file.status, "removed");
  assert.equal(await session.source(file), "first\n");
  assert.deepEqual(Array.from(await session.folder(), f => f.name), ["other.js"]);
  assert.equal(readFileSync(join(session.worktree, "app.js"), "utf8"), "first\n");
});

test("Fast-forward replaces a selected comparison with the new full PR without replaying a stale selection", async t => {
  const a = fixture(t);
  const session = await a.open();
  await session.compare({ kind: "commit", sha: session.headSha });
  await session.refresh();
  assert.equal(session.comparison.kind, "commit");
  assert.equal(session.updates.length, 0);
  a.push("new.js", "updated\n");
  await session.refresh();
  assert.equal(session.comparison, null);
  assert.equal(session.files.length, 2);
  assert.equal(session.updates.length, 1);
});

test("Opening an individual commit directly defers the full comparison until Show all changes", async t => {
  const a = fixture(t);
  let reads = 0;
  const files = a.request.files;
  a.request.files = async (...args) => {
    reads++;
    if (reads === 1) throw new Error("Offline");
    return files(...args);
  };
  await a.host.originSnapshot(a.ctx);
  const spec = { kind: "commit", sha: a.pr.head.sha };
  await a.host.showInChanges(a.ctx, a.state, a.request, false, spec);
  await a.drain();
  const session = a.api.mode(2);
  assert.equal(session.comparison.kind, "commit");
  assert.equal(reads, 0);
  await assert.rejects(session.compare(null), /Offline/);
  assert.equal(session.comparison.kind, "commit");
  await session.compare(null);
  assert.equal(session.comparison, null);
  await session.compare(spec);
  await session.compare(null);
  assert.equal(reads, 2);
  assert.equal(a.fetches, 0);
});
