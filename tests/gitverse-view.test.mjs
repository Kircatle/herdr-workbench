import test from "node:test";
import { createHash } from "node:crypto";
import { history } from "./gitverse-history-host.mjs";
import assert from "node:assert/strict";
import { events, functionsFrom, view } from "./mod-view.mjs";
import { refreshHost } from "./review-refresh-host.mjs";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const mod = name => new URL(name + ".js", dir);
const { DiffScroll } = functionsFrom(mod("diff-scroll"), {}, ["DiffScroll"]);
const syntax = functionsFrom(mod("syntax"), {}, ["initialTokens", "fencedTokens", "sourceColors"]);
const { highlightDiff, codeRuns } = functionsFrom(mod("diff-syntax"), { ...syntax }, ["highlightDiff", "codeRuns"]);
const { markdownBlocks, mediaPreview } = functionsFrom(mod("review-markdown"), { ...syntax, codeRuns, DiffScroll }, ["markdownBlocks", "mediaPreview"]);
const branches = functionsFrom(mod("branches"), {},
  ["listBranches", "createBranch", "deleteBranch", "canDeleteBranch", "getBranch"]);
const review = functionsFrom(mod("review"), { ...history, commitFiles: async () => null },
  ["pulls", "pull", "commits", "thread", "lineComments", "completeSummary", "revision", "files", "diffRows", "submitReview", "comment"]);
const hosts = functionsFrom(mod("hosts"), {}, ["services", "hosts", "resolveRemote", "manualRepo", "defaultApi", "account", "webUrl"]);
const { imageTarget } = functionsFrom(mod("review-media"), { ...hosts }, ["imageTarget"]);
function snapshots(files = new Map()) {
  return functionsFrom(mod("snapshots"), {
    appHome: () => "/test-profile",
    readTextFile: async path => files.get(path) ?? null,
    writeTextFile: async (path, json, expected) => {
      if ((files.get(path) ?? null) !== expected) throw new Error("Conflict");
      files.set(path, json);
    },
  }, ["savePage", "savedPage"]);
}

// Keep the actual panel's conditional rendering and click handlers. GPUI layout
// and the native text controls are the only parts of the view stubbed here.
const input = { new: () => ({
  text: "", value() { return this.text; }, set_value(text) { this.text = text; },
  set_masked(on) { this.masked = on; }, set_auto_grow() {}, on() {}, focus() {}, blur() {}, release() {},
}) };

async function mount(overrides = {}) {
  const { cx, settle } = events();
  let preview;
  const actions = new Map(), labels = [];
  const nowrap = [];
  // An event's Context expires as soon as its callback returns. Only
  // init and spawned tasks receive an AsyncContext that survives await.
  function dispatch(fn, value) {
    const { proxy, revoke } = Proxy.revocable(cx, {});
    try { return fn(value, proxy); }
    finally { revoke(); }
  }
  function element() {
    let id, open;
    const el = new Proxy({
      id(name) { id = name; return el; },
      on_size_change(fn) { actions.set(id + "-size", value => dispatch(fn, value)); return el; },
      on_scroll_wheel(fn) { actions.set(id + "-wheel", value => dispatch(fn, value)); return el; },
      on_mouse_down(button, fn) { actions.set(id + "-down", value => dispatch(fn, value)); return el; },
      on_window_mouse_move(fn) { actions.set(id + "-move", value => dispatch(fn, value)); return el; },
      on_window_mouse_up(button, fn) { actions.set(id + "-up", value => dispatch(fn, value)); return el; },
      whitespace_nowrap() { if (id?.startsWith("patch-")) nowrap.push(id); return el; },
      child(value) { if (typeof value === "string") labels.push(value); return el; },
      open(value) { open = value; return el; },
      on_open_change(fn) { actions.set(id, () => dispatch(fn, !open)); return el; },
      on_click(fn) { actions.set(id, () => dispatch(fn, {})); return el; },
      when(condition, fn) { return condition ? fn(el) : el; },
    }, { get: (obj, name) => obj[name] ?? (() => el) });
    return el;
  }
  const kit = {
    image: path => element().child(path),
    div: element, svg: element, h_flex: element, v_flex: element, settings: () => ({ zoom: overrides.zoom }),
    ...functionsFrom(mod("diff-scroll"), { div: element, h_flex: element }, ["DiffScroll"]),
    TextView: { markdown(id, body) {
      const el = element().id(id).child(body);
      el.raw_html = enabled => { assert.equal(enabled, false); return el; };
      el.on_link_click = fn => { actions.set(id + "-link", href => dispatch(fn, href)); return el; };
      return el;
    } },
  };
  const { ReviewMedia } = functionsFrom(mod("review-media"), {
    ...hosts, appHome: () => "/test-profile", exec: overrides.imageExec ?? assert.fail, globalThis: overrides.mediaHost ?? {},
  }, ["ReviewMedia"]);
  const { Panel } = functionsFrom(mod("ui"), {
    ...kit, ...syntax, highlightDiff, ...functionsFrom(mod("review-markdown"),
      { ...kit, ...syntax, ...hosts, codeRuns, ReviewMedia }, ["reviewBody", "prepareMedia"]),
    ...branches, ...review, ...history, ...hosts, formatTimestamp: ms => String(ms),
    Input: { new: element }, Textarea: { new: element }, Popover: { new: id => element().id(id) },
    Scrollbar: { vertical: element },
    v_virtual_list: (_, count, height, key, render) => {
      assert.equal(render({ start: 0, end: count }).length, count);
      const list = element();
      list.on_item_click = fn => {
        for (let i = 0; i < count; i++) actions.set(key(i), () => dispatch(fn, key(i)));
        return list;
      };
      return list;
    },
    closeOverlay() { preview.close(); preview = null; },
  }, ["Panel"]);
  const topic = { name: "topic/ui", commit: { sha: "a".repeat(40) }, protected: false };
  const pr = { number: 8, state: "open", head: { ref: topic.name, sha: topic.commit.sha },
    base: { ref: "main", sha: "b".repeat(40) } };
  const routes = {
    "GET ": { full_name: "team/repo", default_branch: "main" },
    "GET /pulls": [pr, { ...pr, number: 9 }],
    "GET /pulls/8": pr, "GET /pulls/9": { ...pr, number: 9 },
    "GET /issues/8/timeline": [], "GET /issues/9/timeline": [],
    "GET /issues/8/comments": [], "GET /issues/9/comments": [],
    "GET /pulls/8/comments": [], "GET /pulls/9/comments": [],
    "GET /pulls/8/reviews": [], "GET /pulls/9/reviews": [],
    "GET /pulls/8/files": [{ filename: "src/index.js", patch: "@@ -2 +3 @@\n-before\n+after" }],
    "GET /branches": [topic, { ...topic, name: "main" }],
    "GET /branches/topic%2Fui": topic,
  };
  const writes = [];
  const { client } = functionsFrom(mod("api"), {
    fetch: async (url, { method, headers, body }) => {
      const root = "https://api.gitverse.ru/repos/team/repo";
      assert.ok(url.startsWith(root));
      assert.equal(headers.Authorization, "Bearer fake-token");
      const key = method + " " + url.slice(root.length).split("?")[0];
      overrides.route?.(key, new URL(url).searchParams, routes);
      if (method !== "GET") writes.push([key, body && JSON.parse(body)]);
      assert.ok(Object.hasOwn(routes, key), key);
      const data = routes[key], ok = !(data instanceof Error);
      return { ok, status: ok ? 200 : 403, text: async () => JSON.stringify(ok ? data : { message: data.message }) };
    },
  }, ["client"]);
  const { provider } = functionsFrom(mod("provider"), { ...branches, ...review, client }, ["provider"]);
  const repositories = overrides.repositories ?? (async () => [
    { remote: "origin", scheme: "ssh", host: "gitverse.ru", parts: ["team", "repo"] },
  ]);
  const host = {
    ...branches, ...review, ...hosts, ...snapshots(), provider, Panel, props: () => ({}), theme: () => ({ background: "#18191c" }),
    checking: () => false, reviewContext: overrides.projectContext ?? (() => ({ cwd: "/project", on: null, space: "s" })),
    originSnapshot: async ctx => ({ remotes: await repositories(ctx), updatedAt: Date.now() }),
    canOpenEditor: () => false, remembered() {}, forgetProject() {},
    shared() {}, readAccounts: async () => ({ saved: [] }), credential: async () => "fake-token",
    InputState: input, TextareaState: input, ...overrides,
  };
  const read = host.originSnapshot;
  let snapshot;
  host.originSnapshot = async (...args) => snapshot = await read(...args);
  host.cachedOrigin = () => snapshot;
  Object.assign(host, functionsFrom(mod("workspace"), {
    ...functionsFrom(mod("batch"), {}, ["ReviewBatch"]), ...functionsFrom(mod("published"), {}, ["publishedIndex"]), ...review,
    ...history, ...refreshHost(host), shared: host.shared, setShared() {}, credential: host.credential, provider: host.provider,
    prCommits: overrides.prCommits ?? assert.fail, compareCommits: overrides.compareCommits ?? assert.fail,
    projectContext: host.reviewContext, focused: () => ({ space: host.reviewContext()?.space }),
    openOverlay({ props }) {
      assert.deepEqual(Object.keys(props), ["batchId"]);
      preview = view(mod("main"), { ...host, props: () => ({ ...props, overlay: "batch" }) });
      preview.init({}, cx);
    },
  }, ["pendingReview", "startReview", "reviewById", "refreshAll", "refreshStatus", "reviewProvider", "publishedCount",
    "remember", "restorePicker", "reviewUpdates", "reviewCommits", "comparisonFiles"].filter(name => !(name in overrides))));
  const m = view(mod("main"), host);
  function action(id) {
    actions.clear();
    labels.length = 0;
    nowrap.length = 0;
    (preview ?? m).render(cx);
    return actions.get(id);
  }
  function content() {
    action();
    return labels.join("\n");
  }
  async function click(id) {
    const handler = action(id);
    assert.ok(handler, "Expected enabled control " + id);
    handler();
    await settle();
  }
  m.init({}, cx);
  await settle();
  return { m, routes, writes, action, click, content, settle, cx, nowrap, get preview() { return preview; } };
}

