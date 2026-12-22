import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom, view } from "./mod-view.mjs";
import * as taskData from "../packages/agent-usage/mods/agents-limits/task-data.js";
import * as attention from "../packages/agent-usage/mods/agents-limits/attention.js";

const mod = name => new URL("../packages/agent-usage/mods/agents-limits/" + name, import.meta.url);

function sidebar() {
  const { cx, settle } = events();
  const store = {}, calls = [], menu = [], handlers = new Map(), tips = new Map();
  const list = [], terminals = [], panes = [], machine = { name: "ssh", layout: "ready" };
  const focus = {}, sidebar = { id: "sidebar", size: { px: 391 } };
  cx.timer = { after() {} };
  cx.stop_propagation = () => { cx.stopped = true; };
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, key) => (arg, cb) => {
      if (key === "id") id = arg;
      if (key === "tooltip") tips.set(id, arg);
      if (key === "when" && arg) cb(node);
      if (key === "on_click") handlers.set(id, arg);
      if (key === "on_mouse_down") handlers.set(id + "-" + arg, cb);
      return node;
    } });
    return node;
  }
  const host = {
    ...attention, checking: () => true, props: () => ({}), agents: () => list,
    terminals: () => terminals, machines: () => [machine], focused: () => focus,
    layout: () => sidebar, layoutOptions: () => ({}), panes: () => panes, spaces: () => [],
    shared: key => store[key], setShared: (key, value) => { store[key] = value; },
    localStorage: { getItem() {}, setItem() {}, removeItem() {} },
    v_flex: element, h_flex: element, svg: element, div: element, theme: () => ({}),
    hc: async args => { calls.push(Array.from(args)); return { code: 1 }; },
    run: (name, args) => calls.push([name, args.terminal ?? args.pane]),
    notify: item => calls.push(item.title), setAgentOrder: addresses => { store.order = Array.from(addresses); },
    openOverlay: options => menu.push(options.props), closeOverlay() {},
    keys: () => [], window: () => null, formatShortcut: () => "",
  };
  const unread = functionsFrom(mod("unread.js"), { ...host }, ["KEY", "marks", "toggle", "marked", "mark", "unmark"]);
  const pins = functionsFrom(mod("agent-pins.js"), { ...host }, ["KEY", "pending", "drawn", "toggle", "nextExpiry", "served", "pinnedOf"]);
  Object.assign(host, unread, { UNREAD: unread.KEY, toggleUnread: unread.toggle, pins });
  const { AgentMenu, openAgentMenu, rows, closeIdle } = functionsFrom(mod("agent-menu.js"), { ...host }, ["AgentMenu", "openAgentMenu", "rows", "closeIdle"]);
  Object.assign(host, { closeIdle });
  Object.assign(host, functionsFrom(mod("agent-row.js"), host,
    ["RANK", "tree", "kidStatus", "labelsOf", "nameUnder", "agentRow", "subRow", "statusMark", "status",
      "helpersOf", "helperChoices", "saveHelperChoices"]));
  const { TaskReader, TaskView, enabled } = functionsFrom(mod("tasks.js"), { ...host, ...taskData }, ["TaskReader", "TaskView", "enabled"]);
  const panel = view(mod("main.js"), {
    ...host, AgentMenu, openAgentMenu,
    ...functionsFrom(mod("limits.js"), { ...host }, ["AgentLimits"]),
    TaskReader, TaskView, tasksEnabled: enabled,
  });
  panel.init({}, cx);
  return {
    panel, cx, settle, handlers, store, menu, calls, tips, machine, terminals, panes, list, sidebar, ...unread, pins, closeIdle,
    actions: addr => rows(addr, "agents-limits"),
    rows: addr => Array.from(rows(addr, "agents-limits"), item => item.label),
    render() { handlers.clear(); panel.render(cx); return store.order; },
    click(id) { cx.stopped = false; handlers.get(id)({}, cx); assert.ok(cx.stopped); },
    add(address, status = "idle", since = 10) {
      const agent = { address, pane: "pane-" + address, space: "s", tab: address, status, since, pinned: false };
      list.push(agent);
      return agent;
    },
    focus(a) {
      for (const item of list) item.focused = item === a;
      Object.assign(focus, { terminal: a?.address, pane: a?.pane });
    },
  };
}

test("the idle ring moves a row to Done without focusing or changing core status, and the dot clears it", () => {
  const s = sidebar();
  const idle = s.add("t1"), working = s.add("t2", "working");
  s.focus(working);
  assert.deepEqual(s.render(), ["t2", "t1"]);
  assert.equal(s.tips.get("mark-t1"), "Mark as unread");
  assert.ok(!s.handlers.has("mark-t2"));
  s.click("mark-t1");
  assert.deepEqual(s.render(), ["t1", "t2"]);
  assert.equal(s.tips.get("mark-t1"), "Mark as read");
  assert.equal(idle.status, "idle");
  assert.ok(s.marks().t1.left);
  assert.deepEqual(s.calls, []);
  s.click("mark-t1");
  assert.deepEqual(s.render(), ["t2", "t1"]);
  assert.ok(!s.marked("t1"));
  s.panel.command("toggle");
  assert.ok(!s.marked("t2"));
});

