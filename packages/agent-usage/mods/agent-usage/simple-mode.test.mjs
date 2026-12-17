// Modified for Herdr Workbench. See NOTICE.txt.
import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "../../../../tests/mod-view.mjs";
import * as mode from "./usage-mode.js";
import * as registry from "./usage-agents.js";
import * as limits from "./limits.js";
import * as sources from "./subscriptions.js";
import * as rules from "./model-rules.js";
import { WEEK_MS, HOUR_MS } from "./pace.js";

const source = name => new URL(name + ".js", import.meta.url);

function setup(state = { "agent-usage.simpleMode": true, "agent-usage.codex": false }, codexOnline) {
  const { cx, settle } = events();
  const timers = new Set(), calls = [], closed = [], opened = [];
  cx.timer = { every(ms, callback) {
    timers.add(callback);
    return { cancel: () => timers.delete(callback) };
  } };
  cx.focus_handle = () => ({ focus() {} });
  let props;
  const host = {
    ...mode, ...registry, ...limits, ...sources, ...rules, WEEK_MS, HOUR_MS, AGENT_LIST: registry.AGENTS,
    View: class {}, props: () => props, checking: () => false, app: () => ({ active: true }),
    appHome: () => "/fixture", shared: key => state[key], setShared: (key, value) => { state[key] = value; },
    layoutOptions: () => ({}), openOverlay: spec => opened.push(spec), closeOverlay: id => closed.push(id),
    div: () => ({ size_0() {} }), compactView: (_, poll) => poll.compactRows(Date.now()),
    exec: async (cmd, args) => {
      calls.push([cmd, ...args.slice(1)]);
      const week = { pct: 13, resets: Date.now() + WEEK_MS };
      return { code: 0, stdout: JSON.stringify({ limits: { claude: { at: Date.now(), week }, codexOnline } }) };
    },
  };
  const { Glance } = functionsFrom(source("glance"), { ...host }, ["Glance"]);
  const { Usage } = functionsFrom(source("main"), { ...host, Glance }, ["Usage"]);
  function open(p) {
    props = p;
    const mod = new Usage();
    mod.listen = () => {}; // No command queue in the test host.
    mod.init({}, cx);
    return mod;
  }
  return { cx, settle, state, host, timers, calls, opened, closed, open };
}

test("a shortcut hands off to one compact overlay and toggles it closed", async () => {
  const { open, cx, settle, opened, closed, timers, calls, state } = setup();
  const route = open({ overlay: "default" });
  assert.equal(opened[0].props.role, "limits");
  assert.ok(opened[0].width < 600);
  assert.deepEqual(closed, ["default"]);
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 0);
  route.close();
  const dialog = open({ ...opened[0].props, overlay: "small" });
  await settle();
  assert.equal(dialog.render(cx)[0].pct, 13);
  assert.equal(timers.size, 1);
  await dialog.collect(cx);
  assert.deepEqual(calls, [["node", "--limits", "--gigacode-live"]]);
  open({ overlay: "default" });
  assert.deepEqual(closed, ["default", "default", "small"]);
  assert.equal(opened.length, 1);
  dialog.close();
  assert.equal(timers.size, 0);
  state["powertools.features"] = { agent_usage: false };
  assert.equal(open({ overlay: "disabled" }).disabled, true);
  assert.equal(opened.length, 1);
});

test("sidebar and dialog share polls and switch ownership with the layout", async () => {
  const { open, cx, timers, settle, calls, state } = setup();
  const side = open({ role: "side" });
  const dialog = open({ role: "limits", overlay: "small" });
  await settle();
  assert.equal(dialog.localPoll, undefined);
  assert.equal(timers.size, 1);
  assert.equal(dialog.render(cx)[0].pct, side.glance.shown[0].pct);
  assert.equal(calls.length, 1);
  for (const tick of timers) tick(cx);
  await settle();
  dialog.refreshLimits(cx);
  dialog.refreshLimits(cx);
  await settle();
  assert.equal(calls.length, 3);
  assert.equal(side.glance.refreshing, null);
  state["agent-usage.claude"] = false;
  assert.equal(dialog.render(cx).length, 0);
  side.close();
  dialog.render(cx);
  await settle();
  assert.equal(timers.size, 1);
  assert.ok(dialog.localPoll);
  const mounted = open({ role: "side" });
  await settle();
  assert.equal(dialog.localPoll, null);
  assert.equal(timers.size, 1);
  dialog.close();
  assert.equal(timers.size, 1);
  mounted.close();
  assert.equal(timers.size, 0);
  for (const call of calls) assert.equal(call[1], "--limits");
});

test("Simple mode shares one local Codex check and shows both CLI windows", async () => {
  const at = Date.now();
  const cli = { provider: "codex", source: "CLI", key: "login", at,
    week: { pct: 21, resets: at + WEEK_MS }, fiveHour: { pct: 29, resets: at + HOUR_MS } };
  const { open, cx, settle, calls } = setup({ "agent-usage.simpleMode": true, [registry.CODEX_QUOTA_NETWORK]: true }, cli);
  const side = open({ role: "side" });
  const dialog = open({ role: "limits", overlay: "small" });
  await settle();
  assert.deepEqual(calls, [["node", "--limits", "--gigacode-live", "--codex-quota-network"]]);
  const rows = dialog.render(cx).filter(row => row.agent === sources.quotaId(cli));
  assert.deepEqual(rows.map(row => row.pct), [21, 29]);
  assert.deepEqual(side.glance.shown.filter(row => row.agent === sources.quotaId(cli)).map(r => r.pct), [21, 29]);
  dialog.close();
  side.close();
});

test("switching back closes only the old dialog and leaves no refresh owner behind", async () => {
  const { open, cx, host, timers, settle, closed } = setup();
  const side = open({ role: "side" });
  const dialog = open({ role: "limits", overlay: "small" });
  await settle();
  let resolve;
  side.glance.readLimits = () => new Promise(done => { resolve = done; });
  dialog.refreshLimits(cx);
  assert.ok(side.glance.refreshing);
  mode.toggleMode(host.shared, host.setShared);
  dialog.render(cx);
  dialog.close();
  resolve({ limits: { claude: null } });
  await settle();
  assert.deepEqual(closed, ["small"]);
  assert.equal(side.glance.refreshing, null);
  assert.equal(side.glance.inFlight, null);
  assert.equal(side.glance.shown[0].pct, 13);
  assert.equal(timers.size, 1);
  side.close();
});

test("a sidebar cache fallback wakes the compact view without replacing shared sources", async () => {
  const { open, cx, settle, state, timers, calls } = setup();
  const side = open({ role: "side" });
  const dialog = open({ role: "limits", overlay: "small" });
  await settle();
  assert.equal(dialog.render(cx)[0].pct, 13);
  const previous = state[sources.POLL_SOURCES];
  side.glance.readLimits = async () => undefined;
  side.glance.readClaude = async () => ({ pct: 39, resets: Date.now() + WEEK_MS });
  for (const tick of timers) tick(cx);
  await settle();
  const { fallbackAt, ...kept } = state[sources.POLL_SOURCES];
  assert.ok(fallbackAt > 0);
  assert.deepEqual(kept, { ...previous });
  assert.equal(dialog.render(cx)[0].pct, 39);
  assert.equal(calls.length, 1);
  dialog.close();
  const after = state[sources.POLL_SOURCES];
  for (const tick of timers) tick(cx);
  await settle();
  assert.equal(state[sources.POLL_SOURCES], after);
  side.close();
});
