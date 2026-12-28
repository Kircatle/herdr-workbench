import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";
import { refreshHost } from "./review-refresh-host.mjs";

const mod = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const editor = new URL("../packages/editor/mods/files-code/", import.meta.url);
const { revision } = functionsFrom(new URL("review.js", mod), {}, ["revision"]);
const { ReviewBatch } = functionsFrom(new URL("batch.js", mod), {}, ["ReviewBatch"]);
const { publishedIndex } = functionsFrom(new URL("published.js", mod), {}, ["publishedIndex"]);
const { mediaPreview } = functionsFrom(new URL("review-markdown.js", mod), {}, ["mediaPreview"]);
const { reviewDocument } = functionsFrom(new URL("source-control.js", editor), {}, ["reviewDocument"]);
const bridge = Symbol.for("herdr.files-code.reviews");
const registry = Symbol.for("herdr.git-reviews");

function setup(open) {
  const ctx = { on: "box", cwd: "/app", space: "s" };
  const app = { ctx, shared: {}, actions: [], reads: [], writes: [], saved: [], tabs: [], panes: [] };
  const repo = { profile: { kind: "gitlab", api: "https://code.corp/api/v4", site: "https://code.corp", slot: "git-test123" },
    owner: "team", repo: "app" };
  const pr = { number: 42, title: "Review changes", base: { ref: "main", sha: "abc" }, head: { ref: "feat", sha: "xyz" } };
  app.state = { repo, info: { full_name: "team/app" }, pr, list: { items: [pr] }, updatedAt: 123 };
  app.files = [{ filename: "photo.jpg", status: "added" },
    { filename: "src/app.ts", patch: "@@ -1 +1 @@\n-old\n+secret line", status: "modified" }];
  app.request = {
    async files(_, page) { app.reads.push(page); return { items: [app.files[page - 1]], hasMore: page < app.files.length }; },
    async pulls() { return { items: [app.newPR ?? pr] }; },
    async pull() { return app.newPR ?? pr; },
    async thread() { return { comments: app.writes }; },
    async comment(pr, body, target) { app.writes.push({ pr, body, target }); },
  };
  const host = {
    globalThis: {}, revision, ReviewBatch, publishedIndex, projectContext: () => app.ctx, focused: () => ({ space: app.physical ?? app.ctx.space, pane: app.pane }),
    shared: name => app.shared[name], setShared: (name, value) => { app.shared[name] = value; },
    reviewSource: (...args) => app.source(...args), reviewFolder: (...args) => app.folder(...args),
    credential: async profile => { assert.equal(profile, repo.profile); return "test-secret"; },
    provider: (received, token) => { assert.equal(received, repo); assert.equal(token, "test-secret"); return app.request; },
    savePage: async (received, state) => { assert.equal(received, repo); app.saved.push(state); },
    openOverlay: options => app.actions.push(["overlay", options]),
    mediaPreview,
    run(name, options) {
      app.actions.push([name, options]);
      if (name === "space.select") app.physical = options.id;
      if (name === "space.new") app.space = { id: "pr-space", machine: options.machine, folder: options.folder, tabs: [] };
      if (name === "pane.focus") app.pane = options.pane;
      if (name === "files-code.refresh_diff") app.command?.("refresh_diff");
    },
  };
  Object.assign(host, functionsFrom(new URL("review-mode.js", mod), {
    ...host, layout: () => null, spaces: () => app.space ? [app.space] : [], panes: () => app.panes,
    prepareWorktree: async () => ({ path: "/worktree", env: "missing", branch: "herdr/mr-42" }), reviewRecord: () => null,
  }, ["ReviewMode"]));
  Object.assign(host, refreshHost(host));
  const workspace = functionsFrom(new URL("workspace.js", mod), host,
    ["mountReviews", "reviewState", "remember", "remembered", "forgetProject", "canOpenEditor", "showInChanges",
      "reviewById", "takeComment", "startReview", "pendingReview", "refreshAll", "refreshStatus"]);
  const { openReview, Files } = functionsFrom(new URL("main.js", editor), {
    ...host, View: class {}, reviewDocument, revision: diff => diff.prefix + " #" + diff.number,
    spaces: () => [{ active: true, id: app.physical ?? app.ctx.space, tabs: app.tabs }], panes: () => app.panes,
    absolute: (dir, file) => dir + "/" + file,
    props: () => app.props, checking: () => false, loadProjectIcons() {},
    nextCommand: () => new Promise(resolve => { app.command = resolve; }),
    SplitDiff: class {
      constructor(doc) { this.full = !!doc.diff.full; this.refreshes = []; }
      setFull(full) { this.full = full; }
      refresh() { this.refreshes.push(this.full); }
      close() {}
    },
  }, ["openReview", "Files"]);
  host.globalThis[bridge] = { open: open ?? openReview };
  const rail = { repo };
  const unmount = workspace.mountReviews(rail);
  app.drain = async () => {
    const { cx, settle } = events();
    rail.reviews.drain(cx);
    rail.publishReviews(cx);
    await settle();
  };
  return { app, workspace, ctx, api: host.globalThis[registry], unmount, Files };
}