test("a marked focused row survives popup focus, clears after a real visit or new work, and works in the rail", () => {
  const s = sidebar(), a = s.add("t1");
  s.focus(a);
  s.panel.command("toggle");
  s.render();
  s.focus(null);
  s.render();
  s.focus(a);
  s.render();
  assert.ok(s.marked("t1"));
  s.focus({ pane: "editor" });
  s.render();
  s.focus(a);
  s.sidebar.size.px = 76;
  s.render();
  assert.ok(!s.marked("t1"));
  s.click("mark-t1");
  a.status = "working";
  s.render();
  assert.ok(!s.marked("t1"));
});

test("missing remote agents need ten continuous seconds of readable layout before cleanup", () => {
  const s = sidebar();
  s.add("ssh/t7");
  s.mark("ssh/t7");
  s.list.length = 0;
  const tick = ms => s.panel.settle([], ms, s.cx);
  tick(0);
  s.machine.layout = "unavailable";
  tick(20000);
  s.machine.layout = "ready";
  tick(30000);
  tick(39999);
  assert.ok(s.marked("ssh/t7"));
  tick(40000);
  assert.ok(!s.marked("ssh/t7"));
});

test("attention visits waiting helpers first, then agents and replies, even as a viewed reply clears", () => {
  const s = sidebar();
  s.add("t1", "blocked", 20);
  const done = s.add("t2", "done", 60);
  const unread = s.add("t3", "idle", 30);
  s.mark("t3");
  s.terminals.push({ address: "t4", parent: "t1", state: "live", status: "error", status_ms: 10 });
  const jump = () => s.panel.command("next-attention");
  jump();
  s.focus({ address: "t4" });
  jump();
  s.focus(s.list[0]);
  jump();
  s.focus(done);
  done.status = "idle";
  jump();
  s.focus(unread);
  s.unmark("t3");
  jump();
  assert.deepEqual(s.calls, [
    ["terminal.peek", "t4"], ["agent.focus", "t1"], ["agent.focus", "t2"],
    ["agent.focus", "t3"], ["terminal.peek", "t4"],
  ]);
});

test("a row menu targets its own terminal and group actions recheck pins, marks and priority", () => {
  const s = sidebar(), a = s.add("t1"), b = s.add("t2");
  s.focus(a);
  s.render();
  s.click("ag-t2-right");
  assert.equal(s.menu[0].agentMenu.address, "t2");
  const common = ["Focus Agent", "Rename…", "Copy Terminal Address"];
  assert.deepEqual(s.rows("t2"), [...common, "Mark as unread", "Pin to the top", "Close"]);
  const targets = () => Array.from(s.panel.closeTargets({ actions: [
    { addresses: ["t1", "t2"], rank: 1 }, { addresses: ["t1", "t2"], space: "s" },
  ] }), row => Array.from(row));
  s.mark("t2");
  assert.deepEqual(s.rows("t2"), [...common, "Mark as read", "Pin to the top"]);
  assert.deepEqual(targets(), [["t1"], ["t1"]]);
  s.pins.toggle(a);
  assert.deepEqual(targets(), [[], []]);
  s.unmark("t2");
  b.status = "working";
  assert.deepEqual(s.rows("t2"), [...common, "Pin to the top"]);
  assert.deepEqual(targets(), [[], ["t2"]]);
});

test("focus, rename and clipboard actions use the clicked remote agent", () => {
  const s = sidebar(), a = s.add("t1"), b = s.add("ssh/t2", "working");
  s.focus(a);
  s.panes.push({ pane: b.pane, terminal: b.address, cwd: "/remote/repo" });
  const writes = [];
  s.cx.write_to_clipboard = text => writes.push(text);
  for (const label of ["Focus Agent", "Rename…", "Copy Terminal Address", "Copy Working Directory"])
    s.actions(b.address).find(r => r.label === label).act(s.cx);
  assert.deepEqual(s.calls, [["agent.focus", b.address], ["pane.rename", b.pane]]);
  assert.deepEqual(writes, [b.address, "/remote/repo"]);
  const { labelsOf } = functionsFrom(mod("agent-row.js"), {}, ["labelsOf"]);
  b.pane_name = "Review";
  assert.equal(labelsOf(s.list, s.panes, [])(b).more, "Review");
  s.panes[0].terminal = "t1";
  assert.ok(!s.rows(b.address).includes("Copy Working Directory"));
});

