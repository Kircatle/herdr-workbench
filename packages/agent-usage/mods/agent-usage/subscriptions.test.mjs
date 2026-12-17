// Modified for Herdr Workbench. See NOTICE.txt.
import * as mode from "./usage-mode.js";
import test from "node:test";
import assert from "node:assert/strict";
import { events, view, functionsFrom } from "../../../../tests/mod-view.mjs";
import * as registry from "./usage-agents.js";
import * as subscriptions from "./subscriptions.js";
import * as limits from "./limits.js";
import * as reduce from "./reduce.js";
import * as rules from "./model-rules.js";
import { HOUR_MS, WEEK_MS } from "./pace.js";

const { subscriptionReadings, quotaId, quotaPrefs, HIDDEN_QUOTAS, QUOTA_LINKS } = subscriptions;
const { AGENTS, AGY_QUOTA_NETWORK, COPILOT_QUOTA_NETWORK } = registry;
const now = Date.now(), resets = now + 3 * 24 * HOUR_MS;
const pi = { v: 1, provider: "claude", source: "pi", account: "example", at: now - 1000, week: { pct: 42, resets } };
const id = quotaId(pi);
const claude = { at: now - HOUR_MS, week: { pct: 38, resets }, fiveHour: { pct: 10, resets: now + HOUR_MS },
  weeks: [{ resets: resets - WEEK_MS, peak: 84 }] };
const prefs = { links: { [id]: "claude" } };

test("source, account and provider are separate until explicitly linked", () => {
  const other = { ...pi, account: "other" }, codex = { ...pi, provider: "codex" };
  const rows = subscriptionReadings({ claude }, [pi, other, codex], {}, now);
  assert.deepEqual(rows.map(x => x.id), ["claude", id, quotaId(other), quotaId(codex)]);
  const links = { [id]: "claude", [quotaId(codex)]: "claude" };
  const shown = subscriptionReadings({ claude }, [pi, other, codex], { links, masked: true }, now);
  assert.deepEqual(shown.map(x => x.id), ["claude", quotaId(other), quotaId(codex)]);
  assert.doesNotMatch(shown[1].name, /other/);
  assert.equal(shown[0].week.pct, 42);
  assert.equal(shown[0].source, "Pi");
  assert.equal(shown[0].shortAt, claude.at);
  assert.equal(shown[0].shortSource, "Claude Code");
  assert.equal(shown[0].fiveHour.pct, 10);
  assert.deepEqual(shown[0].weeks, claude.weeks);
  assert.equal(claude.week.pct, 38);
  assert.equal(subscriptionReadings({ claude }, [pi], { ...prefs, hidden: { claude: true } }, now).length, 0);
});

test("same-provider files can link without a native agent, keeping the live reading over an expired one", () => {
  const alt = { ...pi, source: "other", at: now - 100, week: { pct: 100, resets: now } };
  const links = { [quotaId(alt)]: id };
  const [combined] = subscriptionReadings({}, [alt, pi], { links }, now);
  assert.equal(combined.week.pct, 42);
  assert.equal(combined.id, id);
  const [alone] = subscriptionReadings({}, [alt], { links }, now);
  assert.equal(alone.id, quotaId(alt));
});

test("imported quotas have no project split and support an observation right at reset", () => {
  const data = { claude, rows: [{ a: "claude", t: now - HOUR_MS, p: "project", T: 200, cost: 50 }] };
  const result = reduce.importedViews(data, [pi], prefs, now).claude;
  assert.equal(result.pct, 42);
  assert.equal(result.tok, 0);
  assert.deepEqual(result.pts, []);
  assert.equal(result.tops.at(-1).at(-1), 42);
  for (const extra of [0, 1000]) {
    const sample = { ...pi, week: { pct: 41, resets: pi.at + WEEK_MS + extra } };
    const displayed = reduce.importedViews(data, [sample], {}, now + 3 * HOUR_MS)[id];
    assert.equal(displayed.tops.at(-1).at(-1), 41);
    assert.deepEqual(displayed.pts, []);
  }
});

function panel(state, more = {}) {
  const source = new URL("main.js", import.meta.url);
  const mod = view(source, { ...mode, layoutOptions: () => ({}), ...registry, ...subscriptions, ...limits, ...reduce, ...rules, seenList: rules.seen,
    HOUR_MS, WEEK_MS, AGENT_LIST: AGENTS, shared: key => state[key], appHome: () => "/fixture",
    setShared: (key, value) => { state[key] = value; }, machines: () => [], publishLimits() {}, ...more });
  Object.assign(mod, { version: 1, pending: new Set(), shapes: new Map(), save: async () => {} });
  return mod;
}

test("online permissions are independent, revocable and gated by the agent on every machine", async () => {
  const calls = [], state = {};
  const doc = { rows: [], limits: { agy: claude }, quotas: [pi] };
  const answer = { code: 0, stdout: JSON.stringify(doc) };
  const mod = panel(state, { machines: () => [{ name: "test", layout: "ready" }],
    exec: async (_cmd, args) => { calls.push(args.slice(1)); return answer; },
    readTextFile: async () => "collector", runRemote: async (_exec, _machine, _text, flags) => { calls.push(flags); return answer; } });
  const collect = async flags => {
    await mod.collect(events().cx);
    assert.equal(mod.failed, null);
    assert.deepEqual(calls.splice(0).map(args => Array.from(args)), [flags, [...flags, "--no-quotas"]]);
  };
  await collect([]);
  assert.deepEqual(Array.from(mod.weekly()), [id]);
  state[AGY_QUOTA_NETWORK] = true;
  await collect(["--agy-quota-network"]);
  assert.deepEqual(Array.from(mod.weekly()), ["agy", id]);
  assert.equal(mod.reading().rulers.find(x => x.agent === "agy" && !x.week).block.pct, 10);
  assert.equal(mod.earlierGroups().length, 1);
  state[AGY_QUOTA_NETWORK] = false;
  assert.deepEqual(Array.from(mod.weekly()), [id]);
  assert.equal(mod.earlierGroups().length, 0);
  state[COPILOT_QUOTA_NETWORK] = true;
  await collect(["--copilot-quota-network"]);
  state[AGY_QUOTA_NETWORK] = true;
  await collect(["--agy-quota-network", "--copilot-quota-network"]);
  state["agent-usage.agy"] = state["agent-usage.copilot"] = false;
  await collect(["--no-copilot", "--no-agy"]);
  state[HIDDEN_QUOTAS] = { [id]: true };
  assert.deepEqual(Array.from(mod.weekly()), []);
});

