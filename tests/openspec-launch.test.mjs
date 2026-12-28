import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/editor/mods/openspec-reader/launch.js", import.meta.url);
const { launchTarget, defaultMode, initialTask } = functionsFrom(mod, {}, ["launchTarget", "defaultMode", "initialTask"]);

const mappings = { "/local/app": { machine: "build", root: "/srv/app" } };
const local = { id: "work", machine: null, folder: "/local/app" };

test("OpenSpec launches on the space's own machine from the scanned project root", () => {
  for (const machine of [null, "build"]) {
    const space = { id: "demo", machine, folder: "/project/src" };
    assert.deepEqual({ ...launchTarget(space, machine, "/project", {}) }, {
      space: "demo", on: machine, folder: "/project", machine, root: "/project",
    });
  }
});

test("OpenSpec starts a local agent in the stand-in folder for the matching remote project", () => {
  for (const folder of ["/local/app", "/local/app/subdir"]) {
    assert.deepEqual({ ...launchTarget({ ...local, folder }, "build", "/srv/app", mappings) }, {
      space: "work", on: null, folder: "/local/app", machine: "build", root: "/srv/app",
    });
  }
});

test("OpenSpec declines missing targets and cross-machine launches without a matching stand-in", () => {
  assert.equal(launchTarget(null, null, "/project", {}), null);
  assert.equal(launchTarget(local, null, "", {}), null);
  assert.equal(launchTarget(local, "build", "/srv/app", {}), null);
  assert.equal(launchTarget(local, "other", "/srv/app", mappings), null);
  assert.equal(launchTarget(local, "build", "/srv/app/subdir", mappings), null);
  assert.equal(launchTarget({ ...local, folder: "/local/apple" }, "build", "/srv/app", mappings), null);
  assert.equal(launchTarget({ ...local, machine: "other" }, "build", "/srv/app", mappings), null);
});

test("OpenSpec suggests an action from progress only for active changes", () => {
  assert.equal(defaultMode({ kind: "active", done: 0, total: 0 }), "explore");
  assert.equal(defaultMode({ kind: "active", done: 0, total: 2 }), "implement");
  assert.equal(defaultMode({ kind: "active", done: 1, total: 2 }), "implement");
  assert.equal(defaultMode({ kind: "active", done: 2, total: 2 }), "verify");
  assert.equal(defaultMode({ kind: "archived", done: 2, total: 2 }), null);
  assert.equal(defaultMode({ kind: "spec", done: 0, total: 0 }), null);
});

test("the agent's first task identifies the selected change and OpenSpec skill", () => {
  const target = { space: "work", on: null, folder: "/project", machine: null, root: "/project" };
  for (const [mode, skill] of [
    ["implement", "openspec-apply-change"],
    ["explore", "openspec-explore"],
    ["verify", "openspec-verify-change"],
  ]) {
    const prompt = initialTask(target, "add-saved-routes", mode);
    assert.ok(prompt.includes("add-saved-routes"), mode);
    assert.ok(prompt.includes(skill), mode);
    assert.match(prompt, /main language of the spec text in the specs\//, mode);
    assert.match(prompt, /proposal\.md, then tasks\.md/, mode);
    assert.match(prompt, /that language for all replies, questions, progress updates and the final report/, mode);
  }
});

test("the task for a local stand-in identifies the remote machine, project and hc", () => {
  const target = { space: "work", on: null, folder: "/local/app", machine: "build-vm", root: "/srv/app" };
  const prompt = initialTask(target, "add-saved-routes", "implement");
  for (const part of ["add-saved-routes", "openspec-apply-change", "hc", target.machine, target.root])
    assert.ok(prompt.includes(part), part);
});

const logic = functionsFrom(mod, {}, ["launchTarget", "initialTask", "defaultMode", "MODES", "linkableAgents", "linkKey", "launchedPane"]);
function fixture() {
  const space = { ...local, active: true, tabs: [{ id: "t0", name: "add-routes · OpenSpec" }] };
  const programs = [
    { key: "unavailable", installed: false, run: ["missing"] },
    { key: "demo", installed: true, run: ["demo", "--interactive"] },
  ];
  const calls = [], checks = [], jobs = [], store = new Map();
  const pane = { pane: "p0", tab: "t0", terminal: "term", cwd: "/project/src", status: "working" };
  const panes = [pane];
  const reader = {
    machine: null, data: { root: "/project" }, visible: true,
    item: { kind: "active", name: "add-routes", total: 3, done: 1 },
    inProject() { return this.visible; },
    selected() { return this.item; },
    currentDoc() { return this.doc; },
    dismiss() { this.visible = false; },
  };
  const cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); }, async sleep() {} };
  const host = {
    ...logic,
    TextareaState: { new: () => ({ set_auto_grow() {}, on() {}, blur() {}, value() { return this.text; }, set_value(t) { this.text = t; } }) },
    shared: () => mappings, spaces: () => [space], panes: () => panes,
    agents: () => panes.map(p => ({ pane: p.pane, address: p.terminal, space: space.id })),
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) },
    knownAgents: async ({ on }) => { checks.push(on); return programs; },
    run: (name, args) => {
      calls.push([name, args]);
      if (name === "tab.new") {
        space.tabs.push({ id: "t1", name: args.name });
        panes.push({ ...pane, tab: "t1", pane: "new", terminal: "term2" });
      }
    },
    exec: async (cmd, args, options) => { checks.push([cmd, args.at(-1), options.on, options.cwd]); return { code: 0 }; },
  };
  const { AgentLauncher } = functionsFrom(new URL("./launcher.js", mod), host, ["AgentLauncher"]);
  const launcher = new AgentLauncher(reader);
  const flush = async () => { while (jobs.length) await jobs.shift(); };
  return { launcher, reader, space, calls, checks, store, cx, host, panes, flush };
}

