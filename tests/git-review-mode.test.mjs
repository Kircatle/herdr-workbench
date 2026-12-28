import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const source = new URL("../packages/gitverse/mods/gitverse/review-mode.js", import.meta.url);
const { revision } = functionsFrom(new URL("review.js", source), {}, ["revision"]);
const { validBranchName } = functionsFrom(new URL("branches.js", source), {}, ["validBranchName"]);

function fixture() {
  const { cx, settle } = events();
  const sessions = new Map(), states = new Map(), data = new Map(), commands = [], jobs = [], opened = [];
  const spaces = [
    { id: 1, active: true, folder: "/app", tabs: [{ id: "original" }] },
    { id: 2, machine: "build", folder: "/app", tabs: [{ id: "other" }] },
  ];
  const focus = { space: 1, tab: "original", pane: "editor" };
  const panes = [{ pane: "editor", tab: "original" }];
  const panel = { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files" }] };
  const center = { id: "work-center", active: "main" };
  function select(space) {
    focus.space = space;
    for (const item of spaces) item.active = item.id === space;
    focus.tab = spaces.find(s => s.active)?.tabs[0]?.id;
    focus.pane = panes.find(p => p.tab === focus.tab)?.pane;
  }
  const host = {
    focused: () => focus, layout: () => ({ children: [panel, center] }), panes: () => panes,
    // A Herdr read returns a snapshot. space.new must not change a prior snapshot.
    spaces: () => structuredClone(spaces), shared: key => structuredClone(data.get(key)),
    setShared: (key, value) => data.set(key, structuredClone(value)),
    run(name, args) {
      commands.push([name, structuredClone(args)]);
      if (name === "space.select") {
        if (host.defer) host.defer(args.id);
        else select(args.id);
      }
      if (name === "space.new") {
        const id = spaces.length + 1;
        spaces.push({ id, name: args.name, machine: args.machine || null, folder: args.folder + "/",
          tabs: [{ id: "terminal-" + id }] });
      }
    },
    openOverlay(options) { commands.push(["open", structuredClone(options)]); },
    notify(options) { commands.push(["notify", structuredClone(options)]); },
    prepareWorktree(context, repo, pr, { copyEnv, existingPath }) {
      return new Promise((resolve, reject) => jobs.push({ context, repo, pr, copyEnv, existingPath, reject,
        resolve: (path, env = "missing", warning) => resolve({ path, env, warning }) }));
    },
  };
  Object.assign(host, functionsFrom(new URL("review-restore.js", source), {
    shared: host.shared, revision, validBranchName, cachedOrigin: () => ({
      remotes: ["origin", "upstream"].map(remote => ({ remote, parts: ["team", "app"], host: "example.org", scheme: "ssh" })),
    }),
  }, ["reviewRecord", "validRecord"]));
  const { ReviewMode } = functionsFrom(source, host, ["ReviewMode"]);
  const restart = resume => new ReviewMode(id => sessions.get(id), resume);
  const mode = restart();
  const { Rail } = functionsFrom(new URL("rail.js", source), {
    ...host, checking: () => false, watchReviewCache() {}, projectContext: () => null, cachedOrigin: () => null, div: () => ({}),
  }, ["Rail"]);
  const rail = new Rail({ spawn() {} });
  rail.reviews = mode;
  const drain = () => rail.render(cx);
  function deferSelection() {
    // Herdr applies space.select on a later turn. No editor tab may be
    // opened by the previous space's callback while the command is queued.
    let target;
    host.defer = id => { target = id; };
    cx.sleep = async () => {
      if (target != null) select(target);
      target = undefined;
    };
  }
  function reopen(session) {
    mode.enter(session, states.get(session.id), () => mode.leave(session), () => opened.push([session.id, focus.space]));
  }
  function enter(number = 7, on = null, remote = "origin") {
    const context = { space: mode.mode(focus.space)?.context.space ?? focus.space, cwd: "/app", on };
    const session = { id: "session-" + number, prefix: "PR", number, context,
      head: "feature/" + number, base: "main", repo: "team/app", updatedAt: 12345 };
    const state = { repo: { remote, owner: "team", repo: "app", profile: { kind: "github", site: "https://example.org" } },
      pr: { number, head: { ref: session.head, sha: "abcdef01".repeat(5) }, base: { ref: "main", sha: "a".repeat(40) } } };
    sessions.set(session.id, session);
    states.set(session.id, state);
    reopen(session);
    return session;
  }
  return { mode, enter, reopen, select, drain, settle, jobs, commands, panel, center, focus, panes, data, spaces,
    opened, deferSelection, cx, restart, sessions, states };
}

test("Copy once is scoped to the current revision and .env dialogs only receive an opaque ID", async () => {
  const { enter, drain, settle, jobs, commands } = fixture();
  const first = enter();
  drain();
  assert.equal(jobs[0].copyEnv, false);
  jobs[0].resolve("/review", "available");
  await settle();
  first.openEnv();
  assert.deepEqual(commands.at(-1)[1].props, { reviewEnv: first.id });
  first.configureEnv("once");
  drain();
  assert.equal(jobs[1].copyEnv, true);
  assert.equal(jobs[1].existingPath, "/review");
  jobs[1].resolve("/review", "ready");
  await settle();
  assert.equal(first.env, "ready");
  assert.equal(first.headSha, jobs[1].pr.head.sha);
  enter(8);
  first.configureEnv("settings");
  assert.equal(commands.filter(([name]) => name === "open").length, 1);
  drain();
  assert.equal(jobs[2].copyEnv, false);
  jobs[2].resolve("/review2", "missing");
  await settle();
});

test("Worktree settings open globally without copying .env or applying a legacy per-project preference", async () => {
  const { enter, drain, settle, jobs, data, commands } = fixture();
  const legacy = JSON.stringify([null, "/app", "github", "https://example.org", "team", "app", "origin"]);
  data.set("git-reviews.env-projects", [legacy]);
  const session = enter();
  drain();
  assert.equal(jobs[0].copyEnv, false);
  assert.equal(jobs[0].existingPath, undefined);
  jobs[0].resolve("/review", "missing");
  await settle();
  commands.length = 0;
  session.configureEnv("settings");
  drain();
  assert.deepEqual(commands, [["open", { mod: "worktree-code", kind: "dialog", width: 520, height: 560,
    props: { settings: true } }]]);
  assert.equal(jobs.length, 1);
  assert.deepEqual(data.get("git-reviews.env-projects"), [legacy]);
  session.configureEnv("retry");
  session.configureEnv("settings");
  drain();
  assert.equal(commands.length, 1);
  assert.equal(jobs[1].copyEnv, false);
  assert.equal(jobs[1].existingPath, "/review");
  jobs[1].resolve("/review", "available");
  await settle();
  assert.equal(session.env, "available");
});

test("A setup warning leaves the checkout usable and a later successful check is silent", async () => {
  const { enter, mode, drain, settle, jobs, commands, opened } = fixture();
  const session = enter();
  drain();
  jobs[0].resolve("/review", "available", "Could not finish setup.");
  await settle();
  assert.equal(session.worktree, "/review");
  assert.equal(session.worktreeError, null);
  assert.equal(mode.mode(3), session);
  assert.deepEqual(opened, [[session.id, 3]]);
  session.configureEnv("once");
  drain();
  assert.equal(jobs[1].copyEnv, true);
  jobs[1].resolve("/review", "ready");
  await settle();
  assert.equal(session.env, "ready");
  assert.deepEqual(commands.filter(([name]) => name === "notify"), [
    ["notify", { title: "Worktree setup · PR #7", body: "Could not finish setup.", level: "warning" }],
  ]);
});

test("The rail prepares once, coalesces pending terminal clicks and rechecks an existing worktree before launch", async () => {
  const { enter, mode, drain, settle, jobs, commands, data, opened } = fixture();
  const session = enter();
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.opening.get(1).session, session);
  assert.equal(session.preparing, true);
  assert.equal(session.shortSha, "abcdef01");
  assert.equal(jobs.length, 0);
  drain(); drain();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].context, session.context);
  assert.equal(jobs[0].repo.remote, "origin");
  assert.equal(jobs[0].pr.number, 7);
  session.terminal(); session.terminal(); drain();
  assert.equal(jobs.length, 1);
  assert.deepEqual(commands, []);
  jobs[0].resolve("/work/pr7");
  await settle();
  assert.equal(session.preparing, false);
  assert.equal(session.worktree, "/work/pr7");
  assert.ok(data.get("git-reviews.changed") >= 2);
  assert.deepEqual(commands, [
    ["space.new", { name: "PR #7 · feature/7 · abcdef01", tab: "PR #7 · abcdef01",
      machine: "", folder: "/work/pr7", focus: false }],
    ["space.select", { id: 3 }],
  ]);
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.mode(3), session);
  assert.equal(mode.opening.size, 0);
  assert.deepEqual(opened, [[session.id, 3]]);
  assert.equal(mode.spaceInfo(3).context.space, 1);
  assert.equal(data.get("git-reviews.spaces")[0].spaceId, 3);
  assert.ok(mode.isReviewFolder("/work/pr7/src", null));
  assert.ok(!mode.isReviewFolder("/work/pr70", null) && !mode.isReviewFolder("/work/pr7", "build"));
  session.terminal(); session.terminal();
  drain();
  assert.equal(commands.length, 2);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].existingPath, "/work/pr7");
  jobs[1].resolve("/work/pr7");
  await settle();
  assert.deepEqual(commands.slice(2), [["tab.new", { space: 3, folder: "/work/pr7", name: "PR #7 · abcdef01" }]]);
});