test("the standalone controls use the settings keys and require a second click to link", () => {
  const dashboard = "agent-usage.limits";
  const state = { [dashboard]: { quotas: [pi] } }, controls = new Map(), details = new Map(), viewState = {};
  const node = new Proxy({}, { get: () => () => node });
  const el = () => node;
  const { subscriptionSettings } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...mode, ...subscriptions, ...registry, h_flex: el, v_flex: el,
      section: el, pathRow: el, caption: el,
      row: (_t, name, detail) => { details.set(name, detail); return node; },
      toggle: (_t, id, _label, _on, click) => { controls.set(id, click); return node; },
      button: (_t, id, _label, click) => { controls.set(id, click); return node; },
      shared: key => state[key], setShared: (key, value) => { state[key] = value; },
      home: () => "/demo", appHome: () => "/demo user's app", app: () => null },
    ["subscriptionSettings"]);
  const click = key => {
    controls.clear();
    subscriptionSettings(viewState, {});
    controls.get(key)({ notify() {}, timer: { after() {} }, write_to_clipboard(s) { state.copy = s; } });
  };
  click("link-" + id);
  assert.match(details.get("Claude · Pi · example"), /^Unlinked/);
  assert.match(details.get("Antigravity CLI"), /require an online check/);
  assert.equal(state[QUOTA_LINKS], undefined);
  click("confirm-claude");
  assert.equal(state[QUOTA_LINKS][id], "claude");
  click("unlink-" + id);
  assert.equal(state[QUOTA_LINKS][id], undefined);
  const missing = quotaId({ ...pi, source: "other" });
  state[QUOTA_LINKS] = { [missing]: id };
  click("link-" + id); // No longer reserved by the missing source.
  click("back-subscriptions");
  click("unlink-" + missing);
  assert.deepEqual(Object.keys(state[QUOTA_LINKS]), []);
  const receiver = { ...pi, account: "receiver" }, dest = quotaId(receiver);
  const former = { ...pi, source: "other" };
  state[QUOTA_LINKS] = { [dest]: missing };
  state[dashboard].quotas = [pi, receiver, former];
  assert.ok(!subscriptions.linkTargets(pi, state[dashboard].quotas, state[QUOTA_LINKS]).includes(dest));
  state[dashboard].quotas = [pi, receiver];
  click("link-" + id);
  click("confirm-" + dest);
  assert.match(details.get("Claude · Pi · receiver"), /removes.*unavailable link/);
  assert.deepEqual({ ...state[QUOTA_LINKS] }, { [id]: dest });
  state[dashboard].quotas.push(former);
  assert.equal(subscriptionReadings({}, state[dashboard].quotas, quotaPrefs(k => state[k]), now).length, 2);
  click("unlink-" + id);
  state[COPILOT_QUOTA_NETWORK] = true;
  state[dashboard].copilot = { cacheKey: "test", at: now };
  state[dashboard].online = [{ machine: null, at: now, pct: 21, resets }];
  click("link-cli:copilot:");
  click("confirm-copilot");
  assert.equal(state[QUOTA_LINKS]["cli:copilot:"], subscriptions.copilotTarget(state[dashboard].copilot));
  state[dashboard].online = [];
  click("unlink-cli:copilot:");
  assert.deepEqual(Object.keys(state[QUOTA_LINKS]), []);
  state[COPILOT_QUOTA_NETWORK] = false;
  click("visible-claude");
  assert.equal(state[HIDDEN_QUOTAS].claude, true);
  assert.equal(state["agent-usage.claude"], undefined);
  click("gigacode-charts");
  assert.equal(state[subscriptions.GIGACODE_CHARTS], false);
  assert.equal(state[HIDDEN_QUOTAS].gigacode, undefined);
  click("visible-gigacode");
  click("gigacode-charts");
  assert.equal(state[subscriptions.GIGACODE_CHARTS], true);
  assert.deepEqual({ ...state[HIDDEN_QUOTAS] }, { claude: true, gigacode: true });
  assert.equal(quotaPrefs(k => state[k]).gigacode, true);
  click("visible-gigacode");
  assert.deepEqual({ ...state[HIDDEN_QUOTAS] }, { claude: true });
  click("online-codex");
  const live = { source: "CLI", provider: "codex", machine: null, key: "login", at: now, week: { pct: 21, resets } };
  state[subscriptions.CODEX_SOURCES] = [live];
  click("link-" + quotaId(live));
  controls.clear();
  subscriptionSettings(viewState, {});
  const confirm = controls.get("confirm-codex");
  state[subscriptions.CODEX_SOURCES] = [{ ...live, key: "another" }];
  confirm({ notify() {} });
  assert.equal(state[QUOTA_LINKS][quotaId(live)], undefined);
  state[subscriptions.CODEX_SOURCES] = [live];
  click("link-" + quotaId(live));
  click("confirm-codex");
  assert.equal(state[QUOTA_LINKS][quotaId(live)], "codex");
  click("online-codex");
  click("unlink-" + quotaId(live));
  click("online-copilot");
  assert.equal(quotaPrefs(k => state[k]).copilotOnline, true);
  assert.equal(state[AGY_QUOTA_NETWORK], undefined);
  state["agent-usage.copilot"] = false;
  subscriptionSettings(viewState, {});
  assert.match(details.get("Copilot"), /Online checks are paused/);
  assert.equal(state[COPILOT_QUOTA_NETWORK], true);
  assert.equal(controls.has("agent-claude"), false);
  click("claude");
  assert.match(JSON.parse(state.copy).statusLine.command, /claude-statusline\.mjs/);
  const command = JSON.parse(state.copy).statusLine.command;
  click("claude-guide");
  click("claude-example");
  assert.equal(JSON.parse(state.copy).statusLine.command, command + " -- node /path/to/previous.mjs");
  click("claude-format");
  assert.ok(state.copy.includes("rate_limits.five_hour.resets_at × 1000 → fiveHourResets"));
  assert.ok(state.copy.includes("rate_limits.seven_day.used_percentage → sevenDay"));
  assert.deepEqual(Object.keys(JSON.parse(state.copy.split("Example cache\n")[1])),
    ["sevenDay", "sevenDayResets", "fiveHour", "fiveHourResets"]);
  click("claude-guide");
  click("pi");
  assert.match(state.copy, /pi-quotas\.js$/);
  viewState.helpers = { claude: false, pi: false };
  controls.clear();
  subscriptionSettings(viewState, {});
  for (const id of ["pi", "claude", "claude-guide"]) assert.equal(controls.has(id), false);
});