test("all modes follow the spec selected when the agent preview opened", async () => {
  const { reader, launcher, cx, flush } = fixture();
  reader.doc = { id: "specs/routes/spec.md", delta: true };
  launcher.prepare(cx);
  await flush();
  reader.doc = { id: "tasks" };
  for (const mode of ["explore", "verify", "implement"]) {
    launcher.setMode(launcher.form, mode);
    assert.match(launcher.prompt.value(), /language of the spec text in "specs\/routes\/spec\.md"/);
  }
});

test("preview keeps drafts per mode and starts just one named tab with the edited task", async () => {
  const { launcher, reader, cx, flush, calls, checks, store, space, panes } = fixture();
  launcher.prepare(cx);
  await flush();
  const f = launcher.form;
  assert.equal(f.choice.key, "demo");
  assert.equal(f.mode, "implement");
  const edited = "Review a 'quoted' test\nCheck remaining tasks";
  launcher.prompt.set_value(edited);
  launcher.setMode(f, "verify");
  assert.match(launcher.prompt.value(), /openspec-verify-change/);
  launcher.setMode(f, "implement");
  assert.equal(launcher.prompt.value(), edited);
  assert.deepEqual(calls, []);
  launcher.start(cx);
  launcher.start(cx);
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "tab.new");
  assert.deepEqual({ ...calls[0][1] }, {
    space: "work", folder: "/project", name: "add-routes · OpenSpec", focus: true,
    argv: ["demo", "--interactive"], task: edited,
  });
  assert.deepEqual(checks, [null, ["sh", "add-routes", null, "/project"]]);
  assert.deepEqual([...store.values()], ["new"]);
  assert.equal(reader.visible, false);
  assert.equal(launcher.form, null);
  space.tabs[1].name = "renamed";
  assert.equal(launcher.linked(f.target, f.name).pane, "new");
  assert.equal(launcher.statuses([reader.item]).get(f.name).label, "Working");
  assert.equal(launcher.linked(f.target, "other"), null);
  panes.pop();
  assert.equal(launcher.linked(f.target, f.name), null);
});

test("linking a live project agent sends nothing and the shortcut opens its exact pane", async () => {
  const { launcher, cx, flush, calls, store, panes } = fixture();
  panes.push({ pane: "sibling", cwd: "/project-other" });
  launcher.prepare(cx);
  await flush();
  const f = launcher.form;
  const available = launcher.existing(f);
  assert.deepEqual(available.map(a => a.pane), ["p0"]);
  f.choice = available[0];
  launcher.start(cx);
  assert.deepEqual(calls, []);
  assert.deepEqual([...store.values()], ["p0"]);
  launcher.prepare(cx);
  assert.deepEqual(calls.map(([cmd, args]) => [cmd, args.id ?? args.pane]), [["tab.select", "t0"], ["pane.focus", "p0"]]);
});

test("pending discovery and start recheck the change, space, host and visibility", async () => {
  for (const invalidate of [
    ({ launcher }) => launcher.cancel(),
    ({ reader }) => { reader.visible = false; },
    ({ reader }) => { reader.item.name = "other"; },
    ({ reader }) => { reader.item.kind = "archived"; },
    ({ reader }) => { reader.data.root = "/sibling"; },
    ({ reader }) => { reader.machine = "other"; },
    ({ space }) => { space.id = "different"; },
  ]) {
    const state = fixture();
    const { launcher, cx, flush, calls, store } = state;
    launcher.prepare(cx);
    await flush();
    launcher.start(cx);
    invalidate(state);
    await flush();
    assert.equal(calls.length, 0);
    assert.equal(store.size, 0);
  }
  const { launcher, cx, flush } = fixture();
  launcher.prepare(cx);
  launcher.cancel();
  await flush();
  assert.equal(launcher.form, null);
});

test("a vanished change, missing executable or blank draft never launches", async () => {
  const { launcher, host, reader, cx, flush, calls } = fixture();
  host.knownAgents = async () => { throw new Error("offline"); };
  launcher.prepare(cx);
  await flush();
  assert.match(launcher.form.error, /offline/);
  launcher.start(cx);
  assert.deepEqual(calls, []);
  launcher.cancel();
  host.knownAgents = async () => [{ key: "demo", installed: true, run: ["demo"] }];
  host.exec = async () => ({ code: 1 });
  launcher.prepare(cx);
  await flush();
  launcher.prompt.set_value("  ");
  launcher.start(cx);
  assert.equal(launcher.form.busy, undefined);
  launcher.prompt.set_value("Implement the change");
  launcher.start(cx);
  await flush();
  assert.equal(reader.stale, true);
  assert.match(launcher.form.error, /no longer available/);
  assert.deepEqual(calls, []);
});

test("a local SSH agent checks the change remotely but starts in the mapped local folder", async () => {
  const { launcher, reader, cx, flush, calls, checks } = fixture();
  reader.machine = "build";
  reader.data.root = "/srv/app";
  launcher.prepare(cx);
  await flush();
  launcher.start(cx);
  await flush();
  assert.deepEqual(checks, [null, ["sh", "add-routes", "build", "/srv/app"]]);
  assert.equal(calls[0][1].folder, "/local/app");
  assert.match(calls[0][1].task, /hc.*build.*\/srv\/app/);
});
