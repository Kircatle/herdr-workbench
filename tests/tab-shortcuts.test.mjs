import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { functionsFrom, view } from "./mod-view.mjs";

const bindings = JSON.parse(readFileSync(new URL("../keys.json", import.meta.url)))["layout:code-files"];
const mod = new URL("../packages/editor/mods/code-tabs/main.js", import.meta.url);

function controls() {
  const texts = [], clicks = new Map(), tips = new Map();
  function element() {
    let id;
    const el = new Proxy({}, { get: (_, key) => (arg, branch) => {
      if (key === "when" && arg) branch(el);
      if (key === "id") id = arg;
      if (key === "on_click") clicks.set(id, arg);
      if (key === "tooltip") tips.set(id, arg);
      if (key === "child" && typeof arg === "string") texts.push(arg);
      return el;
    } });
    return el;
  }
  return { element, texts, clicks, tips };
}

test("Workbench keeps + in the header and six icon buttons on the independent left rail", () => {
  const root = JSON.parse(readFileSync(new URL("../layouts/code-files.json", import.meta.url)));
  const [header, body] = root.children;
  const [rail, panel] = body.children;
  assert.equal(rail.id, "activity-bar");
  assert.equal(panel.id, "panel");
  assert.equal(rail.min, rail.max);
  const calls = [];
  const { element, texts, clicks, tips } = controls();
  function render({ content }) {
    assert.equal(content.mod, "code-tabs");
    const tabs = view(mod, {
      props: () => content.props, checking: () => !content.props?.rail, layout: () => root,
      theme: () => ({}), settings: () => ({}), spaces: () => [], window: () => null,
      shared() {}, setShared() {}, ScrollHandle: { new() {} }, localStorage: { getItem() {} },
      div: element, h_flex: element, v_flex: element, svg: element, image: element,
      openOverlay: ({ mod }) => calls.push(mod),
      run: (name, args) => calls.push([name, args.child ?? args.id ?? args.name]),
    });
    tabs.init({}, {});
    tabs.render();
  }
  header.children.forEach(render);
  assert.deepEqual([...clicks.keys()], ["tab-new"]);
  clicks.get("tab-new")();
  clicks.clear();
  texts.length = 0;
  rail.children.filter(node => node.content.mod === "code-tabs").forEach(render);
  assert.deepEqual(rail.children.find(node => node.id === "git-reviews").content,
    { mod: "gitverse", props: { rail: true } });
  const accounts = body.children.find(node => node.id === "git-accounts");
  assert.equal(accounts.hidden, true);
  assert.equal(root.options.git_accounts.set.on[accounts.id].hidden, false);
  assert.deepEqual(texts, []);
  assert.deepEqual([...clicks.keys()], ["panel-files", "panel-changes", "panel-openspec-reader",
    "toggle-skillshare", "search", "sidebar-toggle"]);
  for (const [id, click] of clicks) {
    assert.ok(tips.get(id));
    click();
  }
  assert.deepEqual(calls, ["new-menu-code", ["layout.hide", "panel"], ["layout.select", "changes"],
    ["layout.show", "panel"], ["layout.select", "openspec-reader"], ["layout.toggle", "skillshare-panel"],
    ["mod.open", "picker"], ["layout.toggle", "sidebar"]]);
  assert.equal(tips.get("sidebar-toggle"), "Hide right sidebar");
  body.children.find(node => node.id === "sidebar").hidden = true;
  render(rail.children.find(node => node.id === "workspace-tools"));
  assert.equal(tips.get("sidebar-toggle"), "Show right sidebar");
  clicks.get("sidebar-toggle")();
  assert.deepEqual(calls.at(-1), ["layout.toggle", "sidebar"]);
});

const registry = Symbol.for("herdr.git-reviews");

