// Modified for Herdr Workbench. See NOTICE.txt.
import test from "node:test";
import assert from "node:assert/strict";
import { events, view } from "../../../../tests/mod-view.mjs";
import { AGENTS, CODEX_QUOTA_NETWORK, AGY_QUOTA_NETWORK, COPILOT_QUOTA_NETWORK, quotaAgentsOn } from "./usage-agents.js";
import { restoreLimits, mergeAgy, codexFiveHour, beginCheck, beginCodexCheck, POLL_SOURCES, settingsSources, ONLINE_CHECKS, HIDDEN_QUOTAS, QUOTA_LINKS, quotaPrefs, quotaId } from "./subscriptions.js";
import { codexLast, codexPick, sampledCodexWeek, limitRows, dur, levelColor } from "./limits.js";
import { WEEK_MS, HOUR_MS } from "./pace.js";

const source = new URL("glance.js", import.meta.url);
const dashboard = "agent-usage.limits";

function widget(state, host = {}) {
  const { cx, settle } = events();
  const mod = view(source, { layoutOptions: () => ({}), mergeAgy, codexFiveHour, settingsSources, beginCheck, beginCodexCheck, POLL_SOURCES, setShared: (key, value) => { state[key] = value; }, AGENTS, quotaAgentsOn, quotaPrefs, limitRows, dur, shared: key => state[key],
    appHome: () => "/fixture", checking: () => true, app: () => ({ active: true }), theme: () => ({}), layout: () => null, ...host });
  mod.init(cx, "side");
  if (!host.div) mod.side = (_t, rows) => rows;
  return { mod, cx, settle };
}

test("online polls require each opt-in, respect the five-minute cadence and refresh on demand", async () => {
  let now = Date.now();
  const state = { "agent-usage.claude": false, "agent-usage.codex": false };
  const calls = [];
  const { mod, cx, settle } = widget(state, {
    Date: class extends Date { static now() { return now; } },
    exec: async (cmd, args) => {
      assert.equal(cmd, "node");
      calls.push(args.slice(1).join(" "));
      const agy = { at: now, week: { pct: 10, resets: now + WEEK_MS } };
      return { code: 0, stdout: JSON.stringify({ limits: args.includes("--agy-limits") ? { agy } : {} }) };
    },
  });
  const local = "--limits --no-claude --gigacode-live", online = local + " --copilot-quota-network", agy = "--agy-limits --agy-quota-network";
  await mod.look(cx, true);
  assert.deepEqual(calls.splice(0), [local]);
  state[AGY_QUOTA_NETWORK] = true;
  mod.render(cx);
  await settle();
  assert.deepEqual(calls.splice(0), [local, agy]);
  assert.equal(mod.shown[0].agent, "agy");
  state[COPILOT_QUOTA_NETWORK] = true;
  mod.render(cx);
  await settle();
  assert.deepEqual(calls.splice(0), [online]);
  now += 60_000;
  await mod.look(cx, false);
  assert.deepEqual(calls.splice(0), [local]);
  now += 240_000;
  await mod.look(cx, false);
  assert.deepEqual(calls.splice(0), [online, agy]);
  await mod.look(cx, true, true);
  assert.deepEqual(calls.splice(0), [online, agy]);
  state[AGY_QUOTA_NETWORK] = false;
  state["agent-usage.copilot"] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  assert.deepEqual(calls, ["--limits --no-claude --no-copilot --gigacode-live"]);
});

test("revoking Agy permission hides its snapshot and ignores an in-flight reply", async () => {
  const now = Date.now(), week = { at: now, pct: 75, resets: now + WEEK_MS };
  const state = { [AGY_QUOTA_NETWORK]: true, [dashboard]: { at: now, agy: week },
    "agent-usage.claude": false, "agent-usage.codex": false, "agent-usage.copilot": false };
  const { mod, cx, settle } = widget(state);
  let release;
  mod.readAgy = () => new Promise(resolve => { release = resolve; });
  mod.readLimits = async () => ({ limits: {} });
  assert.equal(mod.render(cx)[0].pct, 75);
  const pending = mod.look(cx, true, true);
  state[AGY_QUOTA_NETWORK] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  release({ ...week, pct: 80 });
  await pending;
  assert.deepEqual(mod.render(cx), []);
  assert.equal(mod.agy, null);
});

