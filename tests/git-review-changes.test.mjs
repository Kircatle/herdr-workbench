import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const source = new URL("../packages/editor/mods/files-code/source-control.js", import.meta.url);
const registry = Symbol.for("herdr.git-reviews");
const row = path => JSON.stringify(["/repo", "review", path]);

function mount() {
  const { cx, settle } = events();
  let tick;
  Object.assign(cx, { focus_handle: () => ({ focus() {} }), stop_propagation() {}, timer: { every(_, fn) { tick = () => fn(cx); } } });
  const opened = [], calls = [], location = { space: 3, cwd: "/repo", on: "server" };
  const session = {
    id: "snapshot", context: { ...location }, number: 17, prefix: "MR", title: "Fix paths", repo: "team/lib", base: "main", head: "topic",
    updatedAt: new Date(2026, 5, 3, 9, 7).getTime(),
    files: [
      { filename: "src/new.js", status: "renamed", previous_filename: "old.js", patch: "private", additions: 4, deletions: 2 },
      { filename: "README.md", status: "removed", additions: 0, deletions: 1 },
    ],
    openReview() { calls.push("open"); },
    async refresh() { calls.push("refresh"); },
  };
  const same = p => (p.cwd === "/repo" && p.on === "server" && p.space === 3) ||
    (p.cwd === session.worktree && p.on === "server" && p.space === 4);
  const api = {
    active: true, session, available: same, openPicker() { calls.push("picker"); },
    current: p => api.active && api.latest(p) || null,
    latest: p => same(p) ? api.session : null,
    activate(id) { assert.equal(id, api.session.id); api.active = true; },
    leave(id) { assert.equal(id, api.session.id); api.active = false; },
  };
  let actions, text, backgrounds, tips, icons;
  function element() {
    let id;
    const el = new Proxy({
      id(value) { id = value; return el; },
      bg(color) { if (id) backgrounds.set(id, color); return el; },
      tooltip(tip) { tips.push(tip); return el; },
      child(child) { if (typeof child === "string") text.push(child); return el; },
      on_click(fn) { actions.set(id, () => fn({}, cx)); return el; },
      when(condition, fn) { return condition ? fn(el) : el; },
    }, { get: (obj, key) => obj[key] ?? (() => el) });
    return el;
  }
  const globalThis = { [registry]: api };
  const requests = [], writes = [], files = [];
  const changes = { conflicts: [], staged: [], working: [{ path: "local.js", status: "M" }] };
  const { SourceControl, selectReviewChanges } = functionsFrom(source, {
    globalThis, div: element, h_flex: element, v_flex: element, image: element,
    svg(path) { icons.push(path); return element(); },
    projectIcon: path => path, theme: () => ({}), settings: () => ({ dark: true }),
    window: () => ({}), layout: () => ({ id: "panel-body", active: "changes" }),
    repositories: async () => { calls.push("local"); return ["/repo"]; },
    status: async repo => {
      requests.push([repo.root, repo.on, repo.reviewBranch]);
      return { ...changes, branch: repo.reviewBranch, head: "current" };
    },
    history: async repo => [{ title: "History " + repo.root, id: "abc", author: "Tester" }],
    changeIndex(repo, kind, file) { writes.push([kind, repo.root, repo.on, file?.path]); },
    patch: async () => "expected",
    discard(repo, file, expected) { writes.push(["discard", repo.root, file.path, expected]); },
    commitChanges(repo, message, all) { writes.push(["commit", repo.root, repo.on, repo.reviewBranch, message, all]); },
    run: cmd => assert.equal(cmd, "files-code.refresh_diff"),
    Input: { new: element },
    InputState: { new: ({ value }) => ({ value: () => value, set_value: v => value = v, on() {}, release() {} }) },
  }, ["SourceControl", "selectReviewChanges"]);
  const control = new SourceControl(() => ({ ...location }), doc => opened.push(structuredClone(doc)),
    doc => files.push(structuredClone(doc)), cx);
  function render(doc) {
    actions = new Map(); text = []; backgrounds = new Map(); tips = []; icons = [];
    control.render(cx, doc);
    return { actions, text, backgrounds, tips, icons };
  }
  return { calls, location, opened, session, api, globalThis, render, settle, tick, cx,
    control, requests, changes, writes, files, selectReviewChanges };
}