test("Open in Changes shows the first text patch in the native tab without persisting the review", async () => {
  const { app, workspace, ctx, api, unmount } = setup();
  await workspace.showInChanges(ctx, app.state, app.request);
  assert.deepEqual(app.reads, [1, 2]);
  const session = api.current(ctx);
  assert.equal(session.updatedAt, app.state.updatedAt);
  assert.equal(session.files.length, 2);
  assert.equal(session.prefix, "MR");
  assert.deepEqual(app.actions.map(([key, args]) => args.child ?? args.id ?? key), ["main", "changes", "panel", "tab.new"]);
  const tab = app.actions.at(-1)[1];
  assert.equal(tab.props.file, "src/app.ts");
  assert.equal(tab.props.on, "box");
  assert.equal(tab.props.diff.kind, "review");
  assert.equal(Object.hasOwn(tab.props.diff, "full"), false);
  assert.equal(tab.props.diff.commit, session.id);
  assert.equal(tab.name, "/app/src/app.ts (MR #42)");
  assert.doesNotMatch(JSON.stringify([app.shared, app.actions]), /secret|patch|token|git-test123|https:/);
  assert.equal(api.current({ ...ctx, on: null }), null);
  assert.equal(api.current({ ...ctx, space: "other" }), null);
  api.leave(session.id);
  assert.equal(api.current(ctx), null);
  assert.equal(api.latest(ctx), session);
  await workspace.showInChanges(ctx, app.state, app.request);
  assert.equal(api.current(ctx), session);
  assert.deepEqual(app.reads, [1, 2]);
  session.openReview();
  assert.equal(app.actions.at(-1)[1].props.reviewId, session.id);
  assert.equal(workspace.reviewState(ctx, session.id), app.state);
  unmount();
  assert.equal(workspace.canOpenEditor(ctx), false);
});

test("Open in Files shows the full review even with an editable branch and working file already open", async () => {
  const { app, ctx, workspace, api } = setup();
  app.state.repo.remote = "origin";
  await workspace.showInChanges(ctx, app.state, app.request, true);
  await app.drain();
  const session = api.mode("pr-space");
  assert.equal(session.branch, "herdr/mr-42");
  const [command, tab] = app.actions.at(-1);
  assert.equal(command, "tab.new");
  assert.equal(tab.space, "pr-space");
  assert.equal(tab.props.root, ctx.cwd);
  assert.equal(tab.props.diff.kind, "review");
  assert.equal(tab.props.diff.full, true);
  assert.equal(tab.props.diff.commit, session.id);
  app.pane = "edit";
  app.panes.push({ mod: "files-code", tab: "draft", pane: "edit" });
  app.tabs.push({ id: "draft", active: true });
  app.shared["files-code.documents"] = {
    edit: { root: session.worktree, file: tab.props.file, on: ctx.on, unsaved: { kind: "M" } },
  };
  app.actions.length = 0;
  await workspace.showInChanges(ctx, app.state, app.request, true);
  assert.deepEqual(app.actions.map(([name]) => name), ["layout.select", "layout.select", "layout.show", "tab.new"]);
  assert.deepEqual(app.actions.at(-1)[1].props, tab.props);
  assert.deepEqual(app.reads, [1, 2]);
});

test("The editor prefers the focused document only within the same project folder and machine", async () => {
  for (const [root, on, full, expected] of [
    ["/app", "box", true, "src/active.ts"],
    ["/app", "box", false, "src/active.ts"],
    ["/app", "other", true, "src/app.ts"],
    ["/app", null, false, "src/app.ts"],
    ["/other", "box", true, "src/app.ts"],
  ]) {
    const { app, ctx, workspace, api } = setup();
    app.files.push({ filename: "src/active.ts", status: "added", patch: "@@ -0,0 +1 @@\n+private content" });
    app.pane = "editor";
    app.shared["files-code.documents"] = { editor: { root, on, file: "src/original.ts", currentFile: "src/active.ts" } };
    await workspace.showInChanges(ctx, app.state, app.request, full);
    assert.equal(app.actions[1][1].stack, "panel-body");
    assert.equal(app.actions[1][1].child, full ? "files" : "changes");
    const [command, tab] = app.actions.at(-1);
    assert.equal(command, "tab.new");
    assert.equal(tab.props.file, expected);
    assert.equal(tab.props.diff.commit, api.current(ctx).id);
    assert.equal(Object.hasOwn(tab.props.diff, "full"), full);
    if (full) assert.equal(tab.props.diff.full, true);
    assert.doesNotMatch(JSON.stringify(tab), /private content|secret line|patch/);
  }
});