test("independent files are polled with every agent off and disappear on deletion", async () => {
  const now = Date.now();
  const q = { provider: "claude", source: "pi", account: "demo", at: now, week: { pct: 0, resets: now + WEEK_MS } };
  const state = Object.fromEntries(AGENTS.map(a => ["agent-usage." + a.id, false]));
  const { mod, cx } = widget(state);
  mod.readLimits = async () => ({ quotas: [q] });
  await mod.look(cx, true);
  const [row] = mod.render(cx);
  assert.equal(row.pct, 0);
  assert.equal(row.agent, quotaId(q));
  assert.match(mod.tip(row), /demo/);
  state["names.hidden"] = true;
  assert.doesNotMatch(mod.tip(mod.render(cx)[0]), /demo/);
  state[HIDDEN_QUOTAS] = { [quotaId(q)]: true };
  assert.deepEqual(mod.render(cx), []);
  state[HIDDEN_QUOTAS] = {};
  assert.equal(mod.render(cx).length, 1);
  mod.readLimits = async () => undefined;
  await mod.look(cx, false);
  assert.equal(mod.shown.length, 1);
  mod.readLimits = async () => ({ limits: {} });
  await mod.look(cx, false);
  assert.deepEqual(mod.shown, []);
});

test("linking and unlinking dashboard readings never overwrites the original values", () => {
  const now = Date.now(), resets = now + WEEK_MS;
  const q = { provider: "claude", source: "pi", at: now, week: { pct: 32, resets } };
  const state = { [dashboard]: { at: now, quotas: [q], claude: { at: now - HOUR_MS, pct: 20, resets } } };
  const { mod, cx } = widget(state);
  const rows = () => mod.render(cx).map(row => [row.agent, row.pct]);
  const separate = [["claude", 20], [quotaId(q), 32]];
  assert.deepEqual(rows(), separate);
  state[QUOTA_LINKS] = { [quotaId(q)]: "claude" };
  assert.deepEqual(rows(), [["claude", 32]]);
  state[QUOTA_LINKS] = {};
  assert.deepEqual(rows(), separate);
});

test("the sidebar scrolls past six readings, remembers automatic heights and respects custom ones", () => {
  const block = { id: "usage-side", size: { px: 62 } };
  const store = new Map();
  const host = { layout: () => block, run: (_cmd, { px }) => { block.size.px = px; },
    localStorage: { setItem: (k, v) => store.set(k, v), getItem: k => store.get(k), removeItem: k => store.delete(k) } };
  const { mod } = widget({}, host);
  for (const [rows, height] of [[3, 136], [4, 172], [5, 208], [6, 244], [9, 244]]) {
    mod.fitBlock(rows);
    assert.equal(block.size.px, height);
    assert.equal(mod.scrollRows(Array(rows)), rows > 6);
  }
  widget({}, host).mod.fitBlock(2);
  assert.equal(block.size.px, 100);
  block.size.px = 104;
  mod.fitBlock(5);
  assert.equal(block.size.px, 104);
  assert.equal(mod.scrollRows(Array(5)), true);
});

test("inactive init and settings changes only read local data and leave both checks due", async () => {
  let active = false;
  const state = { "agent-usage.codex": false, [AGY_QUOTA_NETWORK]: true, [COPILOT_QUOTA_NETWORK]: true };
  const calls = [];
  const { cx, settle } = events();
  cx.timer = { every() { return { cancel() {} }; } };
  // Use the real init path, including its initial automatic poll.
  const real = view(source, { layoutOptions: () => ({}), mergeAgy, codexFiveHour, settingsSources, beginCheck, beginCodexCheck, POLL_SOURCES, setShared: (key, value) => { state[key] = value; }, AGENTS, quotaAgentsOn, quotaPrefs, limitRows, shared: k => state[k],
    appHome: () => "/fixture", checking: () => false, app: () => ({ active }), theme: () => ({}), layout: () => null,
    exec: async (_, args) => { calls.push(...args.filter(x => x.endsWith("-quota-network"))); return { code: 0, stdout: '{"limits":{}}' }; } });
  real.side = () => [];
  real.fitBlock = () => {};
  real.init(cx, "side");
  await settle();
  state["agent-usage.claude"] = false;
  real.render(cx);
  await settle();
  assert.deepEqual(calls, []);
  active = true;
  await real.look(cx, false);
  assert.deepEqual(calls.splice(0), ["--copilot-quota-network", "--agy-quota-network"]);
  active = false;
  await real.look(cx, true, true);
  assert.deepEqual(calls, ["--copilot-quota-network", "--agy-quota-network"]);
});