async function connected() {
  const app = await mount();
  const { m } = app;
  assert.equal(m.path.value(), "team/repo");
  assert.equal(m.token.masked, true);
  assert.equal(m.error, null);
  assert.equal(m.token.value(), "");
  assert.equal(m.pr.number, 8);
  return app;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function summary(number) {
  const repo = { full_name: "team/repo" };
  return { number, title: "PR " + number, body: "Description " + number, state: "open", mergeable: true,
    changed_files: 81, head: { ref: "topic", sha: "a".repeat(40), repo },
    base: { ref: "main", sha: "b".repeat(40), repo } };
}

function discussion(text) {
  return { comments: [{ body: text }], page: 1, reviews: { items: [] } };
}

function fastProvider(overrides) {
  const api = { info: async () => ({ full_name: "team/repo" }),
    pulls: async () => ({ items: [summary(8), summary(9)] }),
    pull: assert.fail, thread: async pr => discussion("comment " + pr.number), ...overrides };
  return () => api;
}

const savedAccount = hosts.account({ kind: "gitverse", site: "https://gitverse.ru", slot: "git-test123" });
const savedRepo = { owner: "team", repo: "repo", profile: savedAccount };
const withStorage = files => ({ ...snapshots(files), readAccounts: async () => ({ saved: [savedAccount] }) });

test("A restart restores the selected request and time without any provider call, including a failed refresh", async () => {
  const files = new Map(), storage = withStorage(files);
  const first = await mount({ ...storage, provider: fastProvider() });
  assert.equal(files.size, 1, "save the last successful list even before leaving the dialog");
  await first.click("pr-9");
  first.m.message.set_value("private draft");
  await first.m.close();
  const saved = [...files.values()][0];
  assert.doesNotMatch(saved, /private draft|Description|comment 9|fake-token|permissions|git-test123/);
  const calls = [];
  const provider = () => ({
    async info() { calls.push("info"); throw new Error("Offline"); },
    async pulls() { calls.push("list"); throw new Error("Offline"); },
    async pull() { calls.push("detail"); throw new Error("Offline"); },
    async thread() { calls.push("thread"); throw new Error("Offline"); },
  });
  const next = await mount({ ...withStorage(files), provider });
  assert.deepEqual(calls, []);
  assert.equal(next.m.pr.number, 9);
  assert.equal(next.m.message.value(), "");
  assert.equal(next.m.restored, true);
  assert.equal(next.m.updatedAt, first.m.updatedAt);
  assert.ok(next.action("gv-read-discussion"));
  assert.ok(next.action("gv-files"));
  assert.equal(next.action("gv-approve"), undefined);
  await next.click("gv-refresh");
  assert.match(next.m.error, /Offline/);
  assert.ok(calls.includes("info"));
  assert.equal(next.m.restored, true);
  assert.equal(next.m.updatedAt, first.m.updatedAt);
  assert.equal(next.m.pr.number, 9);
  assert.equal([...files.values()][0], saved);
});

test("Saved revisions can open directly in Changes or Files without loading any details", async () => {
  const files = new Map(), storage = withStorage(files);
  await storage.savePage(savedRepo, { mode: "pulls", info: { full_name: "team/repo" }, updatedAt: 123, page: 1,
    list: { items: [summary(8), summary(9)] }, pr: summary(8), filter: "open" });
  const calls = [];
  const app = await mount({ ...storage, canOpenEditor: () => true,
    provider: () => ({
      async pull() { calls.push("detail"); throw new Error("Offline"); },
      async thread() { calls.push("discussion"); throw new Error("Offline"); },
    }),
    showInChanges: async (_, state, request, full) =>
      calls.push([state.pr.number, state.pr.base.sha, state.pr.head.sha, full]),
  });
  await app.click("gv-files");
  await app.click("pr-9");
  await app.click("gv-start-review");
  app.m.message.set_value("Draft from the saved list");
  await app.click("gv-add-review");
  assert.equal(app.m.batch.items[0].body, "Draft from the saved list");
  await app.click("gv-open-in-files");
  assert.equal(app.m.error, null);
  assert.deepEqual(calls, [8, 9].map(n => [n, summary(n).base.sha, summary(n).head.sha, n === 9]));
});

test("Loading discussion never silently replaces a saved revision with an unreviewed head", async () => {
  const storage = withStorage(new Map());
  await storage.savePage(savedRepo, { mode: "pulls", info: { full_name: "team/repo" }, updatedAt: 123, page: 1,
    list: { items: [summary(8)] }, pr: summary(8), filter: "open" });
  const api = fastProvider({ pull: async n => ({ ...summary(n), head: { ref: "topic", sha: "f".repeat(40) } }) });
  const app = await mount({ ...storage, provider: api });
  await app.click("gv-read-discussion");
  assert.match(app.m.loadError, /changed/);
  assert.equal(app.m.pr.head.sha, summary(8).head.sha);
  assert.equal(app.action("gv-approve"), undefined);
  await app.click("gv-refresh");
  assert.equal(app.m.pr.head.sha, "f".repeat(40));
});

test("A loaded GitLab card supplies the missing list revision across restarts without saving its body", async () => {
  const files = new Map(), storage = withStorage(files);
  const repo = { ...savedRepo, profile: { ...savedAccount, kind: "gitlab", site: "https://gitlab.com" } };
  const pr = summary(8);
  const diff_refs = { base_sha: "c".repeat(40), start_sha: pr.base.sha, head_sha: pr.head.sha };
  const cards = new Map([[8, { ready: true, pr: { ...pr, diff_refs: { ...diff_refs, extra: "private" } } }]]);
  await storage.savePage(repo, { mode: "pulls", info: { full_name: "team/repo" }, updatedAt: 123, page: 1,
    list: { items: [{ number: 8, base: { ref: "main" } }] }, pr, cards, filter: "open" });
  const saved = await storage.savedPage(repo);
  assert.deepEqual(structuredClone(saved.pr.diff_refs), diff_refs);
  assert.equal(saved.pr.base.sha, pr.base.sha);
  assert.equal(saved.pr.head.sha, pr.head.sha);
  assert.doesNotMatch([...files.values()][0], /private|Description/);
});

test("Loading a discussion is explicit on restore and refreshing replaces only a successful page", async () => {
  const files = new Map(), storage = withStorage(files);
  await storage.savePage(savedRepo, { mode: "pulls", info: { full_name: "team/repo" }, updatedAt: 123, page: 1,
    list: { items: [summary(8)] }, pr: summary(8), filter: "open" });
  const calls = [];
  const provider = fastProvider({
    async pull(n) { calls.push("detail"); return summary(n); },
    async thread(pr) { calls.push("thread"); return discussion("new " + pr.number); },
  });
  const app = await mount({ ...storage, provider });
  assert.deepEqual(calls, []);
  await app.click("gv-read-discussion");
  assert.deepEqual(calls, ["detail", "thread"]);
  assert.equal(app.m.discussion.comments[0].body, "new 8");
  assert.equal(app.m.updatedAt, 123);
  await app.click("gv-refresh");
  assert.equal(app.m.restored, false);
  assert.ok(app.m.updatedAt > 123);
  const page = await storage.savedPage(savedRepo);
  assert.equal(page.list.items.length, 2);
  assert.equal(page.updatedAt, app.m.updatedAt);
});

test("A saved empty page is a cache hit, and snapshots cannot move between accounts, hosts or repositories", async () => {
  const files = new Map(), storage = withStorage(files);
  const page = { mode: "pulls", info: { full_name: "team/repo" }, updatedAt: 333, page: 1,
    list: { items: [] }, filter: "open" };
  await storage.savePage(savedRepo, page);
  await storage.savePage(savedRepo, { ...page, updatedAt: 222, list: { items: [summary(9)] } });
  const app = await mount({ ...storage, provider: () => ({ info: assert.fail, pulls: assert.fail }) });
  assert.equal(app.m.error, null);
  assert.equal(app.m.filter, "open");
  assert.equal(app.m.list.items.length, 0);
  assert.equal(app.m.updatedAt, 333);
  for (const profile of [{ ...savedAccount, slot: "git-test456" }, { ...savedAccount, site: "https://other" },
    { ...savedAccount, api: "https://other" }, { ...savedAccount, slot: "../escape" }])
    assert.equal(await storage.savedPage({ ...savedRepo, profile }), null);
  assert.equal(await storage.savedPage({ ...savedRepo, repo: "other" }), null);
  const path = [...files.keys()][0];
  files.set(path, "not JSON");
  assert.equal(await storage.savedPage(savedRepo), null);
  await storage.savePage(savedRepo, page);
  assert.equal((await storage.savedPage(savedRepo)).updatedAt, 333);
});

test("Saved branches reopen at the last selection and a stale tip cannot be used for a new branch", async () => {
  const files = new Map(), storage = withStorage(files);
  const first = await mount(storage);
  await first.click("gv-branches");
  await first.click("branch-1");
  await first.m.close();
  const calls = [];
  const provider = () => ({
    async getBranch(name) { calls.push(name); return { name, commit: { sha: "b".repeat(40) } }; },
    async createBranch() { calls.push("write"); },
  });
  const next = await mount({ ...storage, provider });
  assert.equal(next.m.mode, "branches");
  assert.equal(next.m.branch, next.m.branches.items[1]);
  assert.equal(next.m.branch.name, "main");
  assert.deepEqual(calls, []);
  await next.click("gv-branch-create");
  next.m.name.set_value("feature");
  await next.click("gv-submit-branch");
  assert.deepEqual(calls, ["main"]);
  assert.match(next.m.error, /branch changed/);
});

test("GitVerse loads the list alongside repository info and selects a full row without requesting details", async () => {
  const info = deferred(), list = deferred(), calls = [];
  const provider = fastProvider({
    info() { calls.push("info"); return info.promise; },
    pulls() { calls.push("list"); return list.promise; },
    async pull(n) { calls.push("pull " + n); return summary(n); },
    async thread(pr) { calls.push("thread " + pr.number); return discussion("first"); },
  });
  const opening = mount({ provider });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["info", "list"]);
  info.resolve({ full_name: "team/repo" });
  list.resolve({ items: [summary(8), summary(9)] });
  const app = await opening;
  assert.equal(app.m.pr.title, "PR 8");
  await app.click("pr-8");
  await app.click("gv-open");
  await app.click("gv-pulls");
  await app.click("pr-9");
  await app.click("pr-8");
  assert.deepEqual(calls, ["info", "list", "thread 8", "thread 9"]);
});

test("Open and Closed switch synchronously after one read each, with their own selections, discussions and drafts", async () => {
  const calls = [], files = new Map(), storage = withStorage(files);
  let cached;
  const options = { ...storage, remember: (_, state) => { cached = state; }, remembered: () => cached,
    provider: fastProvider({
      async pulls(filter, page) {
        calls.push([filter, page]);
        return { items: (filter === "open" ? [8, 9] : [2, 3]).map(number => ({ ...summary(number), state: filter })) };
      },
      async thread(pr) { calls.push(pr.number); return discussion("Thread " + pr.number); },
    }) };
  const app = await mount(options);
  const { m, action } = app;
  const firstTime = m.updatedAt;
  await app.click("pr-9");
  m.message.set_value("draft nine");
  await app.click("gv-closed");
  await app.click("pr-3");
  m.message.set_value("draft three");
  for (let i = 0; i < 3; i++) {
    action("gv-open")();
    assert.equal(m.pr.number, 9);
    assert.equal(m.message.value(), "draft nine");
    assert.equal(m.discussion.comments[0].body, "Thread 9");
    assert.equal(m.updatedAt, firstTime);
    action("gv-closed")();
    assert.equal(m.pr.number, 3);
    assert.equal(m.message.value(), "draft three");
    assert.equal(m.discussion.comments[0].body, "Thread 3");
  }
  await app.click("gv-open");
  await m.close();
  const saved = await storage.savedPage(savedRepo);
  assert.equal(saved.filter, "open");
  assert.equal(saved.updatedAt, firstTime);
  assert.equal(saved.pr.number, 9);
  assert.doesNotMatch([...files.values()].join(""), /draft three|Thread 9|pullPages/);
  const reopened = await mount(options);
  await reopened.click("gv-closed");
  assert.equal(reopened.m.pr.number, 3);
  assert.equal(reopened.m.message.value(), "draft three");
  await reopened.m.close();
  const backFromClosed = await mount(options);
  assert.equal(backFromClosed.m.filter, "open");
  assert.equal(backFromClosed.m.pr.number, 9);
  assert.equal(backFromClosed.m.message.value(), "draft nine");
  assert.deepEqual(calls, [["open", 1], 8, 9, ["closed", 1], 3]);
});

test("Cold filter reads coalesce, never block navigation and cannot hijack a later click or another connection", async () => {
  for (const disconnect of [false, true]) {
    const slow = deferred(), calls = [];
    const app = await mount({ provider: fastProvider({ async pulls(filter) {
      calls.push(filter);
      return filter === "open" ? { items: [summary(8)] } : slow.promise;
    } }) });
    app.action("gv-closed")();
    app.action("gv-closed")();
    assert.match(app.content(), /Loading closed/);
    assert.ok(!app.m.busy);
    app.action(disconnect ? "gv-switch" : "gv-open")();
    slow.resolve({ items: [summary(2)] });
    await app.settle();
    assert.doesNotMatch(app.content(), /Loading closed/);
    if (disconnect) {
      assert.equal(app.m.pullPages.size, 0);
      assert.equal(app.m.request, null);
    } else {
      assert.equal(app.m.pr.number, 8);
      await app.click("gv-closed");
      assert.equal(app.m.pr, undefined);
      assert.equal(app.m.list.items[0].number, 2);
    }
    assert.deepEqual(calls, ["open", "closed"]);
  }
});