test("Exit during initial preparation cancels queued launches without changing local panels", async () => {
  const { enter, mode, drain, settle, jobs, commands, focus, panel, center } = fixture();
  const session = enter();
  drain();
  session.terminal();
  focus.pane = "diff";
  panel.hidden = false;
  panel.children[0].active = "changes";
  center.active = "review";
  session.exit();
  jobs[0].resolve("/late", "missing", "Obsolete warning");
  await settle();
  assert.equal(mode.mode(1), undefined);
  assert.equal(session.worktree, null);
  assert.equal(mode.opening.size, 0);
  assert.deepEqual(commands, []);
  const another = enter(9);
  another.terminal();
  mode.leave(another);
  drain();
  assert.equal(jobs.length, 1);
  assert.deepEqual(commands, []);
});

test("Switching PRs discards the old launch and falls back to the original tab when its pane closed", async () => {
  const { enter, mode, drain, settle, jobs, commands, focus, panes, panel } = fixture();
  panel.hidden = false;
  const old = enter();
  old.terminal(); drain();
  focus.tab = "review";
  focus.pane = "review-pane";
  panel.children[0].active = "changes";
  const next = enter(8);
  drain();
  old.exit(); old.terminal();
  jobs[1].resolve("/next");
  jobs[0].resolve("/old");
  await settle();
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.mode(3), next);
  assert.equal(next.worktree, "/next");
  assert.equal(old.worktree, null);
  assert.deepEqual(commands.map(([cmd]) => cmd), ["space.new", "space.select"]);
  panes.length = 0;
  next.exit();
  assert.deepEqual(commands.slice(2), [
    ["space.select", { id: 1 }],
    ["tab.select", { id: "original" }],
    ["layout.select", { stack: "work-center", child: "main" }],
    ["layout.select", { stack: "panel-body", child: "files" }],
    ["layout.show", { id: "panel" }],
  ]);
});