function checkout() {
  const panel = mount();
  Object.assign(panel.session, { worktree: "/checkout", branch: "review/17" });
  Object.assign(panel.location, { cwd: "/checkout", space: 4 });
  return panel;
}

function comparisons() {
  const panel = checkout(), { session, globalThis, calls } = panel;
  const from = "a".repeat(40), to = "b".repeat(40), sha = "c".repeat(40);
  const date = "2026-12-20T14:07:12Z", files = session.files;
  const navigated = [];
  globalThis[Symbol.for("herdr.files-code.reviews")] = {
    open(next, full) {
      assert.equal(next, session);
      navigated.push([full, next.files.map(f => f.filename)]);
    },
  };
  Object.assign(session, {
    version: 0, comparison: null, headSha: to, updates: [{ from, to, author: "Ana", at: date }],
    async commits() {
      calls.push("commits");
      return [{ sha, parents: [from], author: "Ben", date, message: "Fix default\n\nDetails" }];
    },
    async compare(spec) {
      calls.push(structuredClone(spec));
      this.comparison = !spec ? null : spec.kind === "update" ? { ...spec, label: "aaaaaaaa → bbbbbbbb" }
        : { kind: "commit", from, to: spec.sha, label: "Commit cccccccc" };
      this.files = !spec ? files : spec.kind === "update" ? [] : [{ filename: "one.js", status: "added" }];
      this.version++;
    },
  });
  return { ...panel, from, to, sha, navigated };
}

test("Diff shows all changes by default, shares a lazy commit list with Commits and opens one commit", async () => {
  const { render, settle, calls, requests, writes, sha, navigated, session } = comparisons();
  const first = render();
  for (const title of ["Diff", "All changes", "Commits", "2 files"]) assert.ok(first.text.includes(title));
  assert.deepEqual(calls, []);
  first.actions.get("sc-commits")();
  assert.ok(render().text.includes("Loading commits…"));
  await settle();
  const history = render();
  assert.ok(history.text.includes("Fix default") && history.text.includes("cccccccc"));
  assert.ok(history.text.some(label => label.startsWith("Ben · ")));
  assert.ok(!history.actions.has(row("README.md")) && !history.text.includes("View diff"));
  history.actions.get("sc-diff")();
  render().actions.get("sc-comparison")();
  const menu = render();
  assert.deepEqual(calls, ["commits"]);
  const choose = menu.actions.get("sc-commit-" + sha);
  choose(); choose();
  await settle();
  assert.ok(render().text.includes("Commit cccccccc") && render().actions.has(row("one.js")));
  assert.ok(!render().actions.has(row("README.md")));
  first.actions.get("sc-commits")();
  menu.actions.get("sc-update-0")();
  await settle();
  assert.deepEqual(calls, ["commits", { kind: "commit", sha }]);
  assert.deepEqual(navigated, [[false, ["one.js"]]]);
  assert.deepEqual([session.worktree, session.branch, requests, writes], ["/checkout", "review/17", [], []]);
});

test("An update with identical trees shows No changes, then resets in one click without touching Worktree", async () => {
  const { render, settle, calls, requests, writes, from, to, navigated, opened } = comparisons();
  const first = render();
  first.actions.get("sc-comparison")();
  await settle();
  const menu = render();
  for (const title of ["Updates", "aaaaaaaa → bbbbbbbb", "View diff"]) assert.ok(menu.text.includes(title));
  assert.ok(menu.text.some(label => label.startsWith("Ana · ")));
  menu.actions.get("sc-update-0")();
  await settle();
  const empty = render();
  for (const label of ["No changes", "aaaaaaaa → bbbbbbbb", "Show all changes"]) assert.ok(empty.text.includes(label));
  assert.ok(!empty.actions.has(row("README.md")));
  first.actions.get(row("README.md"))();
  empty.actions.get("sc-all-changes")();
  await settle();
  assert.ok(render().actions.has(row("README.md")) && render().text.includes("All changes"));
  assert.deepEqual(calls, ["commits", { kind: "update", from, to }, null]);
  assert.deepEqual(navigated, [[false, []], [false, ["src/new.js", "README.md"]]]);
  assert.deepEqual([requests, writes, opened], [[], [], []]);
});