test("a slow dashboard cannot roll back newer files or resurrect a deleted source", async () => {
  const now = Date.now(), state = { "agent-usage.codex": false };
  const q = (at, pct) => ({ provider: "claude", source: "pi", at, week: { pct, resets: now + WEEK_MS } });
  const { mod, cx } = widget(state);
  mod.readLimits = async () => ({ quotasAt: now, quotas: [q(now, 42)] });
  await mod.look(cx, false);
  state[dashboard] = { at: now + 100, quotasAt: now - 100, quotas: [q(now - 100, 12)] };
  assert.equal(mod.render(cx)[0].pct, 42);
  mod.readLimits = async () => ({ quotasAt: now + 200 });
  await mod.look(cx, false);
  state[dashboard] = { at: now + 300, quotasAt: now + 150, quotas: [q(now, 42)] };
  assert.deepEqual(mod.render(cx), []);
  let finish;
  mod.readLimits = () => new Promise(resolve => { finish = resolve; });
  const poll = mod.look(cx, false);
  state[dashboard] = { at: now + 400, quotasAt: now + 250, quotas: [q(now, 50)] };
  finish({ quotasAt: now + 350, quotas: [q(now + 320, 70)] });
  await poll;
  assert.equal(mod.render(cx)[0].pct, 70);
});

test("settings follow sidebar-only discoveries and deletions while preserving remote CLI sources", async () => {
  const now = Date.now(), state = { "agent-usage.claude": false, "agent-usage.codex": false,
    [COPILOT_QUOTA_NETWORK]: true, [dashboard]: { at: now - 500, online: [{ machine: "remote", at: now - 500 }] } };
  const q = { provider: "claude", source: "pi", at: now, week: { pct: 42, resets: now + WEEK_MS, trail: [[now, 42]] } };
  const cli = { at: now, pct: 42, resets: now + WEEK_MS, start: now - WEEK_MS };
  let doc = { at: now, quotasAt: now, quotas: [q], limits: { copilotOnline: cli } };
  const { mod, cx } = widget(state, { exec: async () => ({ code: 0, stdout: JSON.stringify(doc) }) });
  const sources = () => settingsSources(k => state[k]);
  await mod.look(cx, true, true);
  assert.equal(state[ONLINE_CHECKS][0].ok, true);
  assert.equal(sources().quotas[0].week.pct, 42);
  assert.equal(sources().quotas[0].week.trail, undefined);
  assert.deepEqual(sources().online.map(x => x.machine), [null, "remote"]);
  state[HIDDEN_QUOTAS] = { [quotaId(q)]: true, "cli:copilot:": true, "cli:copilot:remote": true };
  mod.render(cx);
  assert.equal(mod.allHidden, true);
  doc = { at: now + 1, quotasAt: now + 1, limits: {} };
  await mod.look(cx, true, true);
  assert.equal(state[ONLINE_CHECKS][0].ok, false);
  assert.equal(state[ONLINE_CHECKS][0].success, now);
  assert.equal(sources().quotas.length, 0);
  assert.deepEqual(sources().online.map(x => x.machine), ["remote"]);
  assert.equal(mod.allHidden, false);
});

test("settings and sidebar retire a replaced login even if its cache is older", async () => {
  const now = Date.now(), cache = { at: now - 60_000, resets: now + WEEK_MS, start: now - WEEK_MS, cacheKey: "original", pct: 40 };
  const state = { "agent-usage.codex": false, "agent-usage.claude": false, [dashboard]: { at: now - 100, copilot: cache } };
  const { mod, cx } = widget(state);
  const poll = async reading => {
    mod.readLimits = async () => ({ limits: { copilot: reading } });
    await mod.look(cx, false);
    assert.equal(settingsSources(k => state[k]).copilot?.cacheKey, mod.copilot?.cacheKey);
  };
  await poll({ ...cache, at: now - 120_000, cacheKey: "different" });
  assert.equal(mod.copilot.cacheKey, "different");
  await poll(null);
  assert.equal(mod.copilot, null);
  state[dashboard] = { at: now + 100, scanAt: now - 50, copilot: { ...cache, cacheMachine: "other" } };
  await poll({ ...cache, at: now - 120_000, cacheKey: "different" });
  assert.equal(mod.copilot.cacheMachine, "other");
});