test("GitVerse reads Closed only on a click and retries a failed explicit read", async () => {
  const calls = [];
  let fail = true;
  const provider = fastProvider({ async pulls(filter) {
    calls.push(filter);
    if (filter === "closed" && fail) throw new Error("Offline");
    return { items: [summary(filter === "closed" ? 3 : 8)] };
  } });
  const storage = withStorage(new Map());
  const app = await mount({ ...storage, provider });
  assert.ok(!app.m.error);
  assert.deepEqual(calls, ["open"]);
  await app.click("gv-closed");
  assert.match(app.m.error, /Offline/);
  fail = false;
  await app.click("gv-closed");
  assert.equal(app.m.pr, undefined);
  await app.click("pr-3");
  assert.equal(app.m.pr.number, 3);
  await app.click("gv-open");
  await app.m.close();
  const restored = await mount({ ...storage, provider });
  assert.equal(restored.m.filter, "open");
  assert.deepEqual(calls, ["open", "closed", "closed"]);
});

test("Refresh from Closed makes the new Open pages and discussions immediately available", async () => {
  let generation = 0;
  const calls = [];
  const app = await mount({ provider: fastProvider({
    async pulls(filter, page) {
      calls.push([filter, page]);
      if (filter === "closed") return { items: [{ ...summary(2), state: "closed" }] };
      return { items: page === 1 ? [summary(8), summary(9)] : [summary(10)], hasMore: page === 1 };
    },
    async refreshPull(n, pr) { return { pr, discussion: discussion("refresh " + generation + " for #" + n) }; },
  }) });
  await app.click("pr-9");
  await app.click("gv-closed");
  await app.click("pr-2");
  generation++;
  await app.click("gv-refresh");
  assert.equal(app.m.pr.number, 2);
  app.action("gv-open")();
  assert.equal(app.m.pr.number, 9);
  assert.equal(app.m.discussion.comments[0].body, "refresh 1 for #9");
  await app.click("gv-prs-next");
  assert.equal(app.m.discussion.comments[0].body, "refresh 1 for #10");
  await app.click("gv-closed");
  assert.equal(app.m.pr.number, 2);
  assert.deepEqual(calls, [["open", 1], ["closed", 1], ["open", 1], ["open", 2]]);
});

test("A linked archived PR waits for both a Closed click and a row selection", async () => {
  for (const changed of [false, true]) {
    const linked = { ...summary(11), state: "closed" };
    const row = changed ? { ...linked, head: { ...linked.head, sha: "c".repeat(40) } } : linked;
    const reads = [];
    const app = await mount({
      ...withStorage(new Map()),
      savedRepositories: async () => [{ repo: savedRepo, state: { pr: linked } }],
      provider: fastProvider({
        async pulls(filter) { return { items: [filter === "open" ? summary(8) : row] }; },
        async refreshPull(number, listed) { reads.push(number); return { pr: listed, discussion: discussion("open") }; },
        async thread(pr) { reads.push(pr.number); return discussion("requested"); },
      }),
    });
    await app.click("gv-refresh");
    await app.click("gv-closed");
    assert.deepEqual(reads, [8, 8]);
    assert.equal(app.m.pr, undefined);
    await app.click("pr-11");
    assert.deepEqual(reads, [8, 8, 11]);
    assert.equal(app.m.discussion.comments[0].body, "requested");
  }
});

test("A Closed click during Refresh makes one list request and keeps the latest Open result in either completion order", async () => {
  for (const first of ["open", "closed"]) {
    const open = deferred(), closed = deferred(), calls = [];
    let refreshing = false;
    const app = await mount({ provider: fastProvider({
      async pulls(filter) {
        calls.push(filter);
        if (refreshing) return filter === "open" ? open.promise : closed.promise;
        if (filter === "closed") throw new Error("Not available on first open");
        return { items: [summary(8)] };
      },
      async refreshPull(n, pr) { return { pr, discussion: discussion("updated") }; },
    }) });
    refreshing = true;
    app.action("gv-refresh")();
    await new Promise(resolve => setImmediate(resolve));
    const openReady = () => open.resolve({ items: [{ ...summary(8), title: "Latest" }] });
    const closedReady = () => closed.resolve({ items: [{ ...summary(2), state: "closed" }] });
    if (first === "closed") closedReady();
    await new Promise(resolve => setImmediate(resolve));
    app.action("gv-closed")();
    await new Promise(resolve => setImmediate(resolve));
    openReady();
    await new Promise(resolve => setImmediate(resolve));
    closedReady();
    await app.settle();
    assert.equal(app.m.pr, undefined);
    assert.equal(app.m.list.items[0].number, 2);
    assert.equal(app.m.error, null);
    app.action("gv-open")();
    assert.equal(app.m.pr.title, "Latest");
    assert.equal(app.m.discussion.comments[0].body, "updated");
    assert.equal(calls.filter(kind => kind === "closed").length, 1);
    assert.equal(calls.filter(kind => kind === "open").length, 2);
  }
});

test("A slow discussion never blocks switching, duplicates reads or replaces another request's thread or draft", async () => {
  const other = deferred(), reads = [];
  const provider = fastProvider({ async thread(pr) {
    reads.push(pr.number);
    return pr.number === 8 ? discussion("first") : other.promise;
  } });
  let cached;
  const options = { provider, remember: (_, state) => { cached = state; }, remembered: () => cached };
  const { action, m, settle } = await mount(options);
  m.message.set_value("draft A");
  action("pr-9")();
  assert.equal(m.pr.title, "PR 9");
  assert.equal(m.busy, null);
  assert.ok(action("gv-files"));
  assert.equal(m.discussion, undefined);
  m.message.set_value("draft B");
  action("pr-8")();
  action("pr-9")();
  assert.equal(m.message.value(), "draft B");
  action("pr-8")();
  other.resolve(discussion("second"));
  await settle();
  assert.deepEqual(reads, [8, 9]);
  assert.equal(m.discussion.comments[0].body, "first");
  assert.equal(m.message.value(), "draft A");
  m.close();
  const again = await mount(options);
  await again.click("pr-9");
  assert.equal(again.m.discussion.comments[0].body, "second");
  assert.equal(again.m.message.value(), "draft B");
  assert.deepEqual(reads, [8, 9]);
});

test("Opening known commits never waits for slow details and a late response cannot retarget the diff", async () => {
  const detail = deferred(), opened = [];
  const row = { ...summary(9), changed_files: undefined };
  const provider = fastProvider({
    pulls: async () => ({ items: [summary(8), row] }),
    pull: async () => detail.promise,
  });
  const { action, settle, m } = await mount({ provider, canOpenEditor: () => true,
    showInChanges: async (_, state) => opened.push(state.pr.head.sha) });
  action("pr-9")();
  assert.equal(m.reading, true);
  assert.equal(action("gv-merge"), undefined);
  action("gv-files")();
  assert.deepEqual(opened, [row.head.sha]);
  detail.resolve({ ...row, head: { ...row.head, sha: "c".repeat(40) } });
  await settle();
  assert.equal(m.pr.head.sha, row.head.sha);
  assert.match(m.loadError, /changed/);
});

test("Incomplete provider rows show immediately, load details and discussion concurrently and gate actions", async () => {
  const detail = deferred(), comments = deferred(), calls = [];
  const provider = fastProvider({
    pulls: async () => ({ items: [summary(8), { number: 9, title: "Pending" }] }),
    async pull() { calls.push("detail"); return detail.promise; },
    async thread(pr) {
      if (pr.number === 8) return discussion("first");
      calls.push("thread"); return comments.promise;
    },
  });
  const { action, settle, m } = await mount({ provider });
  action("pr-9")();
  assert.equal(m.pr.title, "Pending");
  assert.deepEqual(calls, ["detail", "thread"]);
  assert.ok(action("pr-8"));
  assert.equal(action("gv-files"), undefined);
  assert.equal(action("gv-approve"), undefined);
  detail.resolve(summary(9));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(m.pr.title, "PR 9");
  assert.ok(action("gv-files"));
  comments.reject(new Error("Offline"));
  await settle();
  assert.match(m.loadError, /Offline/);
  provider().thread = async () => discussion("retried");
  await action("gv-retry")();
  await settle();
  assert.equal(m.discussion.comments[0].body, "retried");
  assert.deepEqual(calls, ["detail", "thread"]);
});

test("A successful post retires a pending discussion read and invalidates stale comments", async () => {
  const slow = deferred();
  let sent = false;
  const provider = fastProvider({
    async thread(pr) {
      if (pr.number === 8) return discussion("first");
      return sent ? discussion("posted") : slow.promise;
    },
    async comment(pr, text) {
      assert.equal(pr.number, 9);
      assert.equal(text, "posted");
      sent = true;
    },
  });
  const { action, settle, m } = await mount({ provider });
  action("pr-9")();
  m.message.set_value("posted");
  action("gv-comment")();
  await new Promise(resolve => setImmediate(resolve));
  slow.resolve(discussion("stale"));
  await settle();
  action("pr-8")();
  action("pr-9")();
  assert.equal(m.discussion.comments[0].body, "posted");
  assert.equal(m.message.value(), "");
});

test("Refresh replaces the page cache and a late response cannot modify a new revision", async () => {
  const slow = deferred();
  let page = 0;
  const latest = { ...summary(9), head: { ...summary(9).head, sha: "c".repeat(40) } };
  const provider = fastProvider({
    async pulls() { return { items: [summary(8), ++page === 1 ? summary(9) : latest] }; },
    async pull(n) { return n === 9 ? latest : summary(n); },
    async thread(pr) {
      if (pr.number === 8) return discussion("first");
      return page === 1 ? slow.promise : discussion("fresh");
    },
  });
  const { action, settle, m } = await mount({ provider });
  action("pr-9")();
  m.message.set_value("old revision");
  action("gv-refresh")();
  await new Promise(resolve => setImmediate(resolve));
  slow.resolve(discussion("stale"));
  await settle();
  assert.equal(m.pr.head.sha, latest.head.sha);
  assert.equal(m.discussion.comments[0].body, "fresh");
  assert.equal(m.message.value(), "");
  assert.equal(m.cards.size, 2);
});

test("GitVerse keeps inline drafts with the selected PR and revision through navigation", async () => {
  const { m, routes, writes, click, action } = await connected();
  assert.equal(action("gv-open-in-files"), undefined, "Standalone mode keeps the in-dialog diff");
  await click("gv-files");
  await click("patch-8-1-0-0-2");
  m.message.set_value("Check this line");
  assert.equal(action("gv-approve"), undefined);
  await click("gv-back");
  await click("pr-9");
  assert.equal(m.message.value(), "");
  assert.equal(m.target, null);
  m.message.set_value("Separate note");
  await click("gv-branches");
  await click("gv-pulls");
  assert.equal(m.message.value(), "Check this line");
  assert.deepEqual({ ...m.target }, { path: "src/index.js", side: "RIGHT", line: 3, old: null, next: 3, previousPath: undefined });
  const pr = routes["GET /pulls/8"];
  routes["GET /pulls/8"] = { ...pr, head: { ...pr.head, sha: "c".repeat(40) } };
  await click("gv-refresh");
  assert.equal(m.message.value(), "");
  assert.equal(m.target, null);
  await click("pr-9");
  assert.equal(m.message.value(), "Separate note");
  await click("gv-switch");
  assert.equal(m.drafts.size, 0);
  assert.equal(m.request, null);
  assert.equal(m.message.value(), "");
  assert.deepEqual(writes, []);
});