test("setup shows and copies each path, protects private roots, and keeps the filenames visible", () => {
  const cases = [
    { platform: "linux", root: "/mount/Custom Herdr/", user: "/home/fixture", sep: "/" },
    { platform: "macos", root: "/fixtures/an app's folder", user: "/fixtures/test user/", sep: "/" },
    { platform: "windows", root: "D:\\Custom App\\", user: "C:\\People\\fixture", sep: "\\" },
    { platform: "windows", root: "\\\\files\\team", user: "C:\\People\\fixture", sep: "\\" },
  ];
  for (const { platform, root, user, sep } of cases) {
    const node = new Proxy({}, { get: (_, method) => (a, b) => {
      if (method === "when" && a) b(node);
      return node;
    } });
    const el = () => node;
    const actions = new Map(), shown = [], prefs = {}, viewState = {};
    let copied;
    const { subscriptionSettings } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url), {
      ...mode, ...subscriptions, ...registry, h_flex: el, v_flex: el, toggle: el, section: el,
      caption: (_t, text) => { shown.push(text); return node; },
      app: () => ({ platform }), appHome: () => root, home: () => user,
      shared: key => prefs[key],
      row: el, pathRow: (_t, name, detail) => { shown.push(name, detail); return node; },
      button: (_t, key, _label, click) => { actions.set(key, click); return node; },
    }, ["subscriptionSettings"]);
    const render = () => {
      actions.clear();
      shown.length = 0;
      subscriptionSettings(viewState, {});
    };
    const click = key => {
      assert.ok(actions.has(key), key);
      actions.get(key)({ notify() {}, timer: { after() {} }, write_to_clipboard(s) { copied = s; } });
      render();
    };
    const path = (base, ...parts) => [base.replace(/[\\/]$/, ""), ...parts].join(sep);
    const source = path(root, "mods", "agent-usage", "pi-quotas.js");
    const destination = path(user, ".pi", "agent", "extensions", "pi-quotas.js");
    render();
    assert.ok(shown.includes(source));
    click("setup-pi");
    assert.ok(shown.includes(source));
    assert.ok(shown.includes(destination));
    click("pi");
    assert.equal(copied, source);
    click("pi-destination");
    assert.equal(copied, destination);
    click("pi-reload");
    assert.equal(copied, "/reload");
    prefs["names.hidden"] = true;
    render();
    assert.ok(shown.includes("…/mods/agent-usage/pi-quotas.js"));
    assert.ok(shown.includes("~/.pi/agent/extensions/pi-quotas.js"));
    assert.doesNotMatch(shown.join(" "), /fixture|Custom|files\\team/);
    click("pi");
    assert.equal(copied, source);
    click("pi-destination");
    assert.equal(copied, destination);
    click("back-subscriptions");
    click("setup-claude");
    assert.ok(shown.includes("~/.claude/settings.json"));
    assert.ok(shown.includes("…/mods/agent-usage/claude-statusline.mjs"));
    prefs["names.hidden"] = false;
    render();
    const helper = path(root, "mods", "agent-usage", "claude-statusline.mjs");
    assert.ok(shown.includes(path(user, ".claude", "settings.json")));
    assert.ok(shown.includes(helper));
    click("claude-path");
    assert.equal(copied, helper);
    click("claude");
    const command = JSON.parse(copied).statusLine.command;
    if (platform === "windows") assert.equal(command, 'node "' + helper.replaceAll("\\", "/") + '"');
    else assert.equal(command, "node '" + helper.replaceAll("'", "'\\''") + "'");
    click("claude-guide");
    assert.equal(shown.some(x => x.includes(".cmd or .bat")), platform === "windows");
    assert.ok(actions.has("claude-format"));
    click("claude-guide");
    assert.equal(viewState.setup, "claude");
    click("back-subscriptions");
    assert.ok(actions.has("setup-pi"));
  }
});