test("Switching Files and Changes focuses the existing review file and updates its mode without a duplicate", async () => {
  const { app, ctx, workspace, api, Files } = setup();
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx), tab = app.actions.at(-1)[1];
  // Mount the editor's real command listener with the tab returned by openReview.
  app.props = tab.props;
  app.pane = "review";
  app.panes.push({ mod: "files-code", tab: "existing", pane: app.pane });
  app.tabs.push({ id: "existing", name: tab.name, active: true });
  app.shared["files-code.documents"] = { review: tab.props };
  const view = new Files();
  view.init({}, { timer: { every() {} }, spawn: fn => fn({}) });
  assert.equal(view.paneId, "review");
  for (const full of [true, false, true]) {
    app.pane = "terminal";
    app.actions.length = 0;
    await workspace.showInChanges(ctx, app.state, app.request, full);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(api.current(ctx), session);
    assert.deepEqual(app.actions.map(([name]) => name),
      ["layout.select", "layout.select", "layout.show", "pane.focus", "files-code.refresh_diff"]);
    assert.equal(app.actions[1][1].child, full ? "files" : "changes");
    assert.equal(app.actions[3][1].pane, "review");
    assert.equal(view.diff.full, full);
  }
  assert.deepEqual(view.diff.refreshes, [true, false, true]);
  assert.deepEqual(app.reads, [1, 2]);
  app.actions.length = 0;
  app.newPR = { ...app.state.pr, head: { ref: "feat", sha: "next" } };
  await session.refresh();
  assert.equal(app.actions[1][1].child, "files");
  const [command, newTab] = app.actions.at(-1);
  assert.equal(command, "tab.new");
  assert.equal(newTab.props.diff.full, true);
  assert.notEqual(newTab.props.diff.commit, session.id);
  view.close();
});

test("Files and Changes share one snapshot and let the editor retain its view across a revision change", async () => {
  const modes = [];
  const { app, ctx, workspace, api } = setup((session, full) => modes.push([session.id, full]));
  await workspace.showInChanges(ctx, app.state, app.request, true);
  const first = api.current(ctx);
  await workspace.showInChanges(ctx, app.state, app.request);
  await workspace.showInChanges(ctx, app.state, app.request, true);
  assert.deepEqual(modes, [[first.id, true], [first.id, false], [first.id, true]]);
  assert.deepEqual(app.reads, [1, 2]);
  app.newPR = { ...app.state.pr, head: { ref: "feat", sha: "new-tip" } };
  await first.refresh();
  const next = api.current(ctx);
  assert.notEqual(next.id, first.id);
  assert.deepEqual(modes.at(-1), [next.id, undefined]);
});

