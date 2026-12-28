import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom, view } from "./mod-view.mjs";

const mod = name => new URL("../packages/spaces/mods/spaces-sidebar/" + name, import.meta.url);

function sidebar(reviews) {
  const { cx, settle } = events();
  cx.stop_propagation = () => {};
  const store = {}, spaces = [], panes = [], calls = [], handlers = new Map(), texts = [], tips = new Map();
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, key) => (arg, cb) => {
      if (key === "id") id = arg;
      if (key === "when" && arg) cb(node);
      if (key === "on_click") handlers.set(id, arg);
      if (key === "child" && typeof arg === "string") texts.push(arg);
      if (key === "tooltip") tips.set(id, arg);
      if (key === "on_mouse_down" && arg === "right") handlers.set(id + "-right", cb);
      return node;
    } });
    return node;
  }
  const host = {
    [Symbol.for("herdr.git-reviews")]: reviews,
    shared: key => store[key], setShared: (key, value) => { store[key] = value; },
    spaces: () => spaces, panes: () => panes, machines: () => [{ name: null, layout: "ready" }, { name: "box", layout: "ready" }],
    names: { hidden: () => store.hidden, machine: name => name, space: name => store.hidden ? "Alias" : name,
      repo: name => name, branch: name => name }, stacks: { enabled: () => false, waiting: () => false },
    keys: () => [], formatShortcut: () => "", window: () => null, quickChoices: () => [],
    run: (command, args) => calls.push([command, { ...args }]),
    openOverlay: options => calls.push(structuredClone(options)),
    exec: async (cmd, args, { on = null }) => {
      calls.push({ cmd, on, args: [...args] });
      if (cmd === "sh") return { stdout: "/home/user" };
      // Another space appears while the folder's command is in flight.
      store["space.folders"].root.push("box/unrelated");
      return { stdout: JSON.stringify({ space: "created" }) };
    },
  };
  host.model = functionsFrom(mod("model.js"), { ...host }, [
    "CREATE", "load", "save", "folder", "folders", "foldersOn", "parentOf", "subfolders", "within", "machineOf",
    "setFolded", "moveSpace", "has", "prune", "folderOf", "admit",
  ]);
  const { rows, newSpace, openMenu } = functionsFrom(mod("menu.js"), { ...host }, ["rows", "newSpace", "openMenu"]);
  const panel = view(mod("main.js"), {
    ...host, newSpace, openMenu, checking: () => true, props: () => null, ScrollHandle: { new() {} },
    v_flex: element, h_flex: element, svg: element, div: element, folderMark: element, theme: () => ({}),
    home: () => "/home/user", RANK: {}, lettersOn: () => true, markFill() {}, EMOJI: /^🚀/, letterMark: element,
    opening: { waiting: () => false }, layout: () => ({}), layoutOptions: () => ({ machine_stats: false }),
    statsSide() {}, PALETTE: [], agents: () => [], marks() {}, agentSnapshot: () => ({}),
    under: () => false, UnderSpaces: class { tasks = { observe() {} }; },
  });
  panel.init({}, cx);
  panel.machines = [{ name: "box", state: "connected" }];
  const click = id => handlers.get(id)({}, cx);
  function choose(id, label) {
    click(id + "-right");
    const menu = calls.pop();
    assert.equal(menu.mod, "spaces-sidebar");
    rows(menu.props).find(row => row.label === label).act();
  }
  return { panel, store, spaces, panes, calls, texts, tips, click, choose, settle, render: () => panel.render(cx) };
}

test("the Spaces header and each machine's plus, empty row and context menu open the right picker", () => {
  const { render, click, choose, calls, spaces } = sidebar();
  render();
  const local = ["mod.open", { name: "space-new" }];
  const remote = { mod: "remote", kind: "dialog", width: 540, props: { machine: "box", there: true } };
  click("space-new");
  assert.deepEqual(calls.pop(), local);
  for (const [machine, picker] of [["local", local], ["box", remote]]) {
    click("machine-add-" + machine);
    click("machine-new-" + machine);
    choose("machine-" + machine, "New space");
    assert.deepEqual(calls.splice(0), [picker, picker, picker]);
  }
  spaces.push({ id: "box/active", machine: "box", active: true });
  click("space-new");
  choose("machine-local", "New space");
  choose("spaces-head", "New space");
  assert.deepEqual(calls, [local, local, remote]);
});

test("both folder actions unfold the folder and file only the space ID returned by Herdr", async () => {
  for (const action of ["plus", "menu"]) {
    const { store, panel, render, click, choose, calls, settle } = sidebar();
    store["space.folders"] = { root: [{ id: "work", on: "box", folded: true, spaces: [] }] };
    panel.hotFolder = "work";
    render();
    if (action === "plus") click("folder-new-work");
    else {
      choose("folder-work", "New space here");
      render();
    }
    await settle();
    assert.equal(calls[0].on, "box");
    assert.deepEqual(calls[1], {
      cmd: "herdr-app", on: null, args: ["do", "space.new", "--folder", "/home/user", "--machine", "box"],
    });
    const [folder, other] = store["space.folders"].root;
    assert.equal(other, "box/unrelated");
    assert.equal(folder.folded, false);
    assert.deepEqual([...folder.spaces], ["box/created"]);
  }
});