test("linked Codex keeps the plan and all native limits of other durations", () => {
  const q = { ...pi, provider: "codex", fiveHour: { pct: 10, resets: now + 2 * HOUR_MS } };
  const links = { [quotaId(q)]: "codex" };
  for (const minutes of [60, 1440]) {
    const short = { pct: 100, resets: now + 600000, windowMinutes: minutes };
    const codex = { at: now - 5000, plan: "plus", primary: short, secondary: { ...short, pct: 20, windowMinutes: 300 } };
    const mod = panel({ [QUOTA_LINKS]: links });
    const data = { rows: [], codex };
    mod.snap = { at: now, weeks: { codex: reduce.weekView(data, now, "codex") }, codex,
      imports: reduce.importedViews(data, [q], { links }, now) };
    const { rulers } = mod.reading();
    assert.equal(rulers[0].plan, "Plus");
    assert.deepEqual(Array.from(rulers, r => r.block.pct), [42, 10, 100]);
    const [widget] = limits.widgetRows(null, { at: codex.at, shorts: [short, codex.secondary]
      .map(x => ({ ...x, windowMs: x.windowMinutes * 60000 })) }, now, null, null, [q], { links });
    assert.equal(widget.pct, 100);
    assert.equal(widget.label, minutes === 60 ? "Codex 1h" : "Codex 1d");
  }
});

test("linked panel and widget reselect still-live weekly and five-hour windows on expiry", () => {
  let wall = now;
  const live = { at: now - 60000, week: { pct: 57, resets: now + 120000 }, fiveHour: { pct: 60, resets: now + 180000 } };
  const q = { ...pi, week: { pct: 56, resets: now + 60000 }, fiveHour: { pct: 98, resets: now + 90000 } };
  const mod = panel({ [QUOTA_LINKS]: prefs.links }, { Date: class extends Date { static now() { return wall; } } });
  const data = { rows: [], claude: live };
  mod.snap = JSON.parse(JSON.stringify({ at: now, weeks: { claude: reduce.weekView(data, now) },
    imports: reduce.importedViews(data, [q], prefs, now) }));
  for (const [seconds, values] of [[0, [56, 98]], [60, [57, 98]], [91, [57, 60]], [120, [60]], [180, []]]) {
    wall = now + seconds * 1000;
    const r = mod.reading();
    assert.deepEqual(Array.from(r.rulers, x => x.block.pct), values);
    const [row] = limits.widgetRows({ ...live, ...live.week }, null, wall, null, null, [q], prefs);
    assert.ok(values.length ? values.includes(row.pct) : row.reset && r.waiting.includes("claude"));
  }
});

test("online Copilot stays separate per host until linked, including in restored views", async () => {
  const start = resets - 30 * 24 * HOUR_MS;
  const cache = { cacheKey: "test", at: now - HOUR_MS, tb: true, entitlement: 1000, month: { pct: 90, resets, start } };
  const cli = { at: now, pct: 10, resets, start, entitlement: 1000 };
  const state = { [COPILOT_QUOTA_NETWORK]: true };
  const answer = pct => ({ code: 0, stdout: JSON.stringify({ rows: [], cacheAt: now, limits: { copilot: cache, copilotOnline: { ...cli, pct } } }) });
  const mod = panel(state, { machines: () => [{ name: "test-machine", layout: "ready" }],
    exec: async () => answer(10), readTextFile: async () => "collector", runRemote: async () => answer(20) });
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  const values = () => Array.from(mod.reading().rulers, x => x.block.pct);
  assert.deepEqual(values(), [90, 10, 20]);
  assert.equal(mod.reading().rulers[1].plan, null);
  state["names.hidden"] = true;
  assert.ok(!mod.reading().rulers.some(r => r.name.includes("test-machine")));
  state[QUOTA_LINKS] = { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) };
  await mod.collect(events().cx);
  assert.deepEqual(values(), [10, 20]);
  assert.equal(mod.snap.weeks.copilot.pct, 90);
  assert.equal(mod.snap.accounts.copilot.tb, true);
  assert.deepEqual(limits.widgetRows(null, null, now, { ...cache.month, at: cache.at, cacheKey: cache.cacheKey }, null, [],
    quotaPrefs(k => state[k]), mod.snap.online).map(r => r.pct), [10, 20]);
  const stored = JSON.stringify(mod.snap);
  state[COPILOT_QUOTA_NETWORK] = false;
  assert.deepEqual(values(), [90]);
  const restored = panel(state, { home: () => "/fixture", readTextFile: async () => stored });
  await restored.restore(events().cx);
  assert.deepEqual(Array.from(restored.reading().rulers, r => r.block.pct), [90]);
});

test("explicit Copilot links select Free balances independently with original precision and age", () => {
  const balance = (remaining, at) => ({ at, resets, start: resets - 30 * 24 * HOUR_MS, remaining, entitlement: 200, pct: 100 - remaining / 2 });
  const cache = { cacheKey: "test", at: now - HOUR_MS, free: { chat: balance(197.1, now - HOUR_MS), completions: balance(180, now - HOUR_MS) } };
  const cli = { at: now, free: { chat: balance(197, now) } };
  const opts = { copilotOnline: true, links: { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) } };
  const merge = () => reduce.onlineViews(cache, [cli], opts, now).copilot.free;
  assert.equal(merge().chat.remaining, 197.1);
  assert.equal(merge().chat.at, cache.at);
  assert.equal(merge().completions.at, cache.at);
  cli.free = { completions: balance(120, now) };
  assert.equal(merge().chat.at, cache.at);
  assert.equal(merge().completions.remaining, 120);
  assert.equal(merge().completions.at, now);
  assert.equal(limits.widgetRows(null, null, now, cache, null, [], opts, [cli])[0].source, "Cache");
});