test("The review tree registers stable files by path without adding them to Changes or saving their contents", async () => {
  const { app, ctx, workspace, api } = setup(() => {});
  app.state.repo.remote = "origin";
  const root = [{ name: "src", dir: true }, { name: "README", dir: false }];
  const src = [{ name: "app.ts", dir: false }, { name: "utils.ts", dir: false }];
  const reads = [];
  app.folder = async (context, pr, path) => {
    assert.equal(context, ctx);
    assert.equal(pr, app.state.pr);
    return path === "" ? root : src;
  };
  app.source = async (context, pr, file) => {
    reads.push([context, pr, file]);
    return "private blob " + file.filename;
  };
  await workspace.showInChanges(ctx, app.state, app.request, true);
  assert.equal(api.current(ctx), null);
  assert.deepEqual(app.actions.map(([name]) => name), ["gitverse.open_space"]);
  await app.drain();
  const session = api.current(ctx), changed = session.files[1];
  assert.equal(app.physical, "pr-space");
  assert.equal(api.mode("pr-space"), session);
  const working = { space: "pr-space", cwd: "/worktree", on: ctx.on };
  assert.equal(api.current(working), session);
  assert.equal(api.latest(working), session);
  assert.equal(api.current({ ...working, space: ctx.space }), null);
  assert.equal(api.current({ ...working, on: null }), null);
  assert.equal(api.current({ ...working, cwd: ctx.cwd }), null);
  assert.equal(api.mode(ctx.space), undefined);
  assert.equal(session.fileAt("src/app.ts"), changed);
  assert.equal(await session.source(changed), "private blob src/app.ts");
  assert.equal(session.fileAt("src/utils.ts"), undefined);
  assert.equal(await session.folder(""), root);
  assert.equal(session.fileAt("src"), undefined);
  assert.equal(session.fileAt("README").filename, "README");
  assert.equal(await session.folder("src"), src);
  const unchanged = session.fileAt("src/utils.ts");
  assert.deepEqual(structuredClone(unchanged), { filename: "src/utils.ts", status: "unchanged" });
  await session.folder("src");
  assert.equal(session.fileAt("src/utils.ts"), unchanged);
  assert.equal(session.fileAt("src/app.ts"), changed);
  assert.equal(await session.source(unchanged), "private blob src/utils.ts");
  await assert.rejects(session.source({ ...changed }), /Select a file/);
  await assert.rejects(session.source({ ...unchanged }), /Select a file/);
  await assert.rejects(session.source({ filename: "unexpected" }), /Select a file/);
  assert.deepEqual(reads, [[ctx, app.state.pr, changed], [ctx, app.state.pr, unchanged]]);
  assert.deepEqual([...session.files], app.files);
  assert.doesNotMatch(JSON.stringify([app.actions, app.shared, app.saved, session]), /private blob|utils.ts/);
  await assert.rejects(session.comment("test", { path: unchanged.filename, line: 1 }), /Select a line/);
  assert.deepEqual(app.writes, []);
});

test("Unchanged file comments use only lines in a verified review blob and never add the file to Changes", async () => {
  const { app, ctx, workspace, api } = setup(() => {});
  app.state.repo.remote = "origin";
  const path = "src/stable.ts";
  app.folder = async () => [{ name: "stable.ts", dir: false }];
  app.source = async () => "first\r\n\r\nlast\r\n";
  await workspace.showInChanges(ctx, app.state, app.request, true);
  await app.drain();
  const session = api.current(ctx);
  const target = { path, side: "RIGHT", line: 3, old: 3, next: 3 };
  await assert.rejects(session.comment("test", target), /Select a line/);
  const file = await session.resolveFile(path);
  await assert.rejects(session.comment("test", target), /Select a line/);
  await session.source(file);
  for (const change of [{ line: 4 }, { line: 0 }, { line: 1.5 }, { side: "LEFT" }, { path: "src/unseen.ts" }, { reply: 9 }])
    await assert.rejects(session.comment("test", { ...target, ...change }), /Select a line/);
  assert.deepEqual(app.writes, []);
  await session.comment("inline", target);
  assert.deepEqual(app.writes, [{ pr: app.state.pr, body: "inline", target }]);
  assert.deepEqual([...session.files], app.files);
  assert.doesNotMatch(JSON.stringify(app.shared), /stable.ts|inline/);
});

test("An explicit discussion post quotes the reviewed path and line, without including source code", async () => {
  const { app, ctx, workspace, api } = setup();
  app.state.pr.head.sha = "ab".repeat(20);
  const path = app.files[1].filename = "src/with`ticks.ts";
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx);
  const target = { path, side: "RIGHT", line: 1, old: 1, next: 1 };
  await session.discussLine("Check this", target);
  assert.deepEqual(app.writes, [{ pr: app.state.pr, target: undefined,
    body: "`` src/with`ticks.ts:1 `` · new · head `abababababab`\n\nCheck this" }]);
  app.shared["git-accounts.changed"] = 2;
  await assert.rejects(session.discussLine("Again", target), /changed/);
  assert.equal(app.writes.length, 1);
});

test("Full files and folders require a project remote and reject stale or failed reads", async () => {
  const { app, ctx, workspace, api } = setup(() => {});
  app.source = app.folder = assert.fail;
  await workspace.showInChanges(ctx, app.state, app.request, true);
  const session = api.current(ctx), file = session.files[1];
  await assert.rejects(session.folder(""), /Split/);
  await assert.rejects(session.source(file), /Split/);
  app.state.repo.remote = "origin";
  app.folder = async () => { throw new Error("Missing tree"); };
  await assert.rejects(session.folder("src"), /Missing tree/);
  assert.equal(session.fileAt("src/private"), undefined);
  let finish;
  app.folder = () => new Promise(resolve => { finish = resolve; });
  const tree = session.folder("src");
  app.ctx = { ...ctx, cwd: "/elsewhere" };
  finish([{ name: "private", dir: false }]);
  await assert.rejects(tree, /changed/);
  assert.equal(session.fileAt("src/private"), undefined);
  await assert.rejects(session.source(file), /changed/);
  app.ctx = ctx;
  app.source = () => new Promise(resolve => { finish = resolve; });
  const blob = session.source(file);
  app.shared["git-accounts.changed"] = 2;
  finish("private blob");
  await assert.rejects(blob, /changed/);
  await assert.rejects(session.folder(""), /changed/);
  await assert.rejects(session.source(file), /changed/);
});