test("The tab strip only labels the active review and keeps the normal + menu", () => {
  const spaces = [{ id: "a", active: true, tabs: [] }, { id: "b", active: false, tabs: [] }];
  const calls = [], reads = [];
  const session = {
    id: "review", number: 48, prefix: "MR", head: "feature", shortSha: "abc1234", preparing: true,
    terminal: assert.fail, exit: assert.fail, openEnv: assert.fail,
  };
  let opening = true;
  const { element, texts, clicks, tips } = controls();
  const tabs = view(mod, {
    [registry]: { mode: id => id === "a" && !opening ? session : null, opening: () => opening ? session : null },
    props: () => ({}), checking: () => true, layout: () => ({}),
    theme: () => ({}), settings: () => ({}), spaces: () => spaces, window: () => null,
    shared(key) { reads.push(key); }, ScrollHandle: { new() {} }, localStorage: { getItem() {} },
    div: element, h_flex: element, svg: element, openOverlay: ({ mod }) => calls.push(mod),
  });
  tabs.init({}, {});
  function render(label) {
    texts.length = 0;
    clicks.clear();
    tips.clear();
    tabs.render();
    assert.deepEqual(texts.filter(text => text !== "+"), label ? [label] : []);
    assert.deepEqual([...clicks.keys()], ["tab-new"]);
  }
  render("Opening MR #48…");
  opening = false;
  render("MR #48");
  assert.ok(reads.includes("git-reviews.changed"));
  assert.match(tips.get("review-mode"), /feature.*abc1234/);
  Object.assign(session, { preparing: false, worktreeError: "Missing commit" });
  render("MR #48");
  assert.match(tips.get("review-mode"), /Missing commit.*Terminal/s);
  Object.assign(session, { prefix: "PR", worktreeError: null, worktree: "/review", branch: "herdr/pr-48", env: "ready" });
  render("PR #48");
  assert.match(tips.get("review-mode"), /herdr\/pr-48.*\/review/s);
  assert.doesNotMatch(tips.get("review-mode"), /read.only/i);
  clicks.get("tab-new")();
  assert.deepEqual(calls, ["new-menu-code"]);
  spaces[0].active = false;
  spaces[1].active = true;
  render(null);
  assert.ok(!tips.has("review-mode"));
});

test("Cmd+T delegates exclusively to the current review even while preparing or retrying", async () => {
  assert.equal(bindings["cmd-t"], "code-tabs.new_terminal");
  const calls = [], jobs = [];
  const space = { id: "a", active: true, tabs: [] };
  let step = 0;
  const done = new Error("end of commands");
  const session = { terminal() { calls.push("review"); } };
  const tabs = view(mod, {
    [registry]: { mode: id => id === "a" && step <= 3 ? session : null },
    props: () => ({}), checking: () => false, loadProjectIcons() {}, ScrollHandle: { new() {} },
    spaces: () => [space], focused: () => ({ space: "a", terminal: "shell", cwd: "/repo" }),
    run: (name, args) => calls.push([name, args.space]),
    nextCommand() {
      if (++step > 4) throw done;
      session.preparing = step === 1;
      session.worktreeError = step === 2 ? "Missing commit" : null;
      return bindings["cmd-t"].slice("code-tabs.".length);
    },
  });
  const cx = { spawn(fn) { jobs.push(fn(cx)); } };
  tabs.init({}, cx);
  await assert.rejects(jobs.shift(), error => error === done);
  await Promise.all(jobs);
  assert.deepEqual(calls, ["review", "review", "review", ["tab.new", "a"]]);
});