test("PR to PR to Local preserves both review spaces and restores the original project view", async () => {
  const { enter, mode, drain, settle, jobs, opened, commands, panel, center, focus, spaces } = fixture();
  const first = enter();
  drain();
  jobs[0].resolve("/review/7", "available");
  await settle();
  assert.equal(focus.space, 3);
  panel.hidden = false;
  panel.children[0].active = "changes";
  center.active = "review";
  const next = enter(8);
  assert.equal(next.context.space, 1);
  assert.equal(mode.mode(3), first);
  assert.equal(mode.opening.get(3).session, next);
  drain();
  jobs[1].resolve("/review/8");
  await settle();
  assert.equal(focus.space, 4);
  assert.deepEqual(opened, [[first.id, 3], [next.id, 4]]);
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.mode(3), first);
  assert.equal(mode.mode(4), next);
  assert.equal(mode.spaceInfo(4).context.space, 1);
  commands.length = 0;
  first.openEnv(); first.terminal(); first.exit();
  next.terminal();
  drain();
  assert.deepEqual(commands, []);
  assert.equal(jobs.length, 3);
  next.exit();
  jobs[2].resolve("/review/8");
  await settle();
  assert.deepEqual(commands, [
    ["space.select", { id: 1 }],
    ["pane.focus", { pane: "editor" }],
    ["layout.select", { stack: "work-center", child: "main" }],
    ["layout.select", { stack: "panel-body", child: "files" }],
    ["layout.hide", { id: "panel" }],
  ]);
  assert.equal(focus.space, 1);
  assert.equal(spaces.length, 4);
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.mode(3), first);
  assert.equal(mode.mode(4), next);
});

test("Reopening the same PR in the picker selects its space before opening files and never duplicates it", async () => {
  const { enter, reopen, deferSelection, select, drain, settle, jobs, mode, commands, opened, spaces } = fixture();
  deferSelection();
  const first = enter();
  drain();
  reopen(first); // A second click while Git is still preparing the worktree.
  drain();
  assert.equal(jobs.length, 1);
  jobs[0].resolve("/review/7");
  await settle();
  reopen(first); // Same request, same space.
  select(1);
  reopen(first); // Returning from Local.
  drain();
  await settle();
  assert.deepEqual(opened, [[first.id, 3], [first.id, 3], [first.id, 3]]);
  assert.equal(jobs.length, 1);
  assert.equal(spaces.length, 3);
  assert.deepEqual(commands.map(([name]) => name), ["space.new", "space.select", "space.select"]);
  assert.equal(mode.opening.size, 0);
  assert.equal(mode.mode(1), undefined);
});