test("Review snapshots are invalidated on a changed account, and line comments stay scoped to the reviewed PR", async () => {
  const { app, ctx, workspace, api } = setup();
  workspace.remember(ctx, app.state);
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx);
  const target = { path: "src/app.ts", side: "RIGHT", line: 1 };
  await session.comment("inline", target);
  assert.deepEqual(app.writes, [{ pr: app.state.pr, body: "inline", target }]);
  app.ctx = { ...ctx, cwd: "/another" };
  await assert.rejects(session.comment("oops", target), /changed/);
  app.ctx = ctx;
  app.shared["git-accounts.changed"] = 2;
  assert.equal(workspace.remembered(ctx, app.state.repo), undefined);
  assert.equal(api.get(session.id), undefined);
  await assert.rejects(session.comment("oops", target), /changed/);
  assert.equal(app.writes.length, 1);
});

test("Editor and picker share a private queue across files and views, scoped to the exact account and revision", async () => {
  const { app, ctx, workspace, api } = setup(() => {});
  const { repo, pr } = app.state;
  repo.remote = "origin";
  app.folder = async () => [{ name: "same.ts", dir: false }];
  app.source = async () => "same\n";
  await workspace.showInChanges(ctx, app.state, app.request, true);
  await app.drain();
  const session = api.current(ctx), batch = session.batch;
  const line = { path: "src/app.ts", side: "LEFT", line: 1, old: 1, next: null };
  const stable = { path: "src/same.ts", side: "RIGHT", line: 1, old: 1, next: 1 };
  assert.throws(() => batch.add("test", stable), /Select a line/);
  assert.throws(() => batch.add(" ", line), /Write a comment/);
  assert.equal(batch.active, false);
  batch.start();
  const pending = workspace.pendingReview(ctx, repo, pr);
  assert.equal(pending, workspace.startReview(ctx, repo, pr));
  await session.source(await session.resolveFile(stable.path));
  assert.throws(() => batch.add("test", { ...stable, line: 2 }), /Select a line/);
  batch.add("draft-old", line);
  line.line = 5;
  await workspace.showInChanges(ctx, app.state, app.request, false);
  assert.equal(api.current(ctx).batch, batch);
  batch.add("draft-new", stable);
  assert.equal(pending.items.length, 2);
  assert.equal(pending.items[0].target.line, 1);
  batch.open();
  const props = app.actions.at(-1)[1].props;
  assert.deepEqual(Object.keys(props), ["batchId"]);
  assert.equal(workspace.reviewById(props.batchId), pending);
  assert.doesNotMatch(JSON.stringify([app.actions, app.shared, app.saved, app.state, session]), /draft-old|draft-new|same.ts/);
  assert.equal(workspace.pendingReview(ctx, repo, { ...pr, number: 88 }), undefined);
  assert.equal(workspace.pendingReview(ctx, repo, { ...pr, head: { ...pr.head, sha: "new-sha" } }), undefined);
  assert.equal(workspace.pendingReview({ ...ctx, on: null }, repo, pr), undefined);
  assert.equal(workspace.pendingReview(ctx, { ...repo, owner: "other" }, pr), undefined);
  app.shared["git-accounts.changed"] = 42;
  assert.equal(workspace.pendingReview(ctx, repo, pr), undefined);
  assert.throws(() => pending.submit(), /changed/);
  assert.throws(() => batch.add("oops", stable), /changed/);
  assert.deepEqual(app.writes, []);
});