test("a linked premium reading keeps live Free balances and their original source until reset", () => {
  const start = now - 24 * HOUR_MS;
  const chat = { at: now - HOUR_MS, resets: now + 60_000, start, pct: 25, remaining: 150, entitlement: 200 };
  const cache = { cacheKey: "test", at: chat.at, free: { chat, completions: { ...chat, resets: now + 120_000 } } };
  const cli = { at: now, pct: 42, resets, start };
  const opts = { copilotOnline: true, links: { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) } };
  const view = reduce.onlineViews(cache, [cli], opts, now).copilot;
  assert.equal(view.pct, 42);
  assert.equal(view.source, "CLI");
  assert.deepEqual(view.free?.chat, { ...chat, source: "Cache" });
  assert.equal(view.free.completions.at, chat.at);
  const row = time => limits.widgetRows(null, null, time, cache, null, [], opts, [cli])[0];
  assert.equal(row(now).label, "Copilot Chat");
  assert.equal(row(now + 60_000).label, "Copilot Completions");
  assert.equal(row(now + 120_000).pct, 42);
  assert.equal(subscriptions.copilotReadings(cache, [cli], { copilotOnline: true }, now)[1].free, undefined);
  const freeOnly = { ...cache, at: now + 1, resets: chat.resets, pct: null };
  assert.equal(subscriptions.copilotReadings(freeOnly, [cli], opts, now)[0].pct, 42);
  const unlimited = [{ at: now, unlimited: true }];
  assert.equal(limits.widgetRows(null, null, now, cache, null, [], opts, unlimited)[0].label, "Copilot Chat");
  assert.deepEqual(limits.widgetRows(null, null, now + 120_000, cache, null, [], opts, unlimited), []);
});

test("linked Copilot falls back to the remaining live balance on expiry", () => {
  let wall = now;
  const start = now - 27 * 24 * HOUR_MS;
  const cached = { cacheKey: "test", at: now - 5000, month: { pct: 80, resets: now + 120000, start } };
  const cli = { at: now, pct: 81, resets: now + 60000, start };
  const links = { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cached) };
  const state = { [COPILOT_QUOTA_NETWORK]: true, [QUOTA_LINKS]: links };
  const mod = panel(state, { Date: class extends Date { static now() { return wall; } } });
  mod.snap = { at: now, accounts: reduce.onlineViews(cached, [cli], { copilotOnline: true, links }, now) };
  assert.equal(mod.reading().rulers[0].block.pct, 81);
  wall += 60000;
  assert.equal(mod.reading().rulers[0].block.pct, 80);
  wall += 60000;
  assert.deepEqual(Array.from(mod.reading().waiting), ["copilot"]);
});

test("a Copilot confirmation cannot follow the newest cache to a different machine or login", () => {
  const local = { at: now - 1000, cacheKey: "first", tb: true, entitlement: 100, month: { pct: 42, resets } };
  const doc = copilot => ({ rows: [], limits: { copilot } });
  const pick = remote => reduce.prepare([{ machine: null, doc: doc(local) },
    { machine: "remote", doc: doc(remote) }], now).copilot;
  const cli = { at: now, pct: 12, entitlement: 100, resets };
  const id = subscriptions.cliId(cli);
  const links = { [id]: subscriptions.copilotTarget(local) };
  const resolve = cache => subscriptions.copilotReadings(cache, [cli], { copilotOnline: true, links }, now);
  const selected = pick({ ...local, at: now, tb: false });
  assert.equal(selected.cacheMachine, "remote");
  assert.equal(reduce.weekView({ copilot: selected, rows: [] }, now, "copilot").cacheMachine, "remote");
  assert.equal(resolve(local).length, 1);
  for (const other of [selected, { ...local, cacheKey: "second" }, { ...local, cacheKey: undefined }]) {
    const separate = resolve(other);
    assert.deepEqual(separate.map(q => q.id), ["copilot", id]);
    assert.equal(separate[1].tb, undefined);
  }
  links[id] = "copilot";
  assert.equal(resolve(local).length, 2);
  assert.equal(resolve(null)[0].id, id);
});

test("status distinguishes permissions and failed, pending and completed checks on each host", () => {
  const state = {}, shared = key => state[key], set = (key, value) => { state[key] = value; };
  const provider = registry.ONLINE_QUOTAS.find(q => q.id === "copilot");
  const { checkStatus } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...subscriptions, shared }, ["checkStatus"]);
  const status = (masked = false, at = now) => checkStatus(provider, true, masked, at);
  assert.match(status(), /checks off/);
  set(provider.key, true);
  assert.match(status(), /first check/);
  const check = () => subscriptions.beginCheck(shared, set, "copilot", "private-host");
  const first = check();
  assert.match(status(), /Checking/);
  first({ at: now - 60_000 });
  assert.match(status(), /private-host · quota received 1 min ago/);
  const slow = check(), newer = check();
  slow({ at: now });
  assert.match(status(), /Checking.*last success 1 min ago/);
  newer(null);
  assert.match(status(), /No quota returned.*last success 1 min ago/);
  assert.match(status(), /retry/);
  assert.doesNotMatch(status(true), /private-host/);
  subscriptions.beginCheck(shared, set, "copilot");
  assert.match(status(), /This computer · Checking/);
  assert.match(status(false, now + 240_000), /interrupted/);
  assert.match(status(), /private-host · No quota returned/);
  set(provider.key, false);
  assert.doesNotMatch(status(), /success|received|Checking/);
});

