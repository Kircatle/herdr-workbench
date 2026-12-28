import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { view } from "./mod-view.mjs";

const bindings = JSON.parse(readFileSync(new URL("../keys.json", import.meta.url)))["layout:code-files"];
const mod = new URL("../packages/editor/mods/code-tabs/main.js", import.meta.url);

test("Workbench keeps + in the header and six icon buttons on the independent left rail", () => {
  const root = JSON.parse(readFileSync(new URL("../layouts/code-files.json", import.meta.url)));
  const [header, body] = root.children;
  const [rail, panel] = body.children;
  assert.equal(rail.id, "activity-bar");
  assert.equal(panel.id, "panel");
  assert.equal(rail.min, rail.max);
  const calls = [], texts = [], clicks = new Map(), tips = new Map();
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
  rail.children.forEach(render);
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