test("Commits can retry, page a long history and recover the previous diff after a failed comparison", async () => {
  const { render, session, settle, navigated } = comparisons();
  session.commits = async () => { throw new Error("Missing history"); };
  render().actions.get("sc-commits")();
  await settle();
  assert.ok(render().text.includes("Missing history"));
  const commits = Array.from({ length: 81 }, (_, i) => ({ sha: String(i).padStart(40, "0"), message: "Commit " + i }));
  session.commits = async () => commits;
  render().actions.get("sc-commits-retry")();
  await settle();
  assert.ok(!render().text.includes("Commit 80"));
  render().actions.get("sc-more-commits")();
  assert.ok(render().text.includes("Commit 80"));
  session.compare = async spec => {
    assert.equal(spec.sha, commits[80].sha);
    throw new Error("Finish draft first");
  };
  render().actions.get("sc-commit-" + commits[80].sha)();
  await settle();
  assert.ok(render().text.includes("Finish draft first"));
  render().actions.get("sc-diff")();
  assert.ok(render().actions.has(row("README.md")));
  assert.deepEqual(navigated, []);
});

test("Fast-forward in the same review replaces Changes rows and rejects the old callbacks", async () => {
  const { api, session, render, opened, calls, settle, control } = checkout();
  const old = render();
  control.reviewView(session).error = "stale revision";
  session.version = 1;
  session.files = [{ filename: "new-path.js", status: "added", additions: 5, deletions: 0 }];
  old.actions.get(row("README.md"))();
  old.actions.get("sc-review-refresh")();
  await settle();
  const fresh = render();
  assert.ok(fresh.actions.has(row("new-path.js")) && !fresh.actions.has(row("README.md")));
  assert.ok(!fresh.text.includes("stale revision"));
  assert.equal(api.session, session);
  assert.deepEqual(calls, []);
  assert.deepEqual(opened, []);
  fresh.actions.get(row("new-path.js"))();
  assert.equal(opened[0].diff.commit, session.id);
  assert.equal(opened[0].file, "new-path.js");
});

test("Worktree Changes refreshes the index on version change, preserving unsubmitted commit text", async () => {
  const { session, render, requests, settle, control, writes } = checkout();
  render().actions.get("sc-worktree")();
  await settle();
  control.active.input.set_value("Keep this draft");
  const old = render().actions.get("sc-/checkout-working-all");
  session.advancing = true;
  old();
  session.advancing = false;
  session.version = 1;
  old();
  render();
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(control.active.input.value(), "Keep this draft");
  assert.deepEqual(writes, []);
});

test("the worktree tab uses its own branch, editor, index and history without leaving the PR", async () => {
  const { render, opened, calls, api, settle, control, files, writes, requests, changes } = checkout();
  const pr = render();
  assert.ok(pr.text.includes("MR #17") && pr.text.includes("Worktree"));
  assert.ok(!pr.actions.has("sc-local") && !pr.text.includes("Commit"));
  pr.actions.get("sc-worktree")();
  await settle();
  assert.deepEqual(requests, [["/checkout", "server", "review/17"]]);
  assert.equal(api.active, true);
  assert.deepEqual(calls, []);
  const id = JSON.stringify(["/checkout", "working", "local.js"]);
  control.hover = id;
  const work = render();
  for (const label of ["Commit", "Graph", "History /checkout", "review/17"]) assert.ok(work.text.includes(label), label);
  assert.ok(!work.actions.has(row("README.md")));
  pr.actions.get(row("README.md"))();
  work.actions.get(id)();
  assert.deepEqual(opened, [{ root: "/checkout", on: "server", file: "local.js",
    diff: { kind: "working", entry: changes.working[0], commit: null, cwd: "/checkout",
      reviewBranch: "review/17", reviewId: "snapshot" } }]);
  work.actions.get("sc-" + id + "open")();
  assert.deepEqual(files, [{ root: "/checkout", file: "local.js", on: "server" }]);
  work.actions.get("sc-" + id + "stage")();
  await settle();
  work.actions.get("sc-" + id + "discard")();
  await settle();
  render().actions.get("yes-/checkout")();
  await settle();
  changes.staged = changes.working;
  changes.working = [];
  render().actions.get("sc-refresh")();
  await settle();
  render().actions.get("sc-/checkout-staged-all")();
  await settle();
  control.active.input.set_value("Fix implementation");
  render().actions.get("commit-/checkout")();
  await settle();
  assert.deepEqual(writes, [
    ["working", "/checkout", "server", "local.js"],
    ["discard", "/checkout", "local.js", "expected"],
    ["staged", "/checkout", "server", undefined],
    ["commit", "/checkout", "server", "review/17", "Fix implementation", false],
  ]);
  render().actions.get("sc-review")();
  assert.ok(render().actions.has(row("README.md")));
  assert.equal(api.active, true);
});