test("View diff compares the two update tips, including a squash with no file changes", async () => {
  const from = "d".repeat(40), to = "e".repeat(40), at = "2026-12-28T10:34:00Z";
  const update = { from, to, at, author: "Iris", added: 1, removed: 2 };
  const calls = [];
  const { click, m, action, content } = await mount({
    canOpenEditor: () => true,
    provider: fastProvider({
      thread: async () => ({ ...discussion("Comment"), updates: [update] }),
      files: assert.fail,
    }),
    compareCommits: async (ctx, old, next) => { calls.push([ctx.cwd, old, next]); return []; },
  });
  const overview = content();
  for (const label of ["Iris", "UPDATED", "1 commit added", "2 commits removed", String(Date.parse(at)),
    "dddddddd → eeeeeeee", "View changes", "Comment"]) assert.ok(overview.includes(label), label);
  await click("gv-update-0");
  assert.deepEqual(calls, [["/project", from, to]]);
  assert.equal(m.historical, true);
  assert.match(content(), /No changes to display/);
  assert.equal(action("gv-open-in-files"), undefined);
  assert.equal(action("gv-files"), undefined);
  await click("gv-conversation");
  assert.ok(action("gv-open-in-files"));
});

test("A refresh adds the observed update to Discussion and a later push resets the selected diff", async () => {
  let head = summary(8).head.sha;
  const calls = [];
  const { m, click, action, content } = await mount({
    provider: fastProvider({
      pull: async n => n === 8 ? { ...summary(n), head: { ref: "topic", sha: head } } : summary(n),
      files: async pr => { calls.push(pr.head.sha); return { items: [{ filename: "latest" }] }; },
    }),
    compareCommits: async (ctx, from, to) => { calls.push([from, to]); return [{ filename: "earlier" }]; },
  });
  assert.equal(action("gv-update-0"), undefined);
  head = "e".repeat(40);
  await click("gv-refresh");
  assert.match(content(), /aaaaaaaa → eeeeeeee/);
  await click("gv-update-0");
  assert.equal(m.historical, true);
  assert.match(content(), /earlier/);
  assert.deepEqual(calls, [[summary(8).head.sha, head]]);
  await click("gv-refresh");
  assert.equal(m.historical, true);
  assert.equal(calls.length, 1, "unchanged historical pairs are reused");
  head = "f".repeat(40);
  await click("gv-refresh");
  assert.equal(m.historical, false);
  assert.match(content(), /latest/);
  assert.equal(calls[1], head);
});

test("PR Markdown keeps lists and tables intact and highlights code across blank lines and longer fences", () => {
  const prose = "## Что сделано\n\n- [x] **Готово**\n\n|id|name|\n|---|---|\n|1|`A`|";
  const body = [prose, "````python extra", 's = """one', "```", "", 'two"""', "\treturn 42",
    "`````", "> note", "  ~~~typescript", "  const msg = 'ok';"].join("\r\n");
  const [intro, python, quote, js] = markdownBlocks(body);
  assert.equal(intro.text, prose);
  assert.equal(python.source, 's = """one\n```\n\ntwo"""\n\treturn 42');
  assert.equal(python.rows[1].runs[0][1], "string");
  assert.equal(python.rows[4].runs[0][1], "control");
  assert.equal(python.rows[4].runs.at(-1)[1], "number");
  assert.equal(quote.text, "> note");
  assert.equal(js.source, "const msg = 'ok';");
  assert.equal(js.rows[0].runs[0][1], "keyword");
  const [indented, tail] = markdownBlocks("    return 42\n\n    print('ok')\n\nDone");
  assert.equal(indented.source, "return 42\n\nprint('ok')");
  assert.equal(indented.rows[0].runs.at(-1)[1], "number");
  assert.equal(tail.text, "Done");
  const long = "a();".repeat(2000);
  const [plain] = markdownBlocks("```js\n" + long + "\n```");
  assert.equal(plain.rows[0].text, long);
  assert.equal(plain.rows[0].runs, null);
});