test("Exiting and immediately reopening cancels a queued or running terminal request without blocking future launches", async () => {
  for (const running of [false, true]) {
    const { enter, reopen, drain, settle, jobs, commands, opened } = fixture();
    const session = enter();
    drain();
    jobs[0].resolve("/review/7");
    await settle();
    session.terminal();
    if (running) drain();
    session.exit();
    reopen(session);
    drain();
    if (running) jobs[1].resolve("/review/7");
    await settle();
    assert.equal(jobs.length, running ? 2 : 1);
    assert.equal(session.preparing, false);
    assert.deepEqual(opened, [[session.id, 3], [session.id, 3]]);
    assert.ok(!commands.some(([name]) => name === "tab.new"));
    const count = jobs.length;
    session.terminal();
    drain();
    assert.equal(jobs.length, count + 1);
    jobs[count].resolve("/review/7");
    await settle();
    assert.deepEqual(commands.at(-1), ["tab.new", { space: 3, folder: "/review/7", name: "PR #7 · abcdef01" }]);
  }
});

test("A requested .env copy survives exit and immediate reopen without launching a stale terminal", async () => {
  const { enter, reopen, drain, settle, jobs, commands, opened } = fixture();
  const session = enter();
  drain();
  jobs[0].resolve("/review/7", "available");
  await settle();
  session.configureEnv("once");
  session.terminal();
  session.exit();
  reopen(session);
  drain();
  assert.equal(jobs[1]?.copyEnv, true);
  assert.equal(jobs[1].existingPath, "/review/7");
  jobs[1].resolve("/review/7", "ready");
  await settle();
  assert.equal(session.env, "ready");
  assert.equal(session.preparing, false);
  assert.deepEqual(opened, [[session.id, 3], [session.id, 3]]);
  assert.ok(!commands.some(([name]) => name === "tab.new"));
});

test("A background selection during space creation never opens the diff in an unrelated space", async () => {
  const { enter, deferSelection, select, cx, drain, settle, jobs, opened, mode, focus } = fixture();
  deferSelection();
  cx.sleep = async () => select(2);
  const first = enter();
  drain();
  jobs[0].resolve("/review/7");
  await settle();
  assert.equal(focus.space, 2);
  assert.equal(mode.mode(2), undefined);
  assert.equal(mode.mode(3), first);
  assert.equal(mode.opening.size, 0);
  assert.deepEqual(opened, []);
});

test("Fallback from a PR waits for the original space before opening a patch-only review", async () => {
  for (const remote of [null, "origin"]) {
    const { enter, deferSelection, mode, drain, settle, jobs, opened, focus } = fixture();
    const first = enter();
    drain();
    jobs[0].resolve("/review/7");
    await settle();
    deferSelection();
    const next = enter(8, null, remote);
    if (remote) {
      drain();
      jobs[1].reject(new Error("Missing commit"));
      await settle();
    }
    drain();
    await settle();
    assert.equal(focus.space, 1);
    assert.deepEqual(opened, [[first.id, 3], [next.id, 1]]);
    assert.equal(mode.mode(3), first);
    assert.equal(mode.mode(1), next);
    assert.equal(mode.opening.size, 0);
    next.exit();
    assert.equal(mode.mode(1), undefined);
  }
});

test("After restart the original revision reuses the saved space and changed revisions get a new identity", async () => {
  const { enter, select, drain, settle, jobs, restart, sessions, states, spaces, commands, cx, focus } = fixture();
  const first = enter();
  drain();
  jobs[0].resolve("/review/7");
  await settle();
  select(1);
  sessions.clear();
  const restored = restart();
  const state = states.get(first.id);
  const candidate = { ...first, id: "another-id" };
  assert.equal(restored.savedId(candidate, state), first.id);
  assert.equal(restored.savedId(candidate, { ...state, pr: { ...state.pr, head: { ...state.pr.head, sha: "d".repeat(40) } } }), undefined);
  assert.equal(restored.mode(1), undefined);
  assert.match(restored.mode(3).worktreeError, /Restoring/);
  assert.ok(restored.isReviewFolder("/review/7/src", null));
  const session = { ...candidate, id: first.id };
  sessions.set(session.id, session);
  const opened = [];
  restored.enter(session, state, () => restored.leave(session), () => opened.push(focus.space));
  restored.drain(cx);
  jobs[1].resolve("/review/7");
  await settle();
  assert.equal(restored.mode(3), session);
  assert.deepEqual(opened, [3]);
  assert.equal(spaces.length, 3);
  assert.equal(commands.filter(([name]) => name === "space.new").length, 1);
});