test("The rail publishes once, stops on rejection and retries only unconfirmed comments after an explicit move", async () => {
  const { app, ctx, workspace, api } = setup(() => {});
  await workspace.showInChanges(ctx, app.state, app.request);
  const batch = api.current(ctx).batch;
  const target = { path: "src/app.ts", side: "RIGHT", line: 1 };
  batch.add("first", target);
  batch.add("second", target);
  batch.add("third", target);
  const review = workspace.pendingReview(ctx, app.state.repo, app.state.pr);
  let loads = 0;
  app.request.comment = async (pr, body, target, requireOpen) => {
    assert.equal(pr, app.state.pr);
    assert.equal(requireOpen, true);
    app.writes.push({ body, target });
    if (body === "second") throw Object.assign(new Error("Outside diff"), { status: 422 });
  };
  app.request.thread = async () => { loads++; throw new Error("offline"); };
  review.submit();
  assert.throws(() => review.submit(), /changed/);
  assert.throws(() => review.discard(), /changed/);
  assert.throws(() => batch.add("late", target), /changed/);
  assert.deepEqual(app.writes, []);
  await app.drain();
  assert.equal(loads, 1);
  assert.equal(review.confirmed, 1);
  assert.equal(review.error, "Outside diff");
  assert.equal(review.sending, false);
  assert.deepEqual([...batch.items].map(i => i.body), ["second", "third"]);
  assert.deepEqual([...review.rejected], [batch.items[0].id]);
  review.discuss(batch.items[0]);
  assert.equal(batch.items[0].target, null);
  assert.equal(app.writes.length, 2);
  review.submit();
  await app.drain();
  assert.equal(loads, 2);
  assert.equal(batch.active, false);
  assert.equal(batch.items.length, 0);
  assert.equal(review.error, null);
  assert.deepEqual(app.writes.map(i => i.body), ["first", "second",
    "` src/app.ts:1 ` · new · head `xyz`\n\nsecond", "third"]);
});

test("Native inline submission never falls back automatically or duplicates successful writes after a later failure", async () => {
  const { app, ctx, workspace } = setup(() => {});
  const { repo, pr } = app.state;
  repo.profile.kind = "github";
  const batch = workspace.startReview(ctx, repo, pr);
  batch.add("a", { path: "src/a", side: "LEFT", line: 42 });
  assert.equal(batch.summary.body, "1 inline comment.");
  batch.add("b", { path: "src/b", side: "RIGHT", line: 5 });
  batch.add("general");
  assert.equal(batch.summary.body, "2 inline comments.");
  batch.update(batch.summary, "Please check both cases");
  const calls = [];
  app.request.commentBatch = async (snapshot, items, summary) => {
    assert.equal(snapshot, pr);
    assert.equal(summary, "Please check both cases");
    calls.push([...items].map(item => item.body));
    if (calls.length === 1) throw new Error("Connection lost");
  };
  app.request.comment = async (_, body) => { calls.push(body); throw new Error("Connection lost"); };
  batch.submit();
  await app.drain();
  assert.equal(batch.items.length, 3);
  assert.equal(batch.rejected.size, 0);
  assert.deepEqual(calls, [["a", "b"]]);
  batch.submit();
  await app.drain();
  assert.equal(batch.confirmed, 2);
  assert.equal(batch.summary, undefined);
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].body, "general");
  app.request.comment = async (_, body) => calls.push(body);
  batch.submit();
  await app.drain();
  assert.equal(batch.active, false);
  assert.deepEqual(calls, [["a", "b"], ["a", "b"], "general", "general"]);
});

test("GitVerse collapses a replacement split between pages into one review with both sides", async () => {
  const { app, ctx, workspace, api } = setup();
  app.state.repo.profile.kind = "gitverse";
  app.state.pr.changed_files = 1;
  app.files = [
    { filename: "mode", status: "removed", deletions: 1, patch: "@@ -1 +0,0 @@\n-old" },
    { filename: "mode", status: "added", additions: 1, patch: "@@ -0,0 +1 @@\n+new" },
  ];
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx);
  assert.equal(session.files.length, 1);
  assert.deepEqual(structuredClone(session.files[0]), { filename: "mode", status: "modified",
    additions: 1, deletions: 1, patch: "@@ -1 +0,0 @@\n-old\n@@ -0,0 +1 @@\n+new" });
});

test("GitVerse stops on unrelated files, missing paths or ambiguous duplicates before opening a tab", async () => {
  for (const [count, paths] of [[1, ["a", "b"]], [2, ["a"]], [2, ["a", "a"]], [1, ["../app"]], [1, [42]]]) {
    const { app, ctx, workspace, api } = setup();
    app.state.repo.profile.kind = "gitverse";
    app.state.pr.changed_files = count;
    app.files = paths.map(filename => ({ filename, status: "modified" }));
    await assert.rejects(workspace.showInChanges(ctx, app.state, app.request), /inconsistent|Invalid file path/);
    assert.equal(api.current(ctx), null);
    assert.equal(app.actions.length, 0);
  }
});