test("a pending Agy poll keeps its newer week when a dashboard with a live short window publishes", async () => {
  const now = Date.now(), state = { [AGY_QUOTA_NETWORK]: true, "agent-usage.codex": false, "agent-usage.claude": false };
  const { mod, cx } = widget(state);
  mod.readLimits = async () => ({ limits: {} });
  let finish;
  mod.readAgy = () => new Promise(resolve => { finish = resolve; });
  const pending = mod.look(cx, true, true);
  state[dashboard] = { at: now + 10, agy: { at: now - 3000, pct: 35, resets: now + WEEK_MS,
    shortAt: now - 500, fiveHour: { pct: 11, resets: now + HOUR_MS }, shortMachine: "other" } };
  finish({ at: now, pct: 56, resets: now + WEEK_MS });
  await pending;
  assert.equal(mod.agy.pct, 56);
  assert.equal(mod.agy.at, now);
  assert.equal(mod.agy.fiveHour.pct, 11);
  assert.equal(mod.agy.shortAt, now - 500);
  assert.equal(mod.agy.shortMachine, "other");
  state[dashboard] = { at: now + 20, agy: { at: now - 1000, pct: 15, resets: now + WEEK_MS } };
  mod.render(cx);
  assert.equal(mod.agy.pct, 56);
});

test("Copilot cache scan time orders overlapping cache reads and deletions independently of quota age", () => {
  const now = Date.now(), previous = { at: now - 1, cacheKey: "a" }, next = { at: now - 200, cacheKey: "b" };
  const state = { [dashboard]: { at: now + 40, scanAt: now, cacheAt: now + 30, copilot: next } };
  const { mod } = widget(state);
  const poll = (time, copilot) => mod.publishSources({ cacheAt: now + time, limits: { copilot } }, now + 5, false);
  poll(10, previous);
  assert.equal(mod.copilot.cacheKey, "b");
  state[dashboard].copilot = null;
  poll(20, previous);
  assert.equal(mod.copilot, null);
  poll(35, previous);
  assert.equal(mod.copilot.cacheKey, "a");
  poll(36, next);
  assert.equal(mod.copilot.cacheKey, "b");
  poll(35, previous);
  assert.equal(mod.copilot.cacheKey, "b");
  poll(38, null);
  assert.equal(mod.copilot, null);
});

test("Copilot compares local CLI observation times and keeps remote readings through failed polls", () => {
  const now = Date.now(), remote = { machine: "remote", at: now - 100 };
  const full = { machine: null, at: now + 30, pct: 42 };
  const state = { [COPILOT_QUOTA_NETWORK]: true, [dashboard]: { at: now + 60, scanAt: now, online: [full, remote] } };
  const { mod } = widget(state);
  const poll = (started, at, expected) => {
    const copilotOnline = at && { at: now + at, pct: 11 };
    mod.publishSources({ limits: { copilotOnline } }, now + started, true);
    for (const readings of [mod.online, settingsSources(k => state[k]).online]) {
      assert.deepEqual(Array.from(readings, r => r.pct), [...expected, undefined]);
      assert.equal(readings.at(-1).machine, "remote");
    }
  };
  poll(10, 20, [42]);
  poll(15, null, [42]);
  poll(20, 40, [11]);
  poll(50, null, []);
  state[dashboard].scanAt = now + 70;
  state[dashboard].online = [remote];
  poll(60, 80, [11]);
});