test("linking shows the destination, warns about hidden rows and rechecks the cache before saving", () => {
  const other = { ...pi, account: "private-profile", at: now - 5000, fiveHour: claude.fiveHour };
  const target = quotaId(other);
  const data = { quotas: [pi, other], copilot: { at: now, cacheMachine: "private-host", cacheKey: "first" },
    online: [{ at: now, machine: null, pct: 12, resets }] };
  const state = { "agent-usage.limits": data, [COPILOT_QUOTA_NETWORK]: true, [HIDDEN_QUOTAS]: { [target]: true } };
  const actions = new Map(), labels = new Map(), rows = new Map(), page = {}, words = [];
  const node = new Proxy({}, { get: () => () => node });
  const el = () => node;
  const { subscriptionSettings } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...mode, ...subscriptions, ...registry, h_flex: el, v_flex: el, pathRow: el, toggle: el,
      section: (_t, title, detail) => { words.push(title, detail); return node; },
      caption: (_t, text) => { words.push(text); return node; },
      row: (_t, name, detail) => { rows.set(name, detail); return node; },
      button: (_t, id, label, action) => { actions.set(id, action); labels.set(id, label); return node; },
      shared: key => state[key], setShared: (key, value) => { state[key] = value; },
      home: () => "/demo", appHome: () => "/demo", app: () => null }, ["subscriptionSettings"]);
  const render = () => {
    actions.clear(); rows.clear(); words.length = 0;
    subscriptionSettings(page, {});
  };
  const click = key => { assert.ok(actions.has(key), key); actions.get(key)(events().cx); render(); };
  render();
  assert.match(words.join(" "), /statusLine command.*Custom statusline.*Only use Copy JSON/);
  assert.match(rows.get("3. Using multiple Pi profiles?"), /PI_HERDR_ACCOUNT.*overwrite/);
  assert.match(words.join(" "), /1–24 lowercase/);
  click("link-" + id);
  assert.equal(rows.has("Copilot"), false);
  assert.match(rows.get(subscriptions.subscriptionName(target)), /Hidden.*turn Show on/);
  assert.match(labels.get("confirm-" + target), /link and show/);
  assert.equal(state[HIDDEN_QUOTAS][target], true);
  click("confirm-" + target);
  assert.equal(state[HIDDEN_QUOTAS][target], undefined);
  assert.match(rows.get(subscriptions.subscriptionName(target)), /Includes Claude · Pi · example.*Show controls/);
  assert.doesNotMatch(rows.get(subscriptions.subscriptionName(target)), /Unlinked/);
  assert.match(rows.get(subscriptions.subscriptionName(target)), /Weekly from Claude · Pi · example, five-hour from Claude · Pi · private-profile/);
  assert.match(rows.get("Copilot"), /private-host/);
  click("link-cli:copilot:");
  assert.match(rows.get("Copilot"), /private-host/);
  data.copilot.cacheKey = "second";
  click("confirm-copilot");
  assert.equal(state[QUOTA_LINKS]["cli:copilot:"], undefined);
  state["names.hidden"] = true;
  render();
  assert.doesNotMatch([...rows].flat().join(" "), /private-host|example|private-profile/);
  data.quotas = []; data.online = [];
  render();
  assert.match(words.join(" "), /Additional sources.*press R.*No additional readings/);
});

test("no charts or forecast space with hidden or short-only limits, and one way back to Settings", () => {
  const state = { [HIDDEN_QUOTAS]: { claude: true } }, words = [], actions = {};
  const el = () => {
    let key;
    const node = new Proxy({}, { get: (_, method) => a => {
      if (method === "id") key = a;
      if (method === "child" && typeof a === "string") words.push(a);
      if (method === "on_click") actions[key] = a;
      return node;
    } });
    return node;
  };
  const mod = panel(state, { h_flex: el, v_flex: el, div: el });
  mod.snap = { at: now, weeks: { claude: reduce.weekView({ claude, rows: [] }, now) } };
  assert.equal(mod.reading().allHidden, true);
  assert.equal(mod.fit().chart, 0);
  assert.equal(mod.fit().headlineH, 0);
  mod.rulers({});
  assert.deepEqual(words, ["Limits hidden", "Manage subscriptions"]);
  mod.openSettings = tab => { state.tab = tab; };
  actions["manage-subscriptions"]();
  assert.equal(state.tab, "subscriptions");
  state[HIDDEN_QUOTAS] = {};
  assert.ok(mod.fit().chart > 0);
  mod.version++;
  mod.snap.weeks.claude = { none: true, fiveHour: claude.fiveHour };
  assert.equal(mod.reading().allHidden, false);
  assert.equal(mod.reading().rulers.length, 1);
  assert.equal(mod.fit().chart, 0);
  assert.equal(mod.fit().headlineH, 0);
});

test("Agy keeps separate live windows and timestamps when another machine has only a partial reading", () => {
  const data = (machine, agy) => ({ machine, doc: { rows: [], limits: { agy } } });
  const a = data("one", { at: now - 10_000, week: { pct: 12, resets }, fiveHour: { pct: 9, resets: now - 1 } });
  const b = data("two", { at: now - 5000, fiveHour: { pct: 77, resets: now + HOUR_MS } });
  const expired = data(null, { at: now, week: { pct: 100, resets: now - 50 }, fiveHour: { pct: 100, resets: now - 20 } });
  for (const docs of [[a, b, expired], [expired, b, a]]) {
    const merged = reduce.prepare(docs, now);
    const w = reduce.weekView(merged, now, "agy");
    assert.deepEqual([w.pct, w.at, w.weekMachine], [12, now - 10_000, "one"]);
    assert.deepEqual([w.fiveHour.pct, w.shortAt, w.shortMachine], [77, now - 5000, "two"]);
    const newer = data(null, { at: now, week: { pct: 31, resets }, fiveHour: { pct: 5, resets: now + HOUR_MS } });
    const updated = reduce.prepare([...docs, newer], now).agy;
    assert.deepEqual([updated.week.pct, updated.fiveHour.pct, updated.at, updated.shortAt], [31, 5, now, now]);
  }
});