test("A manual refresh keeps a stable tab or opens a new revision only after all pages arrive", async () => {
  const { app, ctx, workspace, api } = setup();
  await workspace.showInChanges(ctx, app.state, app.request);
  const initial = api.current(ctx);
  await initial.refresh();
  assert.equal(api.current(ctx), initial);
  assert.ok(initial.updatedAt > app.state.updatedAt);
  assert.equal(app.saved[0].updatedAt, initial.updatedAt);
  assert.equal(app.actions.filter(([key]) => key === "tab.new").length, 1);
  app.newPR = { ...app.state.pr, head: { ref: "feat", sha: "new-tip" } };
  const files = app.files;
  app.files = [files[0], { filename: "../file" }];
  await assert.rejects(initial.refresh(), /Invalid/);
  assert.equal(api.current(ctx), initial);
  assert.equal(app.saved.length, 2, "the list refreshed independently of opening the changed diff");
  app.files = files;
  await initial.refresh();
  assert.notEqual(api.current(ctx).id, initial.id);
  assert.ok(api.current(ctx).updatedAt > app.state.updatedAt);
  assert.equal(app.saved.at(-1).pr.head.sha, "new-tip");
  assert.equal(workspace.remembered(ctx, app.state.repo).pr.head.sha, "new-tip");
  workspace.forgetProject(ctx);
  assert.equal(api.current(ctx), null);
  assert.equal(api.get(initial.id), undefined);
});

test("A changed GitLab merge base invalidates a cached comparison even with unchanged tips", async () => {
  const { app, ctx, workspace, api } = setup();
  await workspace.showInChanges(ctx, app.state, app.request);
  const initial = api.current(ctx);
  app.newPR = { ...app.state.pr, diff_refs: { base_sha: "a".repeat(40) } };
  await initial.refresh();
  assert.notEqual(api.current(ctx).id, initial.id);
  assert.deepEqual(app.reads, [1, 2, 1, 2]);
});

const note = { id: 1, path: "src/app.ts", side: "RIGHT", line: 1, author: "max", body: "published note" };

test("Counts include replies and unchanged files, ignore drafts and stale lines and follow a rename", () => {
  const rows = [
    { id: 2, replyTo: 1, body: "reply", createdAt: "2026-01-02" },
    { ...note, path: "src/old.ts", side: "LEFT", createdAt: "2026-01-01" },
    { ...note, id: 2, body: "duplicate" },
    { ...note, id: 3, path: "unchanged.ts" },
    { ...note, id: 4, pending: true }, { ...note, id: 5, outdated: true },
    { ...note, id: 6, deleted: true }, { ...note, id: 7, line: -1 },
    { ...note, id: 8, replyTo: 5 }, { ...note, id: 9, replyTo: 9 },
  ];
  const index = publishedIndex(rows, [{ filename: note.path, previous_filename: "src/old.ts", status: "renamed" }]);
  assert.equal(index.total, 3);
  assert.equal(index.count("src/old.ts"), 0);
  assert.equal(index.count("unchanged.ts"), 1);
  assert.equal(index.count(note.path), 2);
  assert.deepEqual(Array.from(index.forFile(note.path), row => row.side), ["LEFT", "LEFT"]);
});

test("Inline media hands the selected reply to one dialog without serializing its path, body or credentials", async () => {
  const { app, ctx, workspace, api } = setup();
  const body = "![private](https://example.org/secret.png)";
  app.request.lineComments = async () => [note, { replyTo: note.id, author: "Ada", body }];
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx);
  await session.refresh();
  const [parent, reply] = session.comments.forFile(note.path);
  assert.equal(session.mediaPreview(parent.body), null);
  assert.equal(session.mediaPreview(reply.body), "[private]");
  assert.throws(() => session.openComment("photo.jpg", reply), /comment changed/);
  assert.throws(() => session.openComment(note.path, { ...reply }), /comment changed/);
  const open = () => {
    session.openComment(note.path, reply);
    const [name, { props }] = app.actions.at(-1);
    assert.equal(name, "overlay");
    assert.deepEqual(Object.keys(props).sort(), ["commentKey", "reviewId"]);
    assert.equal(props.reviewId, session.id);
    assert.doesNotMatch(JSON.stringify([props, app.shared]), /app\.ts|secret|private|git-test123|https:/);
    return props.commentKey;
  };
  const previous = open(), key = open();
  assert.notEqual(previous, key);
  assert.equal(workspace.takeComment(session.id, previous), null);
  const preview = workspace.takeComment(session.id, key);
  assert.equal(preview.comment, reply);
  assert.equal(preview.path, note.path);
  assert.equal(preview.repo, app.state.repo);
  assert.equal(preview.pr.number, session.number);
  assert.equal(preview.context, ctx);
  assert.equal(workspace.takeComment(session.id, key), null);
  const stale = open();
  app.request.lineComments = async () => [];
  await session.refresh();
  assert.equal(workspace.takeComment(session.id, stale), null);
  assert.throws(() => session.openComment(note.path, reply), /comment changed/);
});