test("an older dashboard result leaves the next Agy poll due five minutes after the sidebar poll", async () => {
  let now = Date.now(), checks = 0;
  const state = { [AGY_QUOTA_NETWORK]: true, "agent-usage.codex": false, "agent-usage.claude": false };
  const { mod, cx } = widget(state, { Date: class extends Date { static now() { return now; } } });
  mod.readLimits = async () => ({ limits: {} });
  mod.readAgy = async () => {
    checks++;
    return { at: now, pct: 42, resets: now + WEEK_MS, fiveHour: { pct: 15, resets: now + HOUR_MS } };
  };
  await mod.look(cx, false);
  const first = now;
  now += 60_000;
  state[dashboard] = { at: now, agy: { ...mod.agy, at: first - 1, shortAt: first - 1, pct: 12 } };
  await mod.look(cx, false);
  assert.equal(mod.agy.pct, 42);
  assert.equal(checks, 1);
  now += 240_000;
  await mod.look(cx, false);
  assert.equal(checks, 2);
});

test("the feature switch stops even independent polls and a hidden timer, then restarts once", async () => {
  const options = { agent_usage: false }, state = { "powertools.features": options }, timers = new Set();
  const { mod, cx, settle } = widget(state);
  cx.timer = { every(_ms, fn) { timers.add(fn); return { cancel: () => timers.delete(fn) }; } };
  let release, polls = 0, fallbacks = 0;
  mod.readLimits = () => { polls++; return new Promise(resolve => { release = resolve; }); };
  mod.readClaude = async () => { fallbacks++; };
  mod.readCodex = async () => null;
  mod.start(cx);
  await mod.look(cx, true, true);
  assert.equal(polls, 0);
  assert.equal(timers.size, 0);
  options.agent_usage = true;
  mod.start(cx);
  assert.equal(polls, 1);
  options.agent_usage = false;
  for (const tick of timers) tick(cx);
  assert.equal(timers.size, 0);
  release({ quotas: [{ provider: "claude" }] });
  await settle();
  assert.equal(state[POLL_SOURCES], undefined);
  assert.equal(fallbacks, 0);
  options.agent_usage = true;
  mod.start(cx);
  mod.start(cx);
  assert.equal(timers.size, 1);
  assert.equal(polls, 2);
  release({});
  await settle();
  assert.equal(fallbacks, 1);
});

test("an old manual poll cannot end the new refresh after switching off and back on", async () => {
  const options = {};
  const { mod, cx } = widget({ "powertools.features": options });
  const pending = [];
  mod.readLimits = () => new Promise(resolve => pending.push(resolve));
  mod.readClaude = mod.readCodex = async () => null;
  const old = mod.look(cx, true, true);
  options.agent_usage = false;
  mod.stop();
  options.agent_usage = true;
  const fresh = mod.look(cx, true, true);
  pending[0]({});
  await old;
  assert.ok(mod.refreshing);
  pending[1]({});
  await fresh;
  assert.ok(!mod.refreshing);
});

test("Codex online is opt-in, local, active-only and independent of the session tail", async () => {
  let now = Date.now(), active = false;
  const state = { "agent-usage.claude": false, "agent-usage.copilot": false };
  const calls = [];
  const { mod, cx, settle } = widget(state, {
    Date: class extends Date { static now() { return now; } },
    app: () => ({ active }),
    exec: async (_cmd, args) => {
      calls.push(args.slice(1).join(" "));
      const codexOnline = { at: now, provider: "codex", source: "CLI", key: "login", week: { pct: 21, resets: now + HOUR_MS } };
      return { code: 0, stdout: JSON.stringify({ limits: args.includes("--codex-quota-network") ? { codexOnline } : {} }) };
    },
  });
  mod.readCodex = async () => null;
  const local = "--limits --no-claude --no-copilot --gigacode-live", online = local + " --codex-quota-network";
  await mod.look(cx, true);
  state[CODEX_QUOTA_NETWORK] = true;
  mod.render(cx);
  await settle();
  assert.deepEqual(calls.splice(0), [local, local]);
  active = true;
  await mod.look(cx, false);
  assert.equal(mod.render(cx)[0].pct, 21);
  now += 60_000;
  await mod.look(cx, false);
  now += 240_000;
  await mod.look(cx, false);
  await mod.look(cx, true, true);
  assert.deepEqual(calls.splice(0), [online, local, online, online]);
  state[CODEX_QUOTA_NETWORK] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  assert.deepEqual(calls, [local]);
});