test("duplicate Codex five-hour slots choose the live slot in Settings, widget and both dashboard paths", () => {
  const live = { pct: 41, resets: now + HOUR_MS, windowMinutes: 300 };
  const old = { ...live, pct: 100, resets: now - 10 };
  for (const [primary, secondary] of [[old, live], [live, old]]) {
    const codex = { at: now, primary, secondary };
    const shorts = [primary, secondary].map(x => ({ ...x, windowMs: 300 * 60_000 }));
    const [row] = subscriptions.pollReadings(null, { shorts }, now, null, null, [], {}, []);
    assert.equal(row.fiveHour.pct, 41);
    assert.equal(limits.widgetRows(null, { shorts }, now)[0].pct, 41);
    const data = { rows: [], codex };
    const q = { ...pi, provider: "codex" };
    const links = { [quotaId(q)]: "codex" };
    assert.equal(reduce.importedViews(data, [q], { links }, now).codex.fiveHour.pct, 41);
    const mod = panel({});
    mod.snap = { at: now, codex, weeks: { codex: reduce.weekView(data, now, "codex") } };
    assert.deepEqual(Array.from(mod.reading().rulers, r => r.block.pct), [41]);
  }
});

test("narrow chart controls expose focus, names, and wrap in both directions", () => {
  const controls = new Map();
  const el = () => {
    const props = {};
    const node = new Proxy({}, { get: (_, method) => arg => {
      if (method === "id") controls.set(arg, props);
      props[method] = arg;
      return node;
    } });
    return node;
  };
  const mod = panel({}, { h_flex: el, div: el, agentIcon: el });
  mod.dims = { width: 250 };
  mod.weekly = () => ["claude", "codex", "agy"];
  mod.focused = () => mod.focus ?? "claude";
  mod.reading = () => ({ weeks: {} });
  for (const [n, label, expected] of [[-1, "Previous chart", "agy"], [1, "Next chart", "claude"]]) {
    mod.switcher({});
    const props = controls.get("usage-chart-" + n);
    assert.equal(props.tab_index, 0);
    assert.equal(props.role, "button");
    assert.equal(props.accessibility_label, label);
    assert.equal(typeof props.focus, "function");
    props.on_click({}, events().cx);
    assert.equal(mod.focus, expected);
  }
});

test("settings schedule one redraw per pending check deadline and ignore superseded wakeups", async () => {
  const checks = [{ id: "copilot", host: null, started: now - 10_000 }];
  const { scheduleCheckDeadline } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...subscriptions, shared: () => checks }, ["scheduleCheckDeadline"]);
  const view = {}, pending = [], waits = [];
  let updates = 0;
  const cx = { spawn: fn => waits.push(fn({ sleep: ms => new Promise(resolve => pending.push({ ms, resolve })),
    notify: () => updates++ })) };
  const schedule = at => scheduleCheckDeadline(view, cx, at);
  schedule(now);
  schedule(now);
  assert.deepEqual(pending.map(x => x.ms), [140_000]);
  checks.push({ id: "agy", started: now - 100_000 });
  schedule(now);
  assert.equal(pending[1].ms, 50_000);
  pending[1].resolve();
  await waits[1];
  assert.equal(updates, 1);
  checks[0].ok = true;
  schedule(now + 50_000);
  pending[0].resolve();
  await waits[0];
  assert.equal(updates, 1);
  assert.equal(pending.length, 2);
});

test("Codex CLI reads each machine separately and replaces stale session windows only after linking", async () => {
  const local = { provider: "codex", source: "CLI", key: "login", at: now, week: { pct: 21, resets },
    fiveHour: { pct: 29, resets: now + HOUR_MS } };
  const native = { at: now - 48 * HOUR_MS, week: { pct: 11, resets },
    primary: { windowMinutes: 300, pct: 80, resets: now - HOUR_MS } };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true };
  const response = limits => ({ code: 0, stdout: JSON.stringify({ rows: [], limits }) });
  const calls = [];
  const mod = panel(state, {
    machines: () => [{ name: "workstation", layout: "ready" }],
    exec: async (_cmd, args) => { calls.push(args.slice(1)); return response({ codex: native, codexOnline: local }); },
    readTextFile: async () => "collector",
    runRemote: async (_exec, _machine, _text, flags) => {
      calls.push(flags);
      return response({ codexOnline: { ...local, week: { pct: 90, resets } } });
    },
  });
  const localId = quotaId(local), remoteId = quotaId({ ...local, machine: "workstation" });
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  assert.deepEqual(calls.map(a => Array.from(a)), [["--codex-quota-network"], ["--codex-quota-network", "--no-quotas"]]);
  assert.equal(mod.reading().weeks.codex.pct, 11);
  assert.equal(mod.reading().weeks[localId].pct, 21);
  assert.equal(mod.reading().weeks[remoteId].pct, 90);
  assert.doesNotMatch(subscriptions.subscriptionName(remoteId, true), /workstation|login/);
  state[QUOTA_LINKS] = { [localId]: "codex" };
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  const codex = mod.reading().weeks.codex;
  assert.equal(codex.pct, 21);
  assert.equal(codex.fiveHour.pct, 29);
  assert.equal(codex.tok, 0);
  assert.equal(mod.reading().weeks[remoteId].pct, 90);
  assert.equal(mod.reading().weeks[localId], undefined);
  assert.equal(mod.snap.weeks.codex.pct, 11);
  const restored = panel(state, { home: () => "/fixture", readTextFile: async () => JSON.stringify(mod.snap) });
  await restored.restore(events().cx);
  assert.equal(restored.reading().weeks.codex.pct, 21);
  const poll = subscriptions.beginCodexCheck(k => state[k], (k, v) => { state[k] = v; });
  poll({ codexOnline: { ...local, at: now + 100, week: { pct: 22, resets } } });
  const { cx, settle } = events();
  restored.followCodex(cx);
  await settle();
  assert.equal(restored.reading().weeks.codex.pct, 22);
  state[registry.CODEX_QUOTA_NETWORK] = false;
  assert.equal(mod.reading().weeks.codex.pct, 11);
  assert.equal(mod.reading().weeks[remoteId], undefined);
});