test("ordinary worktree files open Changes on the editable branch and explicit PR selection wins", async () => {
  const { render, session, settle, control, selectReviewChanges, requests, location } = checkout();
  const file = { root: "/checkout", file: "local.js", on: "server" };
  render(file);
  await settle();
  assert.ok(render(file).text.includes("Commit"));
  control.active.input.set_value("Unsubmitted");
  render(file).actions.get("sc-review")();
  assert.ok(!render(file).text.includes("Commit"));
  const other = { ...file, file: "other.js" };
  // The editor can still be reporting the original project's logical location.
  Object.assign(location, session.context);
  render(other);
  await settle();
  assert.ok(render(other).text.includes("Commit"));
  assert.equal(control.active.input.value(), "Unsubmitted");
  assert.deepEqual(requests.at(-1), ["/checkout", "server", "review/17"]);
  selectReviewChanges(session);
  assert.ok(render(other).actions.has(row("README.md")));
});

test("the editor's source location keeps both working and PR diff tabs in the physical review space", async () => {
  const { api, render, session, settle, control, globalThis, requests, writes } = checkout();
  const focus = { space: 4, pane: "editor" };
  const docs = {
    editor: { root: "/checkout", file: "app.js", on: "server" },
    comparison: { root: "/repo", file: "app.js", on: "server", diff: { kind: "review", commit: session.id, cwd: "/repo" } },
  };
  api.mode = space => space === focus.space ? session : null;
  const { sourceLocation } = functionsFrom(new URL("main.js", source), {
    View: class {}, globalThis, focused: () => focus, shared: key => key === "files-code.documents" ? docs : {},
  }, ["sourceLocation"]);
  control.location = sourceLocation;
  render(docs.editor);
  await settle();
  render(docs.editor).actions.get("sc-/checkout-working-all")();
  await settle();
  focus.pane = "comparison";
  const pr = render(docs.comparison);
  assert.ok(pr.actions.has(row("README.md")));
  pr.actions.get("sc-worktree")();
  await settle();
  assert.ok(render(docs.comparison).text.includes("Commit"));
  assert.equal(control.context.space, 4);
  assert.ok(requests.every(([root, on, branch]) => root === session.worktree && on === "server" && branch === session.branch));
  assert.deepEqual(writes, [["working", "/checkout", "server", undefined]]);
});

test("stale stage and commit callbacks cannot follow another space, session or checkout", async () => {
  const { render, session, location, api, control, settle, writes } = checkout();
  render().actions.get("sc-worktree")();
  await settle();
  control.active.input.set_value("Message");
  render().actions.get("commit-/checkout")();
  const snapshot = render(), original = control.active;
  const stale = () => {
    snapshot.actions.get("yes-/checkout")();
    snapshot.actions.get("sc-/checkout-working-all")();
    assert.equal(original.canWrite(), false);
  };
  location.space = "elsewhere";
  stale();
  location.space = 4;
  session.branch = "other";
  stale();
  session.branch = "review/17";
  api.session = { ...session };
  stale();
  api.session = session;
  snapshot.actions.get("sc-review")();
  stale();
  render().actions.get("sc-worktree")();
  await settle();
  stale();
  assert.deepEqual(writes, []);
});

test("a staged private file blocks Commit and shows a way to unstage it", async () => {
  const { render, settle, changes, control } = checkout();
  changes.privateStaged = true;
  changes.staged = [{ path: ".env", status: "A" }];
  render().actions.get("sc-worktree")();
  await settle();
  control.active.input.set_value("Message");
  const { text, actions } = render();
  assert.ok(text.some(line => line.includes("Unstage private")));
  assert.ok(!actions.has("commit-/checkout"));
  assert.ok(actions.has("sc-/checkout-staged-all"));
});