test("closing all agents keeps every quota and forecast across a widget restart and an empty scan", async () => {
  let now = Date.now();
  const at = now - 60_000, resets = now + 2 * 24 * HOUR_MS;
  const state = { [AGY_QUOTA_NETWORK]: true,
    "agents-limits.cursor": { at: at / 1000, windows: [{ left: 80, reset: resets / 1000 }],
      teamSpend: { usedCents: 7500, limitCents: 20000, start: (now - 15 * 24 * HOUR_MS)/1000, reset: (now + 15 * 24 * HOUR_MS)/1000 } } };
  const host = { agents: () => [], codexLast, codexPick, sampledCodexWeek, Date: class extends Date { static now() { return now; } } };
  const side = widget(state, host);
  side.mod.readLimits = async () => ({ limits: { copilot: { pct: 8, resets, at, start: resets - 30 * 24 * HOUR_MS } } });
  side.mod.readClaude = async () => ({ pct: 9, at, resets, checked: true });
  side.mod.readAgy = async () => ({ pct: 12, at, resets });
  const short = { at, pct: 3, windowMs: 5 * HOUR_MS, resets: now + HOUR_MS };
  side.mod.readCodex = async () => ({ at, week: { at, pct: 23, resets }, short, shorts: [short] });
  await side.mod.look(side.cx, true);
  const data = {};
  const shared = k => state[k];
  restoreLimits(data, quotaAgentsOn(shared), quotaPrefs(shared), shared);
  assert.equal(data.codex.week.pct, 23);
  assert.equal(data.codex.primary.windowMinutes, 300);
  assert.equal(data.claude.week.pct, 9);
  assert.equal(data.agy.week.pct, 12);
  assert.equal(data.copilot.month.pct, 8);
  const updated = { codex: { week: { pct: 30, resets } } };
  restoreLimits(updated, ["codex"], quotaPrefs(shared), shared);
  assert.deepEqual(updated, { codex: { week: { pct: 30, resets } } });
  state[dashboard] = { at: now, weeks: {}, codex: { week: null, shorts: [] } };
  const { mod, cx } = widget(JSON.parse(JSON.stringify(state)), host);
  const verify = () => {
    const rows = mod.render(cx);
    assert.deepEqual(rows.map(x => [x.agent, x.pct]), [
      ["claude", 9], ["codex", 23], ["codex", 3], ["copilot", 8], ["agy", 12], ["cursor", 20], ["cursor-budget", 38],
    ]);
    assert.ok(rows.every(x => x.words.startsWith("heading for ")));
    assert.equal(rows.at(-1).left, "$125 left");
  };
  verify();
  mod.readLimits = async () => ({ limits: { claude: null } });
  mod.readAgy = async () => null;
  await mod.look(cx, true);
  verify();
  now += 7 * HOUR_MS;
  mod.updateShown(now);
  const codex = mod.render(cx).filter(x => x.agent === "codex");
  assert.equal(codex.length, 1);
  assert.match(codex[0].words, /23% used as of/);
  now = resets;
  mod.updateShown(now);
  const expired = mod.render(cx).find(x => x.agent === "codex");
  assert.equal(expired.pct, null);
  assert.equal(expired.words, "Awaiting reading");
});

test("Codex selects by account timestamp across recent sessions and excludes model-specific limits", async () => {
  const now = Date.now(), state = {};
  const event = (time, pct, limit_id = "codex") => JSON.stringify({ timestamp: new Date(time).toISOString(),
    payload: { rate_limits: { limit_id, primary: { used_percent: pct, resets_at: (now + WEEK_MS) / 1000, window_minutes: 10080 } } } });
  const reports = ["", event(now, 99, "spark"), event(now - 1000, 23), event(now - 1001, 12)];
  const { mod, cx } = widget(state, { home: () => "/fixture", sh: async () => ({ code: 0, stdout: reports.join("\n\n") }),
    codexLast, codexPick, sampledCodexWeek });
  mod.readLimits = async () => ({ limits: {} });
  await mod.look(cx, true);
  assert.equal(mod.shown.find(x => x.agent === "codex").pct, 23);
  reports.length = 0;
  await mod.look(cx, true);
  assert.equal(mod.shown.find(x => x.agent === "codex").at, now - 1000);
});