test("a nested folder's spaces precede its parent's in Herdr navigation, even when folded", () => {
  const { store, panel, spaces, calls } = sidebar();
  spaces.push({ id: "a" }, { id: "b" });
  store["space.folders"] = { root: [
    { id: "work", on: null, folded: true, spaces: ["a"] },
    { id: "child", on: null, spaces: ["b"] },
  ] };
  store["space.folders.parents"] = { child: "work" };
  panel.arrange();
  assert.deepEqual([...panel.drawnOrder], ["b", "a"]);
  assert.deepEqual(calls, [["space.move", { id: "b", index: 1 }]]);
});

test("a review stays under its source space across file tabs, shell directory changes and folded folders", () => {
  const session = { context: { space: "project", on: null }, worktree: "/trees/123" };
  const reviews = { mode: id => id === "review" ? session : null };
  const { panel, store, spaces, panes, texts, tips } = sidebar(reviews);
  const title = "PR #128 · feature/retry · afadedba";
  spaces.push({ id: "first", name: "First", folder: "/project" },
    { id: "project", name: "Project", folder: "/project" },
    { id: "ordinary", name: "Other worktree", folder: "/other" },
    { id: "review", name: title, folder: session.worktree, active: true, tabs: [{ id: "term" }, { id: "file" }] });
  panes.push({ tab: "file", mod: "files-code" }, { tab: "term", cwd: "/outside" });
  store["space.folders"] = { root: ["first", { id: "team", on: null, folded: true, spaces: [] },
    { id: "inner", on: null, folded: true, spaces: ["project"] }, "ordinary"] };
  store["space.folders.parents"] = { inner: "team" };
  panel.folded.add(null);
  panel.due(Date.now(), spaces, panes);
  assert.deepEqual(JSON.parse(panel.at.review), [null, "/trees/123"]);
  for (const s of spaces) {
    const linked = s.id === "ordinary" || s.id === "review";
    panel.git[panel.at[s.id]] = { name: "Project", repo: "repo", top: s.folder, linked, branch: linked ? "(detached)" : "main" };
  }
  const [first, outer] = panel.arrange();
  assert.deepEqual(Array.from(first.kids, r => r.w.id), ["ordinary"]);
  assert.deepEqual([...panel.drawnOrder], ["first", "ordinary", "project", "review"]);
  assert.equal(panel.folded.has(null), false);
  assert.equal(outer.f.folded, false);
  assert.equal(outer.subs[0].f.folded, false);
  const source = outer.subs[0].members[0];
  assert.equal(source.r.w.id, "project");
  assert.deepEqual(Array.from(source.kids, r => r.w.id), ["review"]);
  assert.deepEqual([...outer.subs[0].f.spaces], ["project", "review"]);
  panel.activity = new Map();
  const draw = row => panel.row({ ...row, tree: "└─" }, {}, { node: "project" });
  draw(source.kids[0]);
  assert.deepEqual(texts, [title]);
  assert.equal(tips.get("review-review"), title);
  texts.length = 0;
  store.hidden = true;
  draw(source.kids[0]);
  assert.deepEqual(texts, ["Alias"]);
  assert.equal(tips.get("review-review"), "Alias");
  store.hidden = false;
  draw(first.kids[0]);
  assert.ok(texts.includes("(detached)"));
  // Reopening an existing review can supply only the saved space link.
  reviews.spaceInfo = reviews.mode;
  delete reviews.mode;
  panes[1].cwd = "/elsewhere";
  panel.command("fold-all");
  const [, folded] = panel.arrange();
  assert.equal(folded.f.folded, true);
  assert.equal(folded.subs[0].members[0].kids[0].g.top, session.worktree);
});

test("review spaces stay on their own machine and ordinary spaces keep following the shell", () => {
  const session = { context: { space: "local", on: "box" }, worktree: "/review" };
  const { panel, spaces, panes, store } = sidebar({ spaceInfo: id => id === "box/review" ? session : null });
  spaces.push({ id: "local", name: "Project", folder: "/local", tabs: [{ id: "shell" }] },
    { id: "box/review", machine: "box", name: "MR #5 · feat · 12345678", folder: "/review", active: true });
  store["space.folders"] = { root: ["local", "box/review"] };
  panes.push({ tab: "shell", cwd: "/current" });
  panel.folded.add("box");
  panel.noGit(spaces, panes);
  const [local, remote] = panel.arrange();
  assert.equal(local.kids.length, 0);
  assert.equal(remote.r.w.id, "box/review");
  assert.equal(panel.folded.has("box"), false);
  assert.deepEqual(JSON.parse(panel.at.local), [null, "/current"]);
  assert.deepEqual(JSON.parse(panel.at["box/review"]), ["box", "/review"]);
});

test("Compose counts a completed dependency only when the setup service exited successfully", () => {
  const { readComposeContainers, composeState } = functionsFrom(mod("stacks.js"), {}, ["readComposeContainers", "composeState"]);
  function state(status, dependsOn) {
    const web = { project: "site", service: "web", dependsOn, state: "running", status: "Up" };
    const setup = { project: "site", service: "setup", dependsOn: "", state: "exited", status };
    const containers = readComposeContainers(JSON.stringify(web) + "\n" + JSON.stringify(setup));
    return composeState("exited(1), running(1)", containers.get("site"));
  }
  const dependency = "setup:service_completed_successfully:false";
  assert.equal(state("Exited (0)", dependency), "running");
  assert.equal(state("Exited (1)", dependency), "partial");
  assert.equal(state("Exited (0)", ""), "partial");
});