test("terminal menu waits for the clicked split and never pastes into another terminal", () => {
  const target = { terminal: "ssh/t2", pane: "p2" };
  const t = { address: target.terminal }, model = { ...target }, log = [], timers = [];
  let current = { terminal: "t1" };
  const cx = { timer: { after: (_, fn) => timers.push(fn) } };
  const { paneRows, terminalAction } = functionsFrom(mod("agent-menu.js"), {
    terminals: () => [t], panes: () => [model], focused: () => current,
    keys: () => [], window: () => null, formatShortcut: () => "",
    run: (name, args) => log.push([name, args?.pane ?? current.terminal]), closeOverlay() {},
  }, ["paneRows", "terminalAction"]);
  const choose = name => terminalAction({ target }, name, cx);
  const copy = () => paneRows(target).find(r => r.name === "terminal.copy");
  assert.equal(copy().disabled, true);
  choose("terminal.paste");
  timers.shift()();
  assert.deepEqual(log, [["pane.focus", "p2"]]);
  choose("terminal.search");
  current = { terminal: target.terminal };
  timers.shift()();
  assert.deepEqual(log.at(-1), ["terminal.search", "ssh/t2"]);
  t.selection = { start: {}, end: {} };
  assert.equal(copy().disabled, false);
  choose("terminal.copy");
  t.selection = null;
  choose("terminal.copy");
  assert.deepEqual(log.slice(3), [["terminal.copy", "ssh/t2"]]);
  const items = paneRows(target);
  assert.equal(items.find(r => r.name === "terminal.select_all").args.terminal, target.terminal);
  assert.equal(items.find(r => r.name === "pane.close").args.pane, target.pane);
  assert.deepEqual(Array.from(items.filter(r => r.name === "pane.split"), r => r.args.direction), ["right", "down"]);
  model.pane = "other";
  t.labels = { "herdr.right-click": "program" };
  const block = paneRows(target);
  assert.ok(block.every(r => !r.name.startsWith("pane.")));
  assert.equal(block.find(r => r.name === "terminal.right_click").args.to, "menu");
});

test("Copy forwards the Codex shortcut only for live Codex sessions without a Herdr selection", () => {
  const target = { terminal: "ssh/t2", pane: "p2" };
  const term = { address: target.terminal, state: "live", program: { key: "codex" }, selection: null };
  const calls = [], timers = [];
  let current = { terminal: "other" };
  const { paneRows, terminalAction } = functionsFrom(mod("agent-menu.js"), {
    terminals: () => [term], panes: () => [target], focused: () => current,
    keys: () => [], window: () => null, formatShortcut: () => "",
    run: (name, args) => calls.push([name, args && { ...args }]), closeOverlay() {},
  }, ["paneRows", "terminalAction"]);
  const enabled = () => !paneRows(target).find(row => row.name === "terminal.copy").disabled;
  const copy = () => terminalAction({ target }, "terminal.copy", { timer: { after: (_, fn) => timers.push(fn) } });
  assert.ok(enabled());
  copy();
  current = target;
  timers.shift()();
  assert.deepEqual(calls, [
    ["pane.focus", { pane: "p2" }],
    ["terminal.send_key", { terminal: "ssh/t2", keys: "super-c" }],
  ]);
  term.selection = { start: {}, end: {} };
  copy();
  assert.deepEqual(calls.at(-1), ["terminal.copy", undefined]);
  term.selection = null;
  term.program.key = "shell";
  assert.ok(!enabled());
  copy();
  term.report = { app: "codex" };
  assert.ok(enabled());
  term.state = "exited";
  assert.ok(!enabled());
  copy();
  assert.equal(calls.length, 3);
});

test("pinning moves the row immediately, a failed write rolls it back without losing the unread mark", async () => {
  const s = sidebar(), a = s.add("t1");
  s.add("t2", "blocked");
  s.mark("t1");
  s.pins.toggle(a);
  assert.deepEqual(s.render(), ["t1", "t2"]);
  s.cx.sleep = async () => {};
  s.panel.pinWork(s.pins.pending(), s.list, Date.now(), s.cx);
  await s.settle();
  assert.deepEqual(s.calls, [["label", "t1", "herdr.pinned=1"]]);
  assert.deepEqual(s.render(), ["t2", "t1"]);
  assert.ok(s.marked("t1"));
});

test("close checks the latest status and group close spares a parent with an unread helper", () => {
  const s = sidebar(), a = s.add("t1"), child = s.add("t2");
  s.terminals.push({ address: "t2", parent: "t1", state: "live" });
  const before = { ...a };
  a.status = "working";
  s.closeIdle(before);
  a.status = "idle";
  s.mark("t2");
  s.closeIdle(child);
  assert.deepEqual(s.calls, []);
  const group = { actions: [{ addresses: ["t1", "t2"], space: "s" }] };
  assert.equal(s.panel.closeTargets(group)[0].length, 0);
  s.unmark("t2");
  s.closeIdle(child);
  assert.deepEqual(s.calls, [["pane.close", "pane-t2"]]);
});

test("the sort popup can switch task reads off without losing other preferences", () => {
  const s = sidebar();
  const key = "powertools.features";
  s.store[key] = { other: true };
  s.panel.sortMenu({});
  s.handlers.get("agent-tasks")();
  assert.equal(s.store[key].other, true);
  assert.equal(s.panel.tasks.observe(), false);
  s.handlers.get("agent-tasks")();
  assert.equal(s.panel.tasks.observe(), true);
});