test("A worktree shell never replaces the normal terminal directory, even after Exit PR", async () => {
  const calls = [], saved = new Map();
  const space = { id: "a", machine: "ssh", folder: "/project" };
  const focus = { space: "a", terminal: "ssh/t1", pane: "pane", cwd: "/project/src" };
  const api = { mode: () => ({}), isReviewFolder: (path, machine) => machine === "ssh" && path.startsWith("/review/") };
  const { rememberFolder, newTerminal } = functionsFrom(mod, {
    [registry]: api, View: class {}, spaces: () => [space], focused: () => focus,
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    shared: () => ({ pane: { on: "ssh", root: "/project" } }),
    exec: async (_, __, options) => { assert.equal(options.on, "ssh"); return { code: 0 }; },
    run: (name, args) => calls.push([name, { ...args }]),
  }, ["rememberFolder", "newTerminal"]);
  rememberFolder(space);
  focus.cwd = "/review/pr-48";
  rememberFolder(space);
  api.mode = () => null;
  focus.cwd += "/src";
  rememberFolder(space);
  assert.equal(saved.get("last-terminal-folder:a"), "/project/src");
  await newTerminal(space);
  focus.terminal = null;
  await newTerminal(space);
  focus.terminal = "ssh/t2";
  focus.cwd = "/project/web";
  rememberFolder(space);
  await newTerminal(space);
  assert.equal(saved.get("last-terminal-folder:a"), "/project/web");
  assert.deepEqual(calls, [
    ["tab.new", { space: "a", folder: "/project/src" }],
    ["tab.new", { space: "a", folder: "/project/src" }],
    ["tab.new", { space: "a" }],
  ]);
});

async function shortcuts(focus, terminals) {
  const calls = [];
  const keys = ["cmd-z", "cmd-shift-z"];
  const done = new Error("end of commands");
  const tabs = view(mod, {
    props: () => ({}), checking: () => false, loadProjectIcons() {}, ScrollHandle: { new() {} },
    focused: () => focus, terminals: () => terminals,
    run: (name, { terminal, keys }) => calls.push([name, terminal, keys]),
    nextCommand() {
      if (!keys.length) throw done;
      const binding = bindings[keys.shift()];
      assert.match(binding, /^code-tabs\./);
      return binding.slice("code-tabs.".length);
    },
  });
  let loop;
  tabs.init({}, { spawn(fn) { loop = fn(); } });
  await assert.rejects(loop, error => error === done);
  return calls;
}

test("Command undo and redo use Control only for the displayed GigaCode terminal", async () => {
  const shell = { address: "t1", state: "live", program: { key: "shell" } };
  for (const identity of [{ program: { key: "gigacode" } }, { report: { app: "gigacode" } }]) {
    const giga = { address: "ssh/t2", state: "live", ...identity };
    assert.deepEqual(await shortcuts({ terminal: "t1", shown: "ssh/t2" }, [shell, giga]), [
      ["terminal.send_key", "ssh/t2", "ctrl-z"],
      ["terminal.send_key", "ssh/t2", "ctrl-shift-z"],
    ]);
    assert.deepEqual(await shortcuts({ terminal: "ssh/t2", shown: "t1" }, [shell, giga]), [
      ["terminal.send_key", "t1", "super-z"],
      ["terminal.send_key", "t1", "super-shift-z"],
    ]);
  }
});

test("undo in an editor or a closed terminal sends no keystrokes", async () => {
  const terminals = [{ address: "t1", state: "exited", program: { key: "gigacode" } }];
  for (const terminal of [null, "t1", "missing"]) {
    assert.deepEqual(await shortcuts({ terminal }, terminals), []);
  }
});

test("A review hides tabs from other revisions without closing their drafts or hiding mixed splits", () => {
  const space = { tabs: ["local", "current", "old", "split"].map(id => ({ id })) };
  const documents = { one: { diff: { kind: "review", commit: "1" } }, two: { diff: { kind: "review", commit: "2" } } };
  const { reviewTabs } = functionsFrom(mod, {
    View: class {},
    panes: () => [
      { tab: "local", pane: "editor" }, { tab: "current", pane: "one" }, { tab: "old", pane: "two" },
      { tab: "split", pane: "two" }, { tab: "split", pane: "shell" },
    ],
  }, ["reviewTabs"]);
  assert.deepEqual(reviewTabs(space, { id: "1" }, documents).map(t => t.id), ["local", "current", "split"]);
  assert.equal(reviewTabs(space, null, documents), space.tabs);
  assert.equal(space.tabs.length, 4);
});