test("Changes renders a read-only review and passes only document metadata to the diff tab", async () => {
  const { render, calls, opened, tick, settle } = mount();
  tick();
  const { actions, tips, text } = render();
  for (const label of ["MR #17", "Fix paths", "team/lib", "topic → main", "2 files", "03.06 09:07", "+4", "−2", "R", "D"])
    assert.ok(text.includes(label), label);
  assert.ok(tips.includes("Renamed · old.js → src/new.js"));
  assert.ok(!text.includes("Commit") && !text.includes("Graph") && !actions.has("sc-refresh"));
  actions.get(row("src/new.js"))();
  assert.deepEqual(opened, [{ root: "/repo", on: "server", file: "src/new.js", diff: {
    kind: "review", commit: "snapshot", number: 17, prefix: "MR", entry: { path: "src/new.js", status: "R" }, cwd: "/repo",
  } }]);
  const current = render(opened[0]);
  assert.ok(current.backgrounds.has(row("src/new.js")));
  assert.ok(!current.tips.some(label => /Stage|Discard|Open File/.test(label)));
  assert.ok(!render({ ...opened[0], on: null }).backgrounds.has(row("src/new.js")));
  current.actions.get("sc-open-review")();
  await settle();
  assert.deepEqual(calls, ["open"]);
});

test("Changes reads published comment counts each render, keeping line stats and Git status in narrow rows", async () => {
  const { render, calls, session, control, settle } = checkout();
  const icon = "mods/files-code/comment.svg";
  control.width = 215;
  let index;
  Object.defineProperty(session, "comments", { get() { return index; } });
  const first = render();
  assert.ok(first.tips.includes("Fetch connected origins, refresh reviews and fast-forward clean PR worktrees"));
  assert.ok(!first.icons.includes(icon));
  const paths = [];
  index = { count(path) { paths.push(path); return path === "src/new.js" ? 12 : 0; } };
  const next = render();
  assert.deepEqual(paths, ["src/new.js", "README.md"]);
  assert.equal(next.icons.filter(path => path === icon).length, 1);
  assert.ok(next.tips.includes("12 published comments"));
  for (const label of ["12", "+4", "−2", "−1", "R", "D"]) assert.ok(next.text.includes(label), label);
  assert.ok(!next.text.includes("0"));
  assert.deepEqual(calls, []);
  index = { count: () => 1 };
  const changed = render();
  assert.equal(changed.icons.filter(path => path === icon).length, 2);
  assert.ok(changed.tips.includes("1 published comment") && !changed.tips.includes("12 published comments"));
  changed.actions.get("sc-worktree")();
  await settle();
  assert.ok(!render().icons.includes(icon));
});

test("Local and review modes preserve the local working tree and never mix their rows", async () => {
  const { render, calls, settle, opened, session } = mount();
  session.prefix = "PR";
  const review = render();
  assert.ok(review.text.includes("PR #17"));
  review.actions.get("sc-local")();
  review.actions.get(row("README.md"))();
  render();
  await settle();
  const local = render();
  assert.ok(local.text.includes("local.js") && local.text.includes("Commit"));
  assert.ok(!local.actions.has(row("README.md")) && !local.actions.has("sc-reviews"));
  local.actions.get("sc-review")();
  local.actions.get(JSON.stringify(["/repo", "working", "local.js"]))();
  const next = render();
  assert.ok(!next.text.includes("local.js"));
  next.actions.get(row("README.md"))();
  assert.deepEqual(opened.map(doc => doc.diff.entry.status), ["D"]);
  assert.deepEqual(calls, ["local"]);
});

test("paging long file lists is local and scoped to the selected review", () => {
  const { render, calls, session, api } = mount();
  session.files = Array.from({ length: 81 }, (_, i) => ({ filename: String(i), status: "added" }));
  const first = render();
  assert.ok(first.text.includes("81 files") && !first.actions.has(row("80")));
  first.actions.get("more-review/repo")();
  assert.ok(render().actions.has(row("80")));
  api.session = { ...session, id: "another" };
  assert.ok(!render().actions.has(row("80")));
  assert.deepEqual(calls, []);
});