test("Discussion renders Markdown in separate description, review and comment bodies without fetching media", async () => {
  const description = "## Overview\n![plot](https://example.org/p.png)\n```py\nprint(1)\n```";
  const comment = "[read](https://example.org)\n~~~js\n\tlet count = 1;\n~~~";
  const app = await mount({ provider: fastProvider({
    pulls: async () => ({ items: [{ ...summary(8), body: description }] }),
    thread: async () => ({ page: 1, reviews: { items: [{ state: "APPROVED", submitted_at: "2025-12-31", body: "Good **work**" }] },
      comments: [{ id: 12, body: comment, user: { login: "sam" }, created_at: "2026-01-01" }] }),
  }) });
  const { m, cx, action, click } = app;
  const copies = [], opened = [];
  cx.write_to_clipboard = s => copies.push(s);
  cx.open_url = href => opened.push(href);
  const output = app.content();
  assert.match(output, /Description[\s\S]*Overview[\s\S]*Comments and reviews[\s\S]*Good \*\*work\*\*/);
  assert.match(output, /plot\nLoad image · example.org/);
  assert.doesNotMatch(output, /!\[plot\]|```|~~~/);
  assert.ok(action("discussion-8-entry-0-0-link"));
  const link = action("discussion-8-entry-1-0-link");
  for (const href of ["file:///tmp/file", "javascript:void(0)", "https://example.org\nx", "https://example.org"]) link(href);
  assert.deepEqual(opened, ["https://example.org"]);
  await click("discussion-8-description-2-copy");
  await click("discussion-8-entry-1-1-copy");
  assert.deepEqual(copies, ["print(1)", "\tlet count = 1;"]);
  assert.equal(m.pr.body, description);
  assert.equal(m.discussion.comments[0].body, comment);
  await click("gv-reply-1");
  assert.equal(m.target.reply, 12);
  assert.deepEqual(app.writes, []);
});

test("PR image syntax recognizes linked, reference and HTML pictures outside code", () => {
  const body = [
    '[![Check](<build status.svg> "CI")](https://example.org/project)',
    '![Flow][diagram]', '[diagram]: ./doc/a(1).png "Flow"',
    '<IMG alt="X" src="/uploads/a.png?v=3&amp;k=1" width="20">', '<img alt="missing.png">',
    "`![literal](ignore.png)`", "```txt", "![literal](ignore.png)", "```", "~~~MMD", "graph LR", "~~~",
  ].join("\n");
  const blocks = markdownBlocks(body);
  const images = Array.from(blocks.filter(b => b.image));
  assert.deepEqual(images.map(b => b.url), ["build status.svg", "./doc/a(1).png", "/uploads/a.png?v=3&k=1", ""]);
  assert.equal(images[0].href, "https://example.org/project");
  assert.equal(images[3].alt, "missing.png");
  assert.equal(blocks.at(-1).diagram.text, "graph LR");
  assert.equal(blocks.at(-2).source, "![literal](ignore.png)");
  assert.doesNotMatch(mediaPreview(body), /doc\/a|uploads|graph LR/);
  assert.equal(mediaPreview("```html\n<img src='x'>\n```"), null);
  assert.equal(mediaPreview("`![foo](ignore.png)`"), null);
  assert.equal(markdownBlocks("![i](data:image/png;base64," + "A".repeat(60000) + ")")[0].alt, "i");
});

test("Image addresses stay inside Git, or require an explicit web request", () => {
  for (const value of ["./../x", "a/%2e%2e/file", "a/%2Ffile", "a%5cb", "data:text/html,x", "file:///tmp/file",
    "javascript:x", "http://user@example.org/img", "C:/image", "%GG", "x%00png", "data:image/png;base64," + "A".repeat(64000)])
    assert.ok(!imageTarget(value, savedRepo), value.slice(0, 40));
  assert.equal(imageTarget("./doc/a%20b.svg?raw=1", savedRepo).path, "doc/a b.svg");
  assert.equal(imageTarget("//host.test/img", savedRepo).url, "https://host.test/img");
  assert.equal(imageTarget("/files/i.png", savedRepo).url, "https://gitverse.ru/files/i.png");
  assert.equal(imageTarget("/uploads/i.png", { ...savedRepo, profile: { kind: "gitlab", site: "https://git.example/lab" } }).url,
    "https://git.example/lab/team/repo/uploads/i.png");
});

function previewTools(respond) {
  const calls = [];
  const imageExec = async (program, parameters) => {
    const [flags, helper, ...args] = parameters;
    calls.push([program, flags, helper, ...args]);
    const data = args[0] === "--open-review" ? "review-1234abcd" : args[0] === "--close-review" ? null :
      await respond?.(...args.slice(2));
    return { code: 0, stdout: JSON.stringify(data ?? null) };
  };
  return { calls, imageExec };
}

test("Discussion stages Git and embedded pictures once, loads web images on demand and cleans up", async () => {
  const body = '![Git](./a.png)\n![Git again](./a.png)\n![B](folder/b.svg)\n<img alt="no src">\n![Remote](https://example.org/a)';
  const data = "data:image/jpg;base64,YWJj";
  const picture = { width: 1200, height: 600, path: "cache/markdown-editor/review-1234abcd/file.png" };
  const { calls, imageExec } = previewTools(kind => kind === "--web" ? [null] : [picture, picture]);
  const app = await mount({ imageExec, provider: fastProvider({
    pulls: async () => ({ items: [{ ...summary(8), body }] }),
    thread: async () => discussion("![Data](" + data + ")"),
  }) });
  const prefix = "discussion-8-description-";
  assert.match(app.content(), /No image address provided/);
  await app.settle();
  assert.match(app.content(), /file.png/);
  assert.ok(app.action(prefix + "0-size"));
  assert.deepEqual(calls.map(row => row.slice(3)), [
    ["--open-review"],
    ["--review", "review-1234abcd", "--git", "/project", "", "a".repeat(40), "a.png", "folder/b.svg"],
    ["--review", "review-1234abcd", "--data", data],
  ]);
  await app.click(prefix + "4-load");
  assert.deepEqual(calls.at(-1).slice(5), ["--web", "", "", "https://example.org/a"]);
  assert.ok(calls.every(row => row[0] === "python3" && row[2].endsWith("/markdown-editor/media.py") && !row.includes("fake-token")));
  assert.match(app.content(), /Image unavailable\nRetry/);
  const opened = [];
  app.cx.open_url = url => opened.push(url);
  await app.click(prefix + "4-pr");
  assert.deepEqual(opened, ["https://gitverse.ru/team/repo/pulls/8"]);
  await app.m.close();
  assert.deepEqual(calls.at(-1).slice(3), ["--close-review", "review-1234abcd"]);
});

test("Closing a discussion during a load ignores stale pictures and avoids retrying unavailable paths", async () => {
  const { calls, imageExec } = previewTools();
  const app = await mount({ imageExec, provider: fastProvider({ thread: async () => discussion("![Local](doc/img.png)") }) });
  app.m.repo = { ...app.m.repo, remote: null };
  assert.match(app.content(), /No matching checkout/);
  assert.equal(app.action("discussion-8-entry-0-0-load"), undefined);
  assert.equal(calls.length, 0);
  const waiting = deferred();
  const tools = previewTools(() => waiting.promise);
  const second = await mount({ imageExec: tools.imageExec, provider: fastProvider({ thread: async () => discussion("![Img](a.png)") }) });
  second.content();
  await new Promise(resolve => setImmediate(resolve));
  const media = second.m.media;
  await second.m.close();
  waiting.resolve([{ path: "x", width: 10, height: 10 }]);
  await second.settle();
  assert.equal(media.images.size, 0);
  assert.equal(tools.calls.at(-1)[3], "--close-review");
});

test("A long discussion bounds automatic previews and lets the reader load the next one", async () => {
  const { imageExec, calls } = previewTools(() => []);
  const diagrams = [];
  const mediaHost = {
    [Symbol.for("herdr.files-code.markdown")]: { reviewDiagrams: () => ({
      items: new Map(), update(blocks) { diagrams.push(blocks.length); },
    }) },
    [Symbol.for("herdr.files-code.reviews")]: { renderMermaid: assert.fail },
  };
  const body = Array.from({ length: 9 }, (_, i) =>
    "![Git](" + i + ".png)\n~~~mermaid\nflowchart LR\n A --> B" + i + "\n~~~").join("\n");
  const app = await mount({ mediaHost, imageExec, provider: fastProvider({ thread: async () => discussion(body) }) });
  app.content();
  await app.settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].at(-1), "7.png");
  assert.deepEqual(diagrams, [8]);
  await app.click("discussion-8-entry-0-16-load");
  assert.equal(calls[2].at(-1), "8.png");
  await app.click("discussion-8-entry-0-17-render");
  assert.deepEqual(diagrams, [8, 9]);
});

test("Mermaid in a discussion and a draft renders offline, toggles source and falls back on errors", async () => {
  const { Diagrams } = functionsFrom(new URL("../packages/editor/mods/markdown-editor/diagrams.js", import.meta.url),
    { createHash }, ["Diagrams"]);
  const renders = [], mediaHost = {
    [Symbol.for("herdr.files-code.markdown")]: { reviewDiagrams: fn => new Diagrams(fn, null, true) },
    [Symbol.for("herdr.files-code.reviews")]: { renderMermaid: async payload => {
      renders.push(payload);
      return payload.sources.map(source => source === "bad" ? { error: "Invalid diagram" } :
        { path: "cache/markdown-editor/" + payload.review + "/diagram.svg", width: 100, height: 80 });
    } },
  };
  const { imageExec } = previewTools();
  const source = "flowchart LR\n A --> B";
  const body = "```mermaid\n" + source + "\n```";
  const app = await mount({ mediaHost, imageExec, provider: fastProvider({
    thread: async () => discussion(body + "\n~~~mmd\nbad\n~~~"),
  }) });
  assert.match(app.content(), /Rendering/);
  await app.settle();
  assert.equal(renders[0].review, "review-1234abcd");
  assert.deepEqual([...renders[0].sources], [source, "bad"]);
  assert.match(app.content(), /diagram.svg[\s\S]*Invalid diagram/);
  await app.click("discussion-8-entry-0-0-source");
  const copied = [];
  app.cx.write_to_clipboard = text => copied.push(text);
  await app.click("discussion-8-entry-0-0-code-copy");
  assert.deepEqual(copied, [source]);
  assert.equal(renders.length, 1);
  app.m.message.set_value(body);
  await app.click("gv-start-review");
  await app.click("gv-finish-review");
  app.content();
  await app.settle();
  assert.match(app.content(), /diagram.svg/);
  assert.equal(renders.length, 2);
  assert.deepEqual(app.writes, []);
});

test("The review preview renders Markdown but editing preserves the original draft and invalidates old snippets", async () => {
  const app = await connected();
  const body = "**Note**\n```python\nreturn 4\n```";
  app.m.message.set_value(body);
  await app.click("gv-start-review");
  await app.click("gv-finish-review");
  assert.ok(app.action("draft-1-1-copy"));
  await app.click("gv-edit-1");
  assert.equal(app.preview.message.value(), body);
  app.preview.message.set_value("### Revised");
  await app.click("gv-save-edit");
  assert.equal(app.action("draft-1-1-copy"), undefined);
  assert.match(app.content(), /### Revised/);
  assert.deepEqual(app.writes, []);
});

test("Diff uses the language on each side of a rename without changing code or comment anchors", () => {
  const patch = '@@ -7,2 +8,2 @@\n-# old name\n+\tconst name = "Привет 👋"; // new name\n 42';
  const rows = review.diffRows(patch);
  const original = JSON.stringify(rows);
  highlightDiff({ previous_filename: "old.py", filename: "new.ts" }, rows);
  assert.equal(rows[0].runs, undefined);
  assert.equal(rows[1].runs[0][1], "comment");
  assert.equal(rows[2].runs[0][1], "keyword");
  assert.ok(rows[2].runs.some(([s, role]) => role === "string" && s.includes("Привет 👋")));
  assert.equal(rows[2].runs.at(-1)[1], "comment");
  assert.equal(rows[3].runs[0][1], "number");
  for (const row of rows.slice(1)) {
    assert.equal(row.runs.map(([s]) => s).join(""), row.text.slice(1).replaceAll("\t", "    "));
  }
  assert.equal(JSON.stringify(rows.map(({ runs, ...r }) => r)), original);
});

test("Paged syntax separates multiline comments by side and resets at hunk boundaries", async () => {
  const patch = ["@@ -1,150 +1,150 @@", ...Array(147).fill(" const n = 1;"), "-/* old", "+const next = 3;",
    "-still old", "+const current = 4;", " const context = 5;", "@@ -200 +200 @@", "-const oldEnd = 5;", "+const last = 6;"].join("\n");
  const app = await mount({ provider: fastProvider({ files: async () => ({ items: [{ filename: "a.js", patch }] }) }) });
  await app.click("gv-files");
  app.content();
  const first = app.m.rows;
  assert.equal(first[148].runs[0][1], "comment");
  assert.equal(first[149].runs[0][1], "keyword");
  app.content();
  assert.equal(app.m.rows, first);
  for (let i = 0; i < 2; i++) {
    await app.click("gv-lines-next");
    app.content();
    const [old, added, context, header, after] = app.m.rows;
    assert.equal(old.runs[0][1], "comment");
    assert.equal(added.runs[0][1], "keyword");
    assert.equal(context.runs[0][1], "keyword");
    assert.equal(header.runs, undefined);
    assert.equal(after.runs[0][1], "keyword");
    await app.click("gv-lines-back");
  }
});

test("Vertical diff swipes and their inertial tails pass through without any sideways movement", () => {
  const pan = new DiffScroll();
  pan.width = 400;
  pan.content = 1000;
  pan.offset = 150;
  const cx = { notify: assert.fail, stop_propagation: assert.fail };
  for (const sign of [-1, 1]) {
    let now = 100;
    for (const [x, y] of [[-2, 0], [-2, 9], [-8, 22], [4, 16], [2, 2], [-7, 0], [1, 0]]) {
      pan.wheel({ delta: { x, y: sign * y }, touch_phase: "moved", modifiers: {} }, cx, 1, now += 16);
    }
    pan.wheel({ delta: { x: 0, y: 0 }, touch_phase: "ended" }, cx, 1, now);
    assert.equal(pan.offset, 150);
  }
});

test("Diff swipes recognize deliberate horizontal motion and unlock on a pause, new gesture or clear vertical turn", () => {
  const pan = new DiffScroll();
  pan.width = 400;
  pan.content = 1000;
  let consumed = 0;
  const cx = { notify() {}, stop_propagation() { consumed++; } };
  const swipe = (x, y, now, touch_phase = "moved") =>
    pan.wheel({ delta: { x, y }, touch_phase, modifiers: {} }, cx, 1, now);
  swipe(-9, 8, 0);
  swipe(-10, 0, 20);
  assert.equal(pan.offset, 0);
  swipe(-3, 1, 300);
  swipe(-4, 1, 320);
  assert.equal(pan.offset, 7);
  swipe(-10, 1, 340);
  swipe(-2, 25, 350);
  swipe(-8, 0, 360);
  assert.equal(pan.offset, 17);
  swipe(9, 0, 380, "started");
  assert.equal(pan.offset, 8);
  assert.equal(consumed, 3);
});

test("A diff page scrolls all code sideways together and keeps gutter clicks on the correct line", async () => {
  const items = ["first.py", "second.py"].map(filename => ({
    filename, patch: "@@ -12,2 +23,2 @@\n-old()\n+return fn(" + "arg, ".repeat(32) + "last)\n " + "x".repeat(5000),
  }));
  const app = await mount({ zoom: 2, provider: fastProvider({ files: async () => ({ items }) }) });
  await app.click("gv-files");
  const id = "patch-8-1-0-0";
  assert.match(app.content(), /last/);
  app.cx.stop_propagation = () => {};
  app.action(id + "-x-size")({ width: 800 });
  app.action(id + "-x-content-size")({ width: 1600 });
  const pan = app.m.diffScroll;
  app.action(id + "-x-wheel")({ delta: { x: 0, y: -80 }, delta_lines: { x: 0, y: -2 }, modifiers: { shift: true } });
  assert.equal(pan.offset, 40);
  app.action(id + "-x-bar-down")({ local_position: { x: 100 }, position: { x: 500 } });
  app.action(id + "-x-bar-move")({ pressed_button: "left", position: { x: 700 } });
  assert.equal(pan.offset, 240);
  app.action(id + "-x-bar-up")();
  app.action(id + "-x-bar-move")({ pressed_button: "left", position: { x: 900 } });
  assert.equal(pan.offset, 240);
  app.action(id + "-x-size")({ width: 1400 });
  assert.equal(pan.offset, 100);
  assert.deepEqual(app.nowrap, [0, 1, 2, 3].map(i => id + "-" + i));
  assert.equal(app.action(id + "-0-gutter"), undefined);
  await app.click(id + "-1-gutter");
  assert.equal(app.m.target.side, "LEFT");
  assert.equal(app.m.target.line, 12);
  await app.click(id + "-2");
  assert.equal(app.m.target.side, "RIGHT");
  assert.equal(app.m.target.line, 23);
  await app.click("file-1");
  assert.ok(app.action("patch-8-1-1-0-x-wheel"));
  assert.equal(app.m.diffScroll.offset, 0);
  assert.equal(app.action("patch-8-1-1-0-x-bar-down"), undefined);
});

test("Minified and binary patches stay readable without generating thousands of highlighted elements", () => {
  const patch = "@@ -1 +1 @@\n-" + "a".repeat(5000) + "\n+" + "a();".repeat(200);
  const rows = review.diffRows(patch);
  highlightDiff({ filename: "min.js" }, rows);
  assert.ok(rows.every(row => !row.runs));
  assert.equal(rows.map(row => row.text).join("\n"), patch);
  highlightDiff({ filename: "image.png" }, review.diffRows(null));
});

test("Diff folders keep original patch indices under filtering, folding and renamed paths", async () => {
  const items = ["src/core/main.js", "tests/main.js", "src/core/new.js", "README.md"].map((filename, i) =>
    ({ filename, status: "modified", patch: "@@ -1 +1 @@\n-old\n+item " + i }));
  Object.assign(items[2], { status: "renamed", previous_filename: "archive/old.js" });
  const { m, click, action, content } = await mount({ provider: fastProvider({ files: async () => ({ items }) }) });
  await click("gv-files");
  assert.match(content(), /src\/core\//);
  await click("folder-0");
  assert.equal(action("file-0"), undefined);
  assert.equal(action("file-2"), undefined);
  assert.ok(action("file-1"));
  await click("folder-0");
  m.fileFilter.set_value("ARCHIVE/old");
  assert.equal(action("file-1"), undefined);
  await click("file-2");
  assert.equal(m.fileIndex, 2);
  assert.match(content().replaceAll("\n", ""), /\+item 2/);
  m.fileFilter.set_value("no matches");
  assert.match(content(), /No matching files/);
  assert.equal(m.fileIndex, 2);
  await click("gv-clear-file-filter");
  await click("file-3");
  assert.match(content().replaceAll("\n", ""), /\+item 3/);
});

test("Diff defaults to all changes, switches locally and keeps draft lines on the full request", async () => {
  const old = "f".repeat(40), sha = "c".repeat(40);
  const update = { from: old, to: sha, at: "2026-12-28T10:34:00Z" };
  const file = { filename: "src/index.js", patch: "@@ -2 +3 @@\n-before\n+after" };
  const picked = [], opened = [], reads = [], posted = [];
  const { m, click, action, content, settle } = await mount({
    canOpenEditor: () => true,
    provider: fastProvider({
      thread: async () => ({ ...discussion("Overview"), updates: [update] }),
      files: async (pr, page) => { reads.push([pr.number, page]); return { items: [file] }; },
      comment: async (...args) => { posted.push(args); },
    }),
    reviewCommits: async (ctx, repo, pr) => {
      reads.push([ctx.cwd, repo.remote, pr.number]);
      return [{ sha, parents: [old], author: "Ada", date: update.at, message: "Improve speed\nDetails" }];
    },
    comparisonFiles: async (_, repo, pr, spec) => {
      picked.push({ ...spec });
      const label = spec.kind === "commit" ? "Commit cccccccc" : "ffffffff → cccccccc";
      return { files: [file, { ...file, filename: "more.js" }], comparison: { ...spec, label } };
    },
    showInChanges: async (_, state, request, full, spec, { path, firstPage }) => {
      assert.equal(firstPage.items[0], file);
      opened.push([state.pr.number, full, spec && { ...spec }, path]);
    },
  });
  assert.deepEqual(reads, [], "Opening Discussion reads neither local history nor a patch");
  await click("gv-diff");
  assert.deepEqual(reads, [[8, 1]]);
  assert.match(content(), /All changes/);
  await click("patch-8-1-0-0-2");
  m.message.set_value("On the reviewed head");
  const send = action("gv-comment"), retarget = action("patch-8-1-0-0-1");
  await click("gv-compare");
  assert.match(content(), /Improve speed/);
  await click("commit-" + sha);
  assert.equal(m.compareMenu, false);
  assert.match(content(), /Commit cccccccc/);
  assert.match(content(), /Read-only comparison/);
  assert.equal(action("patch-8-1-0-0-Commit cccccccc-1"), undefined);
  assert.equal(action("gv-comment"), undefined);
  assert.equal(action("gv-start-review"), undefined);
  retarget();
  send();
  await settle();
  assert.equal(m.target.line, 3);
  assert.deepEqual(posted, []);
  await click("file-1");
  assert.equal(m.fileIndex, 1);
  await click("gv-files");
  await click("gv-compare");
  await click("gv-compare-updates");
  await click("compare-update-0");
  assert.equal(m.fileIndex, 0);
  assert.match(content(), /ffffffff → cccccccc/);
  await click("gv-open-in-files");
  const commit = { kind: "commit", sha }, range = { kind: "update", from: old, to: sha };
  assert.deepEqual(picked, [commit, range]);
  assert.deepEqual(opened, [[8, false, commit, "more.js"], [8, true, range, "src/index.js"]]);
  await click("gv-compare");
  await click("compare-all");
  assert.equal(m.historical, false);
  assert.equal(m.message.value(), "On the reviewed head");
  assert.ok(action("gv-comment"));
  assert.deepEqual(reads, [[8, 1], ["/project", "origin", 8]]);
});

test("Commits pages through the request history, opens a row in Diff and ignores an older request's late result", async () => {
  const slow = deferred(), picked = [];
  const rows = Array.from({ length: 61 }, (_, i) => ({
    sha: (i + 1).toString(16).padStart(40, "0"), author: "Lin " + i,
    message: "Change " + i + "\nBody", date: "2026-12-16T13:15:20Z",
  }));
  const { action, click, m, settle, content } = await mount({
    provider: fastProvider({ files: assert.fail }),
    reviewCommits: async (_, repo, pr) => pr.number === 8 ? slow.promise : rows,
    comparisonFiles: async (_, repo, pr, spec) => {
      picked.push([pr.number, { ...spec }]);
      return { files: [{ filename: "one.js", patch: "@@ -1 +1 @@\n-x\n+y" }],
        comparison: { ...spec, label: "Commit 00000000" } };
    },
  });
  action("gv-commits")();
  assert.match(content(), /Reading commits/);
  action("pr-9")();
  action("gv-commits")();
  slow.resolve([]);
  await settle();
  assert.equal(m.pr.number, 9);
  const table = content();
  for (const label of ["Author", "Commit", "Message", "Date", "Lin 0", "Change 0", "00000000"])
    assert.ok(table.includes(label), label);
  assert.doesNotMatch(table, /Body|Change 60/);
  await click("gv-commits-next");
  assert.match(content(), /Change 60/);
  await click("commit-" + rows[60].sha);
  assert.deepEqual(picked, [[9, { kind: "commit", sha: rows[60].sha }]]);
  assert.equal(m.historical, true);
  assert.match(content().replaceAll("\n", ""), /\+y/);
  await click("gv-back");
  await click("pr-8");
  await click("gv-commits");
  assert.match(content(), /No commits to display/);
});

test("GitVerse reports missing history and comparison errors separately from empty diffs", async () => {
  const sha = "1".repeat(40);
  let attempts = 0;
  const { m, click, content } = await mount({
    provider: fastProvider({ files: assert.fail }),
    reviewCommits: async () => {
      if (++attempts === 1) throw new Error("Missing local history");
      return [{ sha, message: "Patch" }];
    },
    comparisonFiles: async () => { throw new Error("Commit unavailable"); },
  });
  await click("gv-commits");
  assert.match(content(), /Missing local history/);
  await click("gv-retry-commits");
  await click("commit-" + sha);
  assert.match(m.error, /Commit unavailable/);
  assert.equal(m.section, "commits");
  assert.doesNotMatch(content(), /No changes/);
});

test("GitVerse retains rejected comments and distinguishes a successful send from a failed refresh", async () => {
  const { m, routes, writes, click, action, settle } = await connected();
  m.message.set_value("Please add tests");
  routes["POST /issues/8/comments"] = new Error("Comment rejected");
  await click("gv-comment");
  assert.match(m.error, /Comment rejected/);
  assert.equal(m.notice, null);
  assert.equal(m.message.value(), "Please add tests");
  routes["POST /issues/8/comments"] = { id: 4 };
  routes["GET /issues/8/comments"] = new Error("Cannot reload");
  const send = action("gv-comment");
  send();
  send();
  assert.equal(action("gv-comment"), undefined);
  await settle();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], ["POST /issues/8/comments", { body: "Please add tests" }]);
  assert.match(m.notice, /Comment posted on #8/);
  assert.match(m.error, /Refresh failed.*Cannot reload/);
  assert.equal(m.message.value(), "");
  assert.equal(action("gv-comment"), undefined);
});

test("GitVerse sends a single approval only after confirmation", async () => {
  const { m, routes, writes, click, action, settle } = await connected();
  routes["POST /pulls/8/reviews"] = { id: 21, state: "PENDING", commit_id: m.pr.head.sha };
  routes["POST /pulls/8/reviews/21/events"] = { state: "APPROVED" };
  await click("gv-approve");
  assert.equal(writes.length, 0);
  const confirm = action("gv-submit-review");
  confirm();
  confirm();
  await settle();
  assert.match(m.notice, /Approved on #8/);
  assert.equal(action("gv-submit-review"), undefined);
  assert.deepEqual(writes, [
    ["POST /pulls/8/reviews", { event: "PENDING", commit_id: m.pr.head.sha }],
    ["POST /pulls/8/reviews/21/events", { event: "APPROVED" }],
  ]);
});

test("Start review collects inline, discussion and reply drafts, then publishes only the previewed comments", async () => {
  const app = await connected();
  const { m, routes, writes, click, action, settle } = app;
  await click("gv-files");
  await click("patch-8-1-0-0-2");
  m.message.set_value("First draft");
  const post = action("gv-comment");
  await click("gv-start-review");
  assert.equal(m.batch.items.length, 1);
  assert.equal(m.message.value(), "");
  assert.equal(m.target, null);
  assert.equal(action("gv-approve"), undefined);
  assert.equal(action("gv-merge"), undefined);
  post();
  await click("patch-8-1-0-0-1");
  m.message.set_value("Still belongs to the old side");
  await click("patch-8-1-0-0-2");
  assert.equal(m.target.side, "LEFT");
  assert.match(m.error, /draft/);
  m.message.set_value("");
  await click("gv-clear-target");
  await click("gv-back");
  await click("pr-9");
  assert.equal(m.batch, undefined);
  await click("pr-8");
  m.message.set_value("Check the tests");
  assert.equal(action("gv-finish-review"), undefined);
  await click("gv-add-review");
  m.card.discussion.comments.push({ id: 92, user: { login: "dev" }, body: "Why?" });
  await click("gv-reply-0");
  m.message.set_value("We need retries");
  await click("gv-add-review");
  m.message.set_value("Remove this");
  await click("gv-add-review");
  assert.equal(m.batch.items.length, 4);
  assert.deepEqual(writes, []);
  await click("gv-finish-review");
  assert.equal(app.preview.preview, m.batch);
  const staleSubmit = action("gv-submit-batch");
  await click("gv-edit-1");
  assert.equal(action("gv-submit-batch"), undefined);
  assert.equal(app.preview.message.value(), "First draft");
  app.preview.message.set_value("Edited draft");
  await click("gv-save-edit");
  await click("gv-remove-4");
  staleSubmit();
  assert.match(app.preview.error, /changed/);
  await click("gv-continue-review");
  assert.equal(app.preview, null);
  await click("gv-finish-review");
  assert.deepEqual(writes, []);
  routes["POST /pulls/8/comments"] = { id: 10 };
  routes["POST /issues/8/comments"] = { id: 11 };
  const submit = action("gv-submit-batch");
  submit();
  assert.equal(action("gv-submit-batch"), undefined);
  await settle();
  assert.deepEqual(writes, [
    ["POST /pulls/8/comments", { body: "Edited draft", path: "src/index.js", line: 3,
      side: "RIGHT", commit_id: m.pr.head.sha }],
    ["POST /issues/8/comments", { body: "Check the tests" }],
    ["POST /issues/8/comments", { body: "We need retries", reply_to: 92 }],
  ]);
  await click("gv-done-review");
  assert.equal(m.batch, undefined);
  assert.ok(action("gv-approve"));
});

test("Closing a standalone preview with an unconfirmed write does not send the remaining drafts", async () => {
  const started = deferred(), write = deferred(), calls = [];
  const api = fastProvider({
    comment: (_, body) => { calls.push(body); started.resolve(); return write.promise; },
  });
  const app = await mount({ provider: api });
  const { m, action, click, settle } = app;
  await click("gv-start-review");
  for (const body of ["first", "second"]) {
    m.message.set_value(body);
    await click("gv-add-review");
  }
  await click("gv-finish-review");
  action("gv-submit-batch")();
  await started.promise;
  action("gv-close-review")();
  write.resolve();
  await settle();
  assert.deepEqual(calls, ["first"]);
  assert.match(m.batch.error, /interrupted/);
  assert.equal(m.batch.sending, false);
  assert.equal(m.batch.items.length, 2);
});

test("Discard requires confirmation, and a new revision never inherits or sends old drafts", async () => {
  const app = await connected();
  const { m, routes, writes, click, action } = app;
  await click("gv-start-review");
  await click("gv-finish-review");
  assert.equal(action("gv-submit-batch"), undefined);
  await click("gv-continue-review");
  m.message.set_value("Only on this head");
  await click("gv-add-review");
  await click("gv-finish-review");
  const pr = routes["GET /pulls/8"];
  routes["GET /pulls/8"] = { ...pr, head: { ...pr.head, sha: "c".repeat(40) } };
  await click("gv-submit-batch");
  assert.match(m.batch.error, /changed/);
  assert.equal(m.batch.items.length, 1);
  await click("gv-continue-review");
  await click("gv-refresh");
  assert.equal(m.batch, undefined);
  routes["GET /pulls/8"] = pr;
  await click("gv-refresh");
  await click("gv-finish-review");
  await click("gv-discard-review");
  assert.equal(action("gv-submit-batch"), undefined);
  await click("gv-cancel-discard");
  assert.equal(m.batch.items.length, 1);
  await click("gv-discard-review");
  await click("gv-confirm-discard");
  assert.equal(m.batch, undefined);
  assert.deepEqual(writes, []);
});

test("GitVerse requires the exact remote branch name at both the button and the write guard", async () => {
  const { m, routes, writes, click, action, cx, settle } = await connected();
  await click("gv-branches");
  await click("branch-1");
  assert.equal(action("gv-branch-delete"), undefined);
  await click("branch-0");
  await click("gv-branch-delete");
  m.confirm.set_value("topic/ui ");
  assert.equal(action("gv-submit-branch"), undefined);
  m.changeBranch(cx, "delete");
  await settle();
  assert.match(m.error, /exact branch name/);
  assert.deepEqual(writes, []);
  m.confirm.set_value("topic/ui");
  routes["DELETE /git/refs/heads/topic/ui"] = null;
  routes["GET /branches"] = [routes["GET /branches"][1]];
  await click("gv-submit-branch");
  assert.deepEqual(writes, [["DELETE /git/refs/heads/topic/ui", undefined]]);
  assert.match(m.notice, /Deleted topic\/ui/);
  assert.equal(m.branch.name, "main");
  assert.equal(m.confirm.value(), "");
});

test("Profile editor saves and removes corporate accounts without a project, Git or API access", async () => {
  let change = 0, config = { text: null, saved: [] };
  const { m, click, action } = await mount({
    props: () => ({ accounts: true, sidebar: true }), projectContext: assert.fail, repositories: assert.fail,
    credential: assert.fail, provider: assert.fail, shared: () => change, readAccounts: async () => config,
    saveAccount: async (before, old, entry, token) => {
      assert.equal(before, config);
      assert.equal(old, null);
      assert.equal(token, "new-secret");
      change++;
      return config = { saved: [hosts.account({ ...entry, slot: "git-a1234567" })] };
    },
    removeAccount: async (before, item) => {
      assert.equal(before, config);
      assert.equal(item, config.saved[0]);
      change++;
      return config = { saved: [] };
    },
  });
  assert.equal(m.mode, "accounts");
  await click("gv-kind-server");
  assert.equal(action("gv-save-account"), undefined);
  m.site.set_value("https://Code.Internal/bitbucket/");
  m.username.set_value("alex");
  m.ssh.set_value("git-internal:7999");
  m.token.set_value("new-secret");
  await click("gv-save-account");
  assert.equal(m.error, null);
  assert.equal(m.token.value(), "");
  assert.equal(m.editing.api, "https://code.internal/bitbucket/rest");
  assert.equal(m.editing.username, "alex");
  assert.equal(m.editing.ssh, "git-internal:7999");
  assert.equal(m.mode, "accounts");
  await click("gv-remove-account");
  assert.equal(change, 1);
  await click("gv-confirm-remove");
  assert.equal(config.saved.length, 0);
  assert.equal(change, 2);
  change++;
  await click("gv-reload-accounts");
  assert.equal(m.mode, "accounts");
  assert.ok(action("gv-kind-gitlab"));
});

test("An unknown corporate origin never connects to another remote or sends a token while configuring the site", async () => {
  let tokenReads = 0;
  const { m, click } = await mount({
    repositories: async () => [
      { remote: "origin", scheme: "https", host: "git.office", parts: ["work", "apps", "site"] },
      { remote: "upstream", scheme: "ssh", host: "github.com", parts: ["other", "app"] },
    ],
    credential: async profile => { tokenReads++; assert.equal(profile.site, "https://git.office"); return "stored"; },
    saveAccount: async (_, old, entry) => ({ saved: [hosts.account({ ...entry, slot: "git-b1234567" })] }),
    provider: (repo, token) => {
      assert.equal(token, "stored");
      assert.equal(repo.profile.api, "https://git.office/api/v4");
      return { info: async () => ({ full_name: "work/apps/site" }), pulls: async () => ({ items: [] }) };
    },
  });
  assert.equal(m.mode, "connect");
  assert.equal(m.path.value(), "");
  await click("gv-add-host");
  await click("gv-kind-gitlab");
  m.site.set_value("https://git.office");
  m.token.set_value("stored");
  await click("gv-save-account");
  assert.equal(m.path.value(), "work/apps/site");
  assert.equal(tokenReads, 0);
  await click("gv-connect");
  assert.equal(tokenReads, 1);
  assert.equal(m.mode, "pulls");
  assert.equal(m.repo.owner, "work/apps");
  assert.equal(m.repo.profile.kind, "gitlab");
});

test("A missing token opens the matching account form, while API merges require explicit confirmation", async () => {
  const { m } = await mount({ credential: async () => null, provider: assert.fail });
  assert.equal(m.mode, "accounts");
  assert.equal(m.site.value(), "https://gitverse.ru");
  const pr = { number: 5, state: "open", base: { ref: "main" }, head: { ref: "topic" } };
  let merges = 0;
  const app = await mount({
    repositories: async () => [{ remote: "origin", scheme: "ssh", host: "github.com", parts: ["team", "repo"] }],
    provider: () => ({
      info: async () => ({ full_name: "team/repo" }), pulls: async () => ({ items: [pr] }),
      pull: async () => pr, thread: async () => ({ reviews: { items: [] } }), mergeReason: () => null,
      merge: async request => { assert.equal(request, pr); merges++; return { merged: true }; },
    }),
  });
  assert.equal(app.m.repo.profile.kind, "github");
  await app.click("gv-merge");
  assert.equal(app.action("gv-git-merge"), undefined);
  await app.click("gv-merge-api");
  assert.equal(merges, 0);
  await app.click("gv-push");
  assert.equal(merges, 1);
  assert.match(app.m.notice, /Merged #5 into main/);
});

test("Reopening reviews reuses the last list and selected request until manual refresh", async () => {
  let cached, updatedAt = 501, offline = false, infoReads = 0, listReads = 0, refreshes = 0;
  const pr = { number: 42, head: { ref: "work", sha: "a" }, base: { ref: "main", sha: "b" } };
  const options = {
    originSnapshot: async (ctx, force) => {
      if (force) {
        refreshes++;
        if (offline) throw new Error("Git unavailable");
        updatedAt++;
      }
      return { updatedAt, fetchedAt: force ? updatedAt : undefined,
        remotes: [{ remote: "origin", scheme: "ssh", host: "github.com", parts: ["team", "repo"] }] };
    },
    remembered: () => cached, remember: (_, state) => { cached = state; },
    provider: () => ({
      info: async () => { infoReads++; return { full_name: "team/repo" }; },
      pulls: async () => { listReads++; return { items: [pr] }; },
      pull: async () => { if (offline) throw new Error("Offline"); return pr; },
      thread: async () => ({ reviews: { items: [] } }),
    }),
  };
  const first = await mount(options);
  first.m.message.set_value("Review draft");
  first.m.close();
  const second = await mount(options);
  assert.equal(second.m.message.value(), "Review draft");
  assert.equal(second.m.pr.number, 42);
  assert.equal(second.m.originAt, 501);
  assert.equal(second.m.updatedAt, first.m.updatedAt);
  assert.equal(infoReads, 1);
  assert.equal(listReads, 1);
  assert.equal(refreshes, 0);
  offline = true;
  const before = second.m.list;
  await second.click("gv-refresh");
  assert.match(second.m.error, /Offline/);
  assert.equal(second.m.list, before);
  assert.equal(second.m.updatedAt, first.m.updatedAt);
  assert.equal(second.action("gv-refresh-origin"), undefined);
  assert.equal(refreshes, 1);
  assert.equal(listReads, 2);
  assert.equal(second.m.originAt, 501);
  assert.equal(second.m.fetchedAt, undefined);
  offline = false;
  await second.click("gv-refresh");
  assert.equal(second.m.originAt, 502);
  assert.equal(second.m.fetchedAt, 502);
  assert.notEqual(second.m.list, before);
  assert.equal(second.m.message.value(), "Review draft");
  assert.equal(infoReads, 1);
  assert.equal(listReads, 3);
  assert.equal(refreshes, 2);
});

test("Open in Files transfers the selected request and dismisses the picker only after a successful open", async () => {
  const calls = [];
  let fail = true;
  const { m, click } = await mount({
    canOpenEditor: () => true, props: () => ({ overlay: "review" }),
    showInChanges: async (ctx, state, request, full) => {
      assert.equal(ctx.space, "s");
      assert.equal(full, true);
      if (fail) throw new Error("Missing patch");
      calls.push(state.pr.number);
    },
    closeOverlay: id => calls.push(id),
  });
  await click("pr-9");
  await click("gv-open-in-files");
  assert.match(m.error, /Missing patch/);
  assert.deepEqual(calls, []);
  fail = false;
  await click("gv-open-in-files");
  assert.deepEqual(calls, [9, "review"]);
});

test("Refresh fills published counts and discussions for every PR without opening a file", async () => {
  const calls = [];
  const provider = fastProvider({
    pull: async n => summary(n),
    async lineComments(pr) {
      calls.push(pr.number);
      return [{ id: 11, path: "server.ts", line: 2, side: "RIGHT", body: "question" },
        { id: 12, replyTo: 11, body: "reply" }];
    },
    files: assert.fail,
  });
  const { m, click } = await mount({ provider });
  assert.deepEqual(calls, []);
  await click("gv-refresh");
  assert.equal(m.error, null);
  assert.deepEqual(calls.sort(), [8, 9]);
  assert.equal(m.commentCount(summary(9)), 2);
  await click("pr-9");
  assert.equal(m.discussion.comments[0].body, "comment 9");
  assert.deepEqual(calls, [8, 9]);
});

test("Refresh on the repository picker checks origin once and follows a changed repository", async () => {
  let reads = 0, name;
  const app = await mount({
    originSnapshot: async (_, force) => {
      if (force) reads++;
      return { remotes: name ? [{ remote: "origin", host: "github.com", scheme: "ssh", parts: ["team", name] }] : [],
        updatedAt: 100 + reads, fetchedAt: force ? 100 + reads : undefined };
    },
    provider: repo => ({
      info: async () => ({ full_name: "team/" + repo.repo }),
      pulls: async () => ({ items: [] }),
    }),
  });
  assert.equal(reads, 0);
  name = "first";
  await app.click("gv-refresh");
  assert.equal(app.m.info.full_name, "team/first");
  name = "second";
  await app.click("gv-refresh");
  assert.equal(app.m.info.full_name, "team/second");
  assert.equal(reads, 2);
  assert.equal(app.m.fetchedAt, 102);
});

test("GitVerse PR after a fast-forward shows all five commits, force push and changes since a review", async () => {
  const full = summary(8), tip = full.head.sha;
  const pr = { ...full, state: "closed", merged: true, base: { ...full.base, sha: tip } };
  const force = "e".repeat(40), reviewed = "f".repeat(40), at = "2026-12-28T13:51:30Z";
  const list = [tip, ...["2","3","4","5"].map(s => s.repeat(40))];
  const comparisons = [];
  let reads = 0;
  const { m, click, content, action } = await mount({
    prCommits: async () => [],
    compareCommits: async (_, from, to) => {
      comparisons.push([from, to]);
      return from === force ? [] : [{ filename: "src/changed.js" }];
    },
    provider: fastProvider({
      pulls: async () => ({ items: [pr] }),
      thread: async () => ({ page: 1, comments: [], reviews: { items: [
        { state: "REQUEST_CHANGES", commit_id: reviewed, submitted_at: at, stale: true },
        { state: "APPROVED", commit_id: tip, submitted_at: at },
      ] }, updates: [{ from: force, to: tip, force: true, at }] }),
      prCommits: async () => {
        reads++;
        return list.map((sha, i) => ({ sha, parents: [list[i + 1] ?? "0".repeat(40)], message: "Change " + i }));
      },
    }),
  });
  assert.equal(reads, 0);
  assert.match(content(), /FORCE PUSH[\s\S]*View changes[\s\S]*Changes since review/);
  assert.ok(!action("gv-since-1"));
  await click("gv-update-0");
  assert.match(content(), /No changes to display/);
  assert.match(content(), /\+0\n−0/);
  assert.ok(action("gv-all-changes"));
  await click("gv-compare");
  assert.match(content(), /Commits  5/);
  await click("commit-" + list[2]);
  await click("gv-commits");
  assert.match(content(), /Change 4/);
  assert.equal(reads, 1);
  await click("gv-conversation");
  await click("gv-since-0");
  assert.match(content(), /Since review/);
  assert.equal(m.fileList.items.length, 1);
  assert.deepEqual(comparisons, [[force, tip], [list[3], list[2]], [reviewed, tip]]);
  await assert.rejects(m.showFiles(1, { kind: "review", from: "1".repeat(40), to: tip }), /no longer available/);
  assert.equal(comparisons.length, 3);
});

test("Refresh displays the active repository before a slow second repository and keeps navigation and drafts live", async () => {
  const slow = deferred(), ready = deferred();
  const files = new Map(), storage = withStorage(files);
  const other = { ...savedRepo, repo: "docs" };
  let lists = 0;
  const local = fastProvider({
    async pulls() {
      const fresh = ++lists > 1;
      return { items: [8, 9].map(n => ({ ...summary(n), body: fresh ? "Updated" : "Saved" })) };
    },
    async refreshPull(n, listed) {
      assert.equal(listed.number, n);
      assert.equal(listed.body, "Updated");
      await ready.promise;
      return { pr: listed, discussion: discussion("Latest " + n) };
    },
  });
  const app = await mount({ ...storage,
    savedRepositories: async () => [{ repo: other, state: {} }],
    provider: repo => repo.repo === "repo" ? local() : {
      info: async () => ({ full_name: "team/docs" }),
      pulls: async () => ({ items: [{ number: 1 }, { number: 2 }, { number: 3 }] }),
      pull: async n => ({ number: n }),
      thread: async () => slow.promise,
    },
  });
  const { action, m, content } = app;
  action("gv-refresh")();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(action("gv-refresh"), undefined);
  assert.ok(action("gv-files"));
  m.message.set_value("First draft");
  action("pr-9")();
  m.message.set_value("Second draft");
  ready.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(m.pr.number, 9);
  assert.equal(m.pr.body, "Updated");
  assert.equal(m.message.value(), "Second draft");
  assert.match(content(), /Latest 9/);
  assert.match(content(), /Refreshing repositories/);
  assert.equal(action("gv-refresh"), undefined);
  action("pr-8")();
  assert.equal(m.message.value(), "First draft");
  slow.resolve(discussion("Other repository"));
  await app.settle();
  assert.equal(m.pr.number, 8);
  assert.equal(m.message.value(), "First draft");
  assert.equal(m.error, null, "early delivery must not call the expired click context");
  assert.equal(m.notice, "Updated 2 repositories.");
  assert.ok(action("gv-refresh"));
  assert.equal(lists, 2);
});

test("A background response cannot replace a different filter, a disconnected project or a newer write", async () => {
  for (const change of ["filter", "disconnect", "post", "close"]) {
    const wait = deferred();
    let reads = 0, posted = false;
    const app = await mount({ provider: fastProvider({
      async pulls(filter) {
        if (++reads === 2) await wait.promise;
        return { items: [summary(filter === "open" ? 8 : 9)] };
      },
      pull: async n => summary(n),
      thread: async () => discussion(posted ? "Posted" : "Previous"),
      comment: async () => { posted = true; },
    }) });
    app.action("gv-refresh")();
    await new Promise(resolve => setImmediate(resolve));
    if (change === "filter") app.action("gv-closed")();
    if (change === "disconnect") app.action("gv-switch")();
    if (change === "close") await app.m.close();
    if (change === "post") {
      app.m.message.set_value("New note");
      app.action("gv-comment")();
    }
    await new Promise(resolve => setImmediate(resolve));
    const before = app.m.cards;
    wait.resolve();
    await app.settle();
    assert.equal(app.m.cards, before);
    if (change === "filter") {
      assert.equal(app.m.list.items[0].number, 9);
      assert.equal(app.m.pr, undefined);
    }
    if (change === "disconnect") assert.equal(app.m.repo, null);
    if (change === "post") assert.match(app.m.notice, /Comment posted/);
    if (change === "close") assert.equal(app.m.request, null);
  }
});

test("A slow foreground diff keeps its file and draft when background refresh finishes first", async () => {
  const page = deferred(), diff = deferred();
  const app = await mount({ provider: fastProvider({
    async refreshPull(n, listed) {
      await page.promise;
      return { pr: listed, discussion: discussion("New discussion") };
    },
    files: async () => diff.promise,
  }) });
  app.action("gv-refresh")();
  app.action("gv-files")();
  app.m.message.set_value("Keep while loading");
  page.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.m.refreshing, false);
  assert.ok(app.m.loadingDiff);
  assert.ok(!app.m.busy);
  assert.match(app.content(), /Loading diff/);
  diff.resolve({ items: [{ filename: "demo.js", patch: "@@ -1 +1 @@\n-old\n+new" }] });
  await app.settle();
  assert.equal(app.m.section, "files");
  assert.equal(app.m.fileList.items[0].filename, "demo.js");
  assert.equal(app.m.message.value(), "Keep while loading");
  assert.equal(app.m.discussion.comments[0].body, "New discussion");
});

test("A changed origin disconnects the old project even if that project's API fails", async () => {
  let offline = false;
  const app = await mount({
    originSnapshot: async (_, force) => ({
      remotes: [{ remote: "origin", scheme: "ssh", host: "gitverse.ru", parts: ["team", force ? "other" : "repo"] }],
      updatedAt: 100, fetchedAt: force ? 101 : undefined,
    }),
    provider: fastProvider({ pull: async n => summary(n), async pulls() {
      if (offline) throw new Error("Old repository unavailable");
      return { items: [summary(8)] };
    } }),
  });
  offline = true;
  await app.click("gv-refresh");
  assert.equal(app.m.fetchedAt, 101);
  assert.equal(app.m.repo, null);
  assert.match(app.m.error, /Old repository unavailable/);
});

test("A pending View changes cannot replace the next PR's diff or show a stale error", async () => {
  for (const fail of [false, true]) {
    const pending = deferred(), started = deferred();
    const update = { from: "d".repeat(40), to: "e".repeat(40), at: "2026-12-28T10:34:00Z" };
    const app = await mount({
      provider: fastProvider({
        thread: async () => ({ ...discussion("Comment"), updates: [update] }),
        files: async pr => ({ items: [{ filename: pr.number + ".js" }] }),
      }),
      compareCommits: async () => { started.resolve(); return pending.promise; },
    });
    app.action("gv-update-0")();
    await started.promise;
    assert.match(app.content(), /Loading diff/);
    app.action("pr-9")();
    await new Promise(resolve => setImmediate(resolve));
    app.action("gv-files")();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.m.fileList.items[0].filename, "9.js");
    if (fail) pending.reject(new Error("Previous diff failed"));
    else pending.resolve([{ filename: "old.js" }]);
    await app.settle();
    assert.equal(app.m.fileList.items[0].filename, "9.js");
    assert.ok(!app.m.loadingDiff && !app.m.historical && !app.m.error);
  }
});

test("Verified GitVerse Refresh overlaps both lists with origin discovery and waits to apply them", async () => {
  const fetched = deferred(), calls = [];
  const remotes = [{ remote: "origin", scheme: "ssh", host: "gitverse.ru", parts: ["team", "repo"] }];
  let refreshing = false, discovery = 0;
  const app = await mount({
    async originSnapshot(ctx, force) {
      assert.equal(ctx.cwd, "/project");
      if (!force) return { remotes, updatedAt: 100 };
      discovery++;
      await fetched.promise;
      return { remotes, updatedAt: 200, fetchedAt: 201 };
    },
    route(key, query, routes) {
      if (key !== "GET /pulls") return;
      const filter = query.get("state");
      if (refreshing) calls.push([filter, query.get("page")]);
      routes[key] = filter !== "closed" ? [{ ...summary(8), title: refreshing ? "Latest" : "Previous" }] : [];
    },
  });
  assert.equal(app.m.pr.title, "Previous");
  refreshing = true;
  app.action("gv-refresh")();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discovery, 1);
  assert.deepEqual(calls, [["open", "1"]]);
  assert.equal(app.m.pr.title, "Previous");
  assert.ok(app.m.refreshing);
  fetched.resolve();
  await app.settle();
  assert.equal(calls.length, 1);
  assert.equal(app.m.error, null);
  assert.equal(app.m.pr.title, "Latest");
  assert.equal(app.m.fetchedAt, 201);
  assert.equal(app.m.repo.remote, "origin");
  assert.equal(app.m.info.full_name, "team/repo");
});

test("GitVerse Refresh leaves selected, visited and linked closed discussions alone", async () => {
  let generation = 0;
  const reads = [];
  const row = number => ({ ...summary(number), state: number < 10 ? "open" : "closed",
    updated_at: "2026-12-28T13:00:0" + generation + "Z", comments: 1, review_comments: 0 });
  const linked = row(12);
  const app = await mount({
    ...withStorage(new Map()),
    savedRepositories: async () => [{ repo: savedRepo, state: { pr: linked } }],
    route(key, query, routes) {
      if (key === "GET /pulls") {
        routes[key] = [8, 9, 10, 11, 12, 13].map(row).filter(item =>
          query.get("state") === "all" || query.get("state") === item.state);
        return;
      }
      const request = /^GET \/(?:issues|pulls)\/(\d+)(?:\/(comments|reviews|timeline))?$/.exec(key);
      if (!request) return;
      const number = Number(request[1]), kind = request[2];
      if (kind) reads.push([number, kind]);
      routes[key] = !kind ? row(number) : kind === "comments" ? discussion(generation + " for #" + number).comments : [];
    },
  });
  await app.click("gv-closed");
  await app.click("pr-11");
  assert.equal(app.m.discussion.comments[0].body, "0 for #11");
  reads.length = 0;
  generation++;
  await app.click("gv-refresh");
  assert.equal(app.m.error, null);
  assert.equal(app.m.filter, "closed");
  assert.equal(app.m.pr.number, 11);
  assert.equal(app.m.discussion.comments[0].body, "0 for #11");
  for (const n of [8, 9])
    assert.equal(app.m.pullPages.get("open/1").cards.get(n)?.discussion?.comments[0].body, "1 for #" + n);
  assert.deepEqual(reads.filter(([n]) => n >= 10), []);
  await app.click("pr-13");
  assert.equal(app.m.discussion.comments[0].body, "1 for #13");
  assert.equal(reads.filter(([n, kind]) => n === 13 && kind === "comments").length, 1);
});

test("Repeat Refresh reads only Open and detects an approval with identical SHA, dates and counters", async () => {
  const get = [], event = { id: 2, type: "pull_ref", created_at: "2026-12-28T10:00:00Z" };
  const row = { ...summary(8), comments: 0, review_comments: 0, updated_at: event.created_at };
  const closed = { ...summary(11), state: "closed" };
  let approved = false;
  const app = await mount({
    route(key, query, routes) {
      if (key === "GET /pulls") {
        get.push(query.get("state"));
        routes[key] = { all: [closed, row], open: [row], closed: [closed] }[query.get("state")];
      } else if (key === "GET /issues/8/timeline") {
        get.push(query.get("since") ?? "full");
        routes[key] = approved ? [event, { ...event, type: "review", id: 3, review_id: 4 }] : [event];
      } else if (key === "GET /pulls/8/reviews") {
        get.push("reviews");
        routes[key] = approved ? [{ id: 4, state: "APPROVED" }] : [];
      } else if (key === "GET /issues/8/comments") get.push("comments");
    },
  });
  await app.click("gv-refresh");
  get.length = 0;
  await app.click("gv-refresh");
  assert.deepEqual(get, ["open", "2026-12-28T09:59:59Z"]);
  assert.equal(app.m.pullPages.has("closed/1"), false);
  approved = true;
  await app.click("gv-refresh");
  assert.equal(app.m.error, null);
  assert.equal(app.m.discussion.reviews.items[0].state, "APPROVED");
  assert.deepEqual(get.slice(2), ["open", "2026-12-28T09:59:59Z", "full", "comments", "reviews"]);
});