test("Codex keeps window ages on partial replies, rejects late and revoked checks and isolates login changes", () => {
  const state = { [registry.CODEX_QUOTA_NETWORK]: true };
  const get = k => state[k], set = (k, v) => { state[k] = v; };
  const start = () => subscriptions.beginCodexCheck(get, set);
  const first = { provider: "codex", source: "CLI", key: "first", at: now - 1000, week: { pct: 11, resets } };
  const second = { ...first, at: now, week: undefined, fiveHour: { pct: 0, resets: now + HOUR_MS } };
  const read = () => quotaPrefs(get).codexSources[0];
  const late = start();
  start()({ codexOnline: first });
  start()({ codexOnline: second });
  late({ codexOnline: { ...first, key: "obsolete" } });
  start()(null);
  assert.equal(read().at, first.at);
  assert.equal(read().shortAt, now);
  assert.equal(read().fiveHour.pct, 0);
  assert.equal(read().week.pct, 11);
  const old = quotaId(read());
  state[QUOTA_LINKS] = { [old]: "codex" };
  start()({ codexOnline: { ...first, key: "next" } });
  assert.equal(read().fiveHour, undefined);
  assert.notEqual(quotaId(read()), old);
  assert.deepEqual(subscriptions.linkTargets({ ...first, key: null }, [], {}), []);
  start()({ codexSignedOut: true });
  assert.equal(read(), undefined);
  const revoked = start();
  state["agent-usage.codex"] = false;
  revoked({ codexOnline: first });
  state["agent-usage.codex"] = true;
  assert.equal(read(), undefined);
});

test("restored CLI forecasts use the current view time while native forecasts stay at the snapshot", () => {
  const at = now - 4 * HOUR_MS;
  const fiveHour = { pct: 20, resets: now + 5 * HOUR_MS };
  const cli = { provider: "codex", source: "CLI", key: "login", at: now, fiveHour };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true, [subscriptions.CODEX_SOURCES]: [cli] };
  const mod = panel(state, { Date: class extends Date { static now() { return now; } } });
  mod.snap = { at, weeks: { claude: { none: true, fiveHour } } };
  for (const week of [undefined, { pct: 30, resets }]) {
    cli.week = week;
    mod.buildCodexViews(mod.snap, quotaPrefs(k => state[k]));
    const { rulers } = mod.reading();
    const short = rulers.find(r => r.agent === quotaId(cli) && !r.week);
    assert.equal(short.block.pace.runsOutAt, now + 2 * HOUR_MS);
    assert.equal(short.forecastAt, now);
    assert.equal(rulers.find(r => r.agent === "claude").block.pace.runsOutAt, at + 2 * HOUR_MS);
    if (week) assert.deepEqual(rulers.find(r => r.week).block, limits.limitBlock(30, resets, WEEK_MS, now));
  }
});

test("a native week linked to a live CLI short window keeps the chart and headline on snapshot time", () => {
  const at = now - 4 * HOUR_MS;
  const cli = { provider: "codex", source: "CLI", key: "login", at: now,
    fiveHour: { pct: 20, resets: now + 5 * HOUR_MS } };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true, [subscriptions.CODEX_SOURCES]: [cli],
    [QUOTA_LINKS]: { [quotaId(cli)]: "codex" } };
  const mod = panel(state, { Date: class extends Date { static now() { return now; } } });
  mod.snap = { at, codex: { at }, weeks: { codex: { at, end: resets, pct: 30 } } };
  mod.buildCodexViews(mod.snap, quotaPrefs(k => state[k]));
  const [week, short] = mod.reading().rulers;
  assert.equal(week.view.now, at);
  assert.equal(week.forecastAt, at);
  assert.deepEqual(week.view.pace, week.block.pace);
  assert.equal(short.forecastAt, now);
  assert.equal(short.block.pace.runsOutAt, now + 2 * HOUR_MS);
});

test("dashboard limits stay hidden on reopen, without changing provider or sidebar settings", () => {
  const state = { [HIDDEN_QUOTAS]: {copilot:true}, "agent-usage.sidebarLimitsFold":{collapsed:false} };
  const open = prefs => {
    const mod = panel(prefs);
    mod.snap = { at:now, weeks:{ claude:reduce.weekView({claude,rows:[]},now) } };
    return mod;
  };
  const normal = open(state);
  normal.hoverProject = "project";
  const before = normal.fit();
  assert.ok(before.chart>0);
  normal.toggleLimits();
  assert.equal(normal.hoverProject,null);
  const reopened = open(JSON.parse(JSON.stringify(state)));
  const folded = reopened.fit();
  assert.equal(folded.headlineH,0);
  assert.equal(folded.chart,0);
  assert.ok(folded.lower>before.lower && folded.barsH>before.barsH);
  assert.deepEqual(state[HIDDEN_QUOTAS],{copilot:true});
  assert.equal(state["agent-usage.sidebarLimitsFold"].collapsed,false);
  assert.equal(reopened.reading().rulers.length,normal.reading().rulers.length);
  reopened.toggleLimits();
  assert.equal(reopened.fit().chart,before.chart);
  assert.equal(reopened.fit().barsH,before.barsH);
});