test("After restart the rail resumes a matching review once and disallows a stale space binding", async () => {
  const { enter, drain, settle, jobs, restart, sessions, states, spaces, commands, cx } = fixture();
  const first = enter();
  drain();
  jobs[0].resolve("/review/7");
  await settle();
  commands.length = 0;
  sessions.clear();
  let count = 0;
  const restored = restart(async (row, valid) => {
    assert.ok(valid());
    count++;
    const session = { ...first, context: row.context };
    sessions.set(row.id, session);
    return { session, state: states.get(row.id), env: "available" };
  });
  restored.drain(cx); restored.drain(cx);
  await settle();
  assert.equal(count, 1);
  assert.equal(restored.mode(3).env, "available");
  assert.equal(restored.mode(3).worktree, "/review/7");
  assert.equal(restored.mode(3).context.space, 1);
  assert.deepEqual(commands, []);
  spaces[2].folder = "/different";
  restored.drain(cx);
  await settle();
  assert.equal(restored.mode(3), undefined);
  assert.equal(count, 1);
});

test("A failed checkout can retry from Terminal and a manual repository cannot launch a shell", async () => {
  const { enter, drain, settle, jobs, commands, mode, opened } = fixture();
  const session = enter();
  session.terminal(); drain();
  jobs[0].reject(new Error("Refresh"));
  await settle();
  assert.equal(session.worktreeError, "Refresh");
  assert.equal(session.preparing, false);
  assert.deepEqual(commands, []);
  assert.equal(mode.mode(1), session);
  assert.deepEqual(opened, [[session.id, 1]]);
  session.terminal(); drain();
  assert.equal(session.worktreeError, null);
  jobs[1].resolve("/retry");
  await settle();
  assert.equal(commands[0][1].folder, "/retry");
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.mode(3), session);
  assert.deepEqual(opened.at(-1), [session.id, 3]);
  const manual = enter(9, null, null);
  drain();
  await settle();
  assert.equal(manual.terminal, null);
  assert.match(manual.worktreeError, /matching project/);
  assert.equal(jobs.length, 2);
});

test("Independent spaces never launch a pending terminal in a background review", async () => {
  const { enter, mode, select, drain, settle, jobs, commands } = fixture();
  const first = enter();
  first.terminal();
  select(2);
  const second = enter(8, "build");
  second.terminal(); drain();
  jobs[0].resolve("/local");
  jobs[1].resolve("/remote");
  await settle();
  assert.equal(mode.mode(1), undefined);
  assert.equal(mode.mode(2), undefined);
  assert.equal(mode.mode(3), second);
  assert.equal(mode.opening.size, 0);
  assert.ok(mode.isReviewFolder("/remote/src", "build"));
  first.exit();
  mode.leave(first);
  assert.deepEqual(commands, [
    ["space.new", { name: "PR #8 · feature/8 · abcdef01", tab: "PR #8 · abcdef01",
      machine: "build", folder: "/remote", focus: false }],
    ["space.select", { id: 3 }],
  ]);
});

test("A local stand-in creates one remote space, reuses it for terminals and returns to the original project", async () => {
  const { enter, mode, drain, settle, jobs, commands, focus } = fixture();
  const session = enter(7, "build");
  session.terminal(); drain();
  jobs[0].resolve("/srv/pr7");
  await settle();
  const name = "PR #7 · abcdef01";
  assert.deepEqual(commands, [
    ["space.new", { name: "PR #7 · feature/7 · abcdef01", tab: name, machine: "build", folder: "/srv/pr7", focus: false }],
    ["space.select", { id: 3 }],
  ]);
  assert.equal(mode.mode(3), session);
  session.terminal(); drain();
  jobs[1].resolve("/srv/pr7");
  await settle();
  assert.deepEqual(commands.slice(2), [
    ["tab.new", { space: 3, folder: "/srv/pr7", name }],
  ]);
  session.exit();
  assert.deepEqual(commands[3], ["space.select", { id: 1 }]);
  assert.deepEqual(commands[4], ["pane.focus", { pane: "editor" }]);
  assert.equal(focus.space, 1);
  assert.equal(mode.mode(3), session);
});