test("One picker refresh populates unopened PRs and clones without reading files, sharing drafts or persisting text", async () => {
  const { app, ctx, workspace, api } = setup();
  const another = { ...app.state.pr, number: 44 };
  app.request.pulls = async () => ({ items: [app.state.pr, another] });
  app.request.pull = async number => number === 44 ? another : app.state.pr;
  const calls = [];
  app.request.lineComments = async pr => {
    calls.push(pr.number);
    return [{ ...note, body: note.body + pr.number }];
  };
  const draft = workspace.startReview(ctx, app.state.repo, app.state.pr);
  draft.add("draft", null);
  const result = await workspace.refreshAll(app.state, app.request);
  assert.equal(workspace.refreshStatus(), null);
  assert.deepEqual(calls.sort(), [42, 44]);
  assert.deepEqual(app.reads, []);
  assert.equal(result.cards.size, 2);
  const clone = { ...ctx, space: "another", cwd: "/clone" };
  const remote = { ...app.state.repo, remote: "origin" };
  const saved = workspace.remembered(clone, remote);
  assert.equal(saved.repo, remote);
  assert.equal(saved.cards.get(44).ready, true);
  assert.equal(workspace.pendingReview(clone, remote, another), undefined);
  assert.equal(draft.items[0].body, "draft");
  app.ctx = clone;
  await workspace.showInChanges(clone, { ...saved, pr: another }, app.request);
  const session = api.latest(clone);
  assert.equal(session.comments.forFile(note.path)[0].body, note.body + "44");
  assert.deepEqual(calls.sort(), [42, 44]);
  assert.doesNotMatch(JSON.stringify(app.shared), /published note|draft|test-secret/);
  app.shared["git-accounts.changed"] = 99;
  assert.equal(workspace.remembered(clone, remote), undefined);
  assert.equal(api.get(session.id), undefined);
});

test("Published notes refresh in place, survive a failure, clear on an empty response and never move to a new revision", async () => {
  const { app, ctx, workspace, api } = setup();
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx);
  app.request.lineComments = async () => [note];
  await Promise.all([session.refresh(), session.refresh()]);
  assert.equal(app.saved.length, 1);
  assert.equal(session.comments.count(note.path), 1);
  app.request.lineComments = async () => { throw new Error("Unavailable"); };
  await assert.rejects(session.refresh(), /Unavailable/);
  assert.equal(session.comments.count(note.path), 1);
  app.request.lineComments = async () => [];
  await session.refresh();
  assert.equal(session.comments.count(note.path), 0);
  app.newPR = { ...app.state.pr, head: { ref: "feat", sha: "new-tip" } };
  app.request.lineComments = async () => [note];
  await workspace.refreshAll(app.state, app.request);
  assert.equal(api.current(ctx), session);
  assert.equal(session.comments.count(note.path), 0);
  assert.equal(workspace.reviewState(ctx, session.id).pr.head.sha, "xyz");
  assert.deepEqual(app.reads, [1, 2]);
  await workspace.showInChanges(ctx, workspace.remembered(ctx, app.state.repo), app.request);
  assert.equal(api.current(ctx).comments.count(note.path), 1);
});

test("GitVerse confirmed inline posts survive a missing list endpoint but failed sends never count", async () => {
  const { app, ctx, workspace, api } = setup();
  app.state.repo.profile.kind = "gitverse";
  await workspace.showInChanges(ctx, app.state, app.request);
  const session = api.current(ctx), target = { path: note.path, side: "RIGHT", line: 1 };
  app.request.comment = async () => ({ id: 5, user: { login: "alex" } });
  await session.comment(note.body, target);
  assert.equal(session.comments.forFile(note.path)[0].author, "alex");
  app.request.comment = async () => { throw new Error("Denied"); };
  await assert.rejects(session.comment("retry", target), /Denied/);
  app.request.lineComments = async () => { throw new Error("Method unavailable"); };
  await assert.rejects(session.refresh(), /Method unavailable/);
  assert.equal(session.comments.count(note.path), 1);
  assert.equal(session.comments.forFile(note.path)[0].body, note.body);
});