test("a sidebar with zero agents renders independent forecast text next to the budget balance", () => {
  const now = Date.now(), end = now + 2 * 24 * HOUR_MS;
  const state = { [dashboard]: { at: now, codex: { at: now, week: { pct: 17, resets: end } } },
    "agents-limits.cursor": { at: now / 1000, windows: [{ left: 95, reset: end/1000 }],
      teamSpend: { usedCents: 5000, limitCents: 20000, start: (now - 15*24*HOUR_MS)/1000, reset: (now + 15*24*HOUR_MS)/1000 } } };
  const words = [];
  function div() {
    const node = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "child" && typeof args[0] === "string") words.push(args[0]);
      if (key === "when" && args[0]) args[1](node);
      return node;
    } });
    return node;
  }
  const { mod, cx } = widget(state, { agents: () => [], settings: () => ({}), agentIcon: div,
    div, v_flex: div, h_flex: div, svg: div, levelColor, layout: () => ({id: "sidebar", size: {px: 248}}) });
  mod.render(cx);
  assert.equal(words.filter(x => x.startsWith("heading for ")).length, 3);
  assert.ok(words.includes("Agent usage"));
  assert.ok(words.includes("$150 left"));
  assert.ok(words.includes("Codex week"));
  assert.ok(words.includes("Cursor plan"));
  assert.ok(words.includes("Cursor $200"));
});

test("the Agent usage header folds independently, releases space and restores the height after restart", () => {
  const block = {id: "usage-side",size:{px:136}};
  const tree = {id:"sidebar",size:{px:248},children:[block]};
  const store = new Map([["usage-side.autoHeight","136"]]);
  const state = {"agent-usage.hiddenQuotas": {claude:true}};
  const actions = new Map(), ids = new Set(), opened = [];
  const element = () => {
    let key;
    const node = new Proxy({}, {get: (_,method) => (...args) => {
      if (method === "id") { key=args[0]; ids.add(key); }
      if (method === "on_click") actions.set(key,args[0]);
      if (method === "when" && args[0]) args[1](node);
      return node;
    }});
    return node;
  };
  const host = {layout:()=>tree, div:element, v_flex:element, h_flex:element, svg:element, agents:()=>[],
    agentIcon: element, settings:()=>({}), levelColor,
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    run:(cmd,args)=>{if(cmd==="layout.resize")block.size.px=args.px; else opened.push(cmd);}};
  const render = (instance,n) => {
    ids.clear(); actions.clear();
    instance.mod.shown=Array.from({length:n},(_,i)=>({label:"Codex",agent:"codex",pct:i,words:"reading",reset:true}));
    instance.mod.render(instance.cx);
    instance.mod.fitBlock(n);
  };
  const click = () => {
    let stopped=false;
    actions.get("usage-side-fold")({}, {stop_propagation:()=>{stopped=true;},notify(){}});
    assert.ok(stopped);
    assert.deepEqual(opened,[]);
  };
  const start = widget(state,host);
  render(start,3);
  assert.ok(ids.has("usage-row-codex-0"));
  click();
  render(start,3);
  assert.equal(block.size.px,30);
  assert.ok(!ids.has("usage-row-codex-0") && !ids.has("usage-refresh"));
  const restored = JSON.parse(JSON.stringify(state));
  const reloaded = widget(restored,host);
  block.size.px=62; // A freshly created layout may supply its preset.
  tree.size.px=76;
  render(reloaded,5);
  assert.equal(block.size.px,30);
  assert.ok(!ids.has("usage-rail") && ids.has("usage-side-fold"));
  click();
  render(reloaded,5);
  assert.equal(block.size.px,208);
  assert.ok(ids.has("usage-rail"));
  tree.size.px=248;
  block.size.px=112;
  render(reloaded,0);
  assert.equal(block.size.px,112);
  click();
  render(reloaded,5);
  assert.equal(block.size.px,30);
  const manual=widget(JSON.parse(JSON.stringify(restored)),host);
  render(manual,2);
  click();
  render(manual,2);
  assert.equal(block.size.px,112);
  assert.deepEqual(state["agent-usage.hiddenQuotas"],{claude:true});
  actions.get("usage-side")();
  assert.deepEqual(opened,["mod.open"]);
});