test("Show more… opens the correct split diff for file 81 of a PR", () => {
  const { render, opened, session, api, globalThis, cx } = mount();
  session.prefix = "PR";
  session.files = Array.from({ length: 81 }, (_, i) => ({
    filename: "src/file" + (i + 1) + ".js", status: "modified",
    patch: "@@ -1 +1 @@\n-before " + (i + 1) + "\n+after " + (i + 1),
  }));
  api.get = id => id === session.id ? session : null;
  const last = "src/file81.js", first = render();
  assert.ok(first.text.includes("Show more…") && !first.actions.has(row(last)));
  first.actions.get("more-review/repo")();
  const expanded = render();
  assert.ok(!expanded.text.includes("Show more…"));
  expanded.actions.get(row(last))();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].file, last);
  assert.equal(opened[0].diff.entry.path, last);
  assert.ok(render(opened[0]).backgrounds.has(row(last)));

  const { SplitDiff } = functionsFrom(new URL("split-diff.js", source), {
    globalThis, VirtualListScrollHandle: { new: () => ({}) },
    TextareaState: { new: () => ({ on() {}, set_auto_grow() {} }) },
  }, ["SplitDiff"]);
  const diff = new SplitDiff(opened[0], assert.fail, cx);
  assert.equal(diff.error, null);
  const change = diff.data.rows.find(line => line.changed);
  assert.equal(change.left.value, "before 81");
  assert.equal(change.right.value, "after 81");
});

test("callbacks from another folder, machine, space or replaced snapshot do nothing", async () => {
  const { render, location, api, opened, session, calls, settle } = mount();
  const { actions } = render();
  function stale() {
    for (const id of [row("README.md"), "sc-local", "sc-open-review", "sc-review-refresh"]) actions.get(id)();
    assert.equal(api.active, true);
  }
  for (const key of ["cwd", "on", "space"]) {
    const saved = location[key];
    location[key] = "other";
    stale();
    location[key] = saved;
  }
  api.session = { ...session, id: "other" };
  stale();
  await settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(opened, []);
});

test("the picker is available only for a supported project without a recent review", () => {
  const { api, render, calls, location, globalThis } = mount();
  api.session = null;
  const picker = render().actions.get("sc-reviews");
  picker();
  location.on = null;
  picker();
  assert.deepEqual(calls, ["local", "picker"]);
  assert.ok(!render().actions.has("sc-reviews"));
  delete globalThis[registry];
  location.on = "server";
  assert.ok(!render().actions.has("sc-reviews"));
  assert.ok(render().actions.has("sc-refresh"));
});

test("manual refresh serializes requests and keeps the old snapshot usable on failure", async () => {
  const { render, calls, opened, session, settle, tick, api } = mount();
  session.refresh = async () => { calls.push("refresh"); throw new Error("Offline"); };
  const refresh = render().actions.get("sc-review-refresh");
  refresh(); refresh(); tick();
  assert.ok(!render().actions.has("sc-review-refresh"));
  await settle();
  assert.deepEqual(calls, ["refresh"]);
  const failed = render();
  assert.ok(failed.text.includes("Offline"));
  failed.actions.get(row("README.md"))();
  assert.equal(opened[0].diff.commit, session.id);
  session.refresh = async () => { api.session = { ...session, id: "next", files: [] }; };
  failed.actions.get("sc-review-refresh")();
  await settle();
  const next = render();
  assert.ok(next.text.includes("No changed files") && !next.text.includes("Offline"));
  assert.ok(!next.actions.has(row("README.md")));
});

test("Changes keeps a global refresh warning after the active worktree has advanced", async () => {
  const { render, session, settle } = checkout();
  let busy;
  session.refresh = async () => {
    session.version = 1;
    busy = !render().actions.has("sc-review-refresh");
    throw new Error("Other project offline");
  };
  render().actions.get("sc-review-refresh")();
  await settle();
  assert.ok(busy);
  const result = render();
  assert.ok(result.actions.has("sc-review-refresh"));
  assert.ok(result.text.includes("Other project offline"));
});
