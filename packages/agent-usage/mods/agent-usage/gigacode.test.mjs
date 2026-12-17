import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { events, functionsFrom, view } from "../../../../tests/mod-view.mjs";
import { dayString, gigaSummary, prepare, rangeView, shiftDay, tokens, MONTHS, WEEKDAYS, YEAR_WEEKS, RANGES, withLiveGiga, yearView } from "./reduce.js";
import { gigaCharts, gigaMetrics, gigaRow, gigaTip, rubEstimate } from "./gigacode.js";
import { GIGA_RATES, GIGA_PERIOD, gigaRates } from "./gigacode-prices.js";
import { fnv } from "./remote-run.js";
import { AGENTS as AGENT_LIST, agentOn, quotaAgentsOn, hasQuota } from "./usage-agents.js";
import { clock, limitRows } from "./limits.js";
import { HOUR_MS } from "./pace.js";
import { quotaPrefs, settingsSources, POLL_SOURCES, GIGACODE_CHARTS, HIDDEN_QUOTAS } from "./subscriptions.js";

const cli = fileURLToPath(new URL("collect.mjs", import.meta.url));
const now = +new Date(2026, 11, 17, 15, 30);
const save = (file, rows) => writeFileSync(file, rows.map(r => JSON.stringify(r)).join("\n") + '\n{"models":');
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "agent-usage-giga-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, ".gigacode");
  const chats = join(dir, "projects", "one", "chats");
  mkdirSync(chats, { recursive: true });
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, "--home", home,
    "--no-devcontainers", "--no-rg", "--now", String(now), ...args], { encoding: "utf8" }));
  return { home, dir, chats, run, history: rows => save(join(dir, "usage_record.jsonl"), rows) };
}

const model = (requests, inputTokens, outputTokens, cachedTokens, totalLatencyMs) => ({
  requests, inputTokens, outputTokens, cachedTokens, totalTokens: inputTokens + outputTokens,
  thoughtsTokens: Math.floor(outputTokens / 2), totalLatencyMs,
});
const record = (sessionId, project, models, timestamp = now) => ({
  version: 1, sessionId, project, models, timestamp, durationMs: 5000, startTime: timestamp - 5000,
  tools: { totalCalls: 4, totalSuccess: 3, totalFail: 1,
    byName: { read_file: { count: 4, success: 3, fail: 1, totalDurationMs: 450 } } },
  files: { linesAdded: 9, linesRemoved: 3 },
});
const qwen = "qwen3.8-flash-next-fp8";
const usage = model(9, 1500000, 100000, 600000, 19000);

test("GigaCode uses the last saved snapshot and never charges cached input or counts reasoning twice", t => {
  const { history, run } = fixture(t);
  history([record("reused", "/old", { [qwen]: usage }, shiftDay(now, -10)),
    record("reused", "/home/demo/one", { [qwen]: usage, "CodeChat": model(1, 0, 0, 0, 1000) }),
    record("another", "/home/demo/two", { "DeepSeek-V4.1-Flash-1214": model(3, 900000, 100000, 0, 3000) }),
    { version: 1, sessionId: "bad", timestamp: now, models: { invalid: null } },
    record("future", "/later", { [qwen]: usage }, now + 1)]);
  const doc = run();
  assert.equal(doc.sessions.length, 2);
  assert.equal(doc.rows.length, 3);
  assert.ok(doc.rows.every(r => r.agent === "gigacode" && r.cost === null));
  assert.equal(doc.top.length, 2);
  assert.doesNotMatch(JSON.stringify(doc), /reused|\/old|\/later/);
  const data = prepare([{ machine: "remote", doc }], now);
  const rv = rangeView(data, "week", null, now, []);
  assert.deepEqual(rv.tokens, [1800000, 200000, 0, 600000]);
  assert.equal(rv.T, 2600000);
  assert.equal(rv.cost, 0);
  assert.equal(rv.machines[0].m, "remote");
  assert.equal(rv.machines[0].T, rv.T);
  const group = rv.byAgent.gigacode;
  assert.equal(group.rub, 95.5);
  assert.equal(group.stats.sessions, 2);
  assert.equal(group.stats.calls, 8);
  assert.equal(group.stats.tools[0].calls, 8);
  assert.equal(group.stats.added, 18);
  assert.equal(group.stats.requests, 13);
  assert.equal(group.models.find(m => m.id === "CodeChat").calls, 1);
  assert.equal(group.models.find(m => m.id === "CodeChat").rub, undefined);
  const one = rangeView(data, "day", rv.projects[0].key, now, []);
  assert.equal(one.byAgent.gigacode.stats.sessions, 1);
  assert.equal(one.byAgent.gigacode.stats.durationMs, 5000);
  assert.deepEqual(gigaMetrics(one.byAgent.gigacode.stats), ["40.0% cache hit", "75.0% tool success", "2.0s avg latency"]);
  assert.equal(one.biggest[0].rub, 34.6);
  assert.equal(one.bars.at(-1).rub, 34.6);
  assert.equal(rv.projects[0].rub, 34.6);
  assert.match(gigaTip(qwen, group.stats, group.rub), /read_file · 8 calls/);
  assert.equal(rubEstimate(group.rub), "≈₽95.50");
  const light = run("--limits");
  assert.deepEqual(light.gigacode, doc.gigacode);
  assert.doesNotMatch(JSON.stringify(light), /reused|qwen|read_file|\/one/);
  assert.equal(run("--no-gigacode", "--limits").gigacode, undefined);
  assert.equal(run("--no-gigacode").rows.length, 0);
  assert.equal(run("--agy-limits").gigacode, undefined);
});

test("picker names and recorded IDs share rates, unknown models stay separate from dollars", t => {
  const { history, run } = fixture(t);
  const rates = { [qwen]: 34.6, "GLM-5.3-Flash": 34.6, "Qwen4-35B": 34, "qwen4-35b-a3b-fp8": 34,
    "Qwen3.8-Flash-Next": 34.6, "GigaChat-4": 50.8, "gigachat-4-262k": 50.8, "Qwen4-35B-262k": 34,
    "DeepSeek-V4.1-Flash-1214": 60.9, "Qwen3_6-35B-A3B-FP8": undefined, CodeChat: undefined };
  history([record("old", "/home/demo/one", Object.fromEntries(Object.keys(rates).map(id => [id, usage])), shiftDay(now, -40))]);
  const doc = run();
  const data = prepare([{ doc, machine: null }], now);
  assert.deepEqual(Object.fromEntries(data.rows.map(m => [m.model, m.rub])), rates);
  assert.equal(gigaRow(doc.gigacode, [], now, "calendar-quarter").amount, "≈₽368.30");
  assert.equal(rangeView(data, "week", null, now, []).empty, true);
  assert.equal(rangeView(data, "all", null, now, []).byAgent.gigacode.stats.sessions, 1);
  history([record("old", "/home/demo/one", { CodeChat: usage })]);
  const latest = run();
  assert.equal(latest.rows.length, 1);
  assert.equal(latest.rows[0].rub, undefined);
  assert.equal(gigaRow(latest.gigacode, [], now).amount, "");
  assert.match(gigaRow(latest.gigacode, [], now).tip, /1,000,000 uncached tokens without a price/);
});

test("one rate change reprices existing local, remote and mixed-model sessions and anonymous polls", t => {
  const { history, run } = fixture(t);
  history([record("a", "/home/demo/app", { [qwen]: usage, CodeChat: usage, "No price": usage })]);
  const doc = run(), light = run("--limits");
  const rates = gigaRates({ "Qwen3.8-Flash-Next": 42, codechat: 1.25 });
  const data = prepare([{ doc, machine: null }, { doc, machine: "remote" }], now, {}, {}, null, rates);
  const rv = rangeView(data, "week", null, now, []);
  assert.equal(rv.cost, 0);
  assert.equal(rv.byAgent.gigacode.rub, 86.5);
  assert.equal(rv.bars.at(-1).rub, 86.5);
  assert.equal(rv.biggest[0].rub, 43.25);
  assert.equal(rv.projects[0].rub, 43.25);
  assert.equal(gigaCharts(rv).find(c => c.id === "cost").total, 86.5);
  assert.equal(gigaRow(light.gigacode, doc.gigacode, now, "week", rates).amount, "≈₽86.50");
  assert.equal(gigaRow(light.gigacode, [], now, "week", gigaRates({ [qwen]: 0 })).amount, "≈₽0.00");
  assert.equal(gigaRow(light.gigacode, [], now).amount, "≈₽34.60");
  assert.doesNotMatch(JSON.stringify(light), /qwen|CodeChat|No price|demo/);
});

test("the sidebar agrees with all dashboard periods, including the start of a quarter and the 24-hour cutoff", t => {
  const { history, run } = fixture(t);
  const start = +new Date(2026, 9, 1);
  const dates = [now, +new Date(2026, 11, 16, 16), +new Date(2026, 11, 16, 15, 59), +new Date(2026, 11, 14),
    +new Date(2026, 11, 12), +new Date(2026, 11, 1), +new Date(2026, 10, 19), start, start - 1];
  history(dates.map((at, i) => record(String(i), "/demo", { [qwen]: usage }, at)));
  const doc = run(), data = prepare([{ doc, machine: null }], now);
  const light = run("--limits").gigacode;
  const counts = { day: 2, week: 5, month: 7, all: 9, today: 1, "calendar-week": 4, "calendar-month": 6, "calendar-quarter": 8 };
  for (const { id, label } of RANGES) {
    const r = gigaRow(light, [], now, id);
    const rv = rangeView(data, id, null, now, []);
    assert.equal(r.period, label);
    assert.equal(r.value, tokens(counts[id] * 1600000), id);
    assert.equal(r.value, tokens(rv.T), id);
    assert.equal(r.amount, rubEstimate(rv.byAgent.gigacode.rub), id);
  }
  assert.equal(gigaRow(light, [], now, "invalid").shortPeriod, "7d");
  assert.equal(gigaRow(light, [], shiftDay(now, 1), "today").value, "0");
});

test("calendar quarter includes older GigaCode sessions without displacing the recent shortlist", t => {
  const { history, run } = fixture(t);
  const at = +new Date(2026, 9, 1);
  history([record("outside", "/demo", { [qwen]: usage }, at - 1),
    record("first", "/demo", { [qwen]: usage }, at), record("today", "/demo", { [qwen]: usage })]);
  const doc = run();
  assert.deepEqual(doc.top.map(s => s.last), [now]);
  assert.deepEqual(doc.quarterTop.map(s => s.last), [at]);
  const data = prepare([{ doc, machine: null }], now);
  const rv = rangeView(data, "calendar-quarter", null, now, []);
  assert.equal(rv.biggest.length, 2);
  assert.equal(rv.byAgent.gigacode.stats.sessions, 2);
  assert.equal(gigaCharts(rv)[0].series.at(-1), 3200000);
  assert.equal(rv.byAgent.gigacode.rub, 69.2);
  assert.equal(rangeView(data, "calendar-month", null, now, []).biggest.length, 1);
  assert.equal(rangeView(data, "all", null, now, []).biggest.length, 1);
});

test("GigaCode charts share the dashboard slots, project filter and weighted totals", t => {
  const { history, run } = fixture(t);
  const unpriced = record("b", "/home/demo/two", { CodeChat: model(2, 500000, 0, 0, 10000) });
  unpriced.tools = { totalCalls: 1, totalSuccess: 0, totalFail: 1 };
  history([record("a", "/home/demo/one", { [qwen]: usage, CodeChat: model(1, 0, 0, 0, 1000) }, shiftDay(now, -2)), unpriced]);
  const data = prepare([{ doc: run(), machine: null }], now);
  const rv = rangeView(data, "week", null, now, []);
  const [tokens, requests, cost, calls, cache, success, latency] = gigaCharts(rv);
  assert.deepEqual(tokens.values, [0, 0, 0, 0, 1600000, 0, 500000]);
  assert.deepEqual(requests.values, [0, 0, 0, 0, 10, 0, 2]);
  assert.equal(cost.id, "cost");
  assert.deepEqual(cost.values.slice(4), [34.6, null, null]);
  assert.deepEqual(cost.series.slice(4), [34.6, 34.6, 34.6]);
  assert.deepEqual(tokens.series.slice(4), [1600000, 1600000, 2100000]);
  assert.deepEqual(calls.series.slice(4), [4, 4, 5]);
  assert.equal(rv.bars[4].giga.sessions, 1);
  assert.equal(rv.bars[4].giga.calls, 4);
  assert.deepEqual(cache.series, cache.values);
  assert.deepEqual(cache.values.slice(4), [40, null, 0]);
  assert.deepEqual(success.values.slice(4), [75, null, 0]);
  assert.deepEqual(latency.values.slice(4), [2000, null, 5000]);
  assert.deepEqual([cache.total, success.total, latency.total], [30, 60, 2500]);
  const filtered = rangeView(data, "week", rv.projects[1].key, now, []);
  const tools = gigaCharts(filtered)[2];
  assert.equal(tools.id, "tools");
  assert.equal(tools.total, 1);
  assert.equal(tools.values[6], 1);
  assert.equal(gigaCharts(filtered).find(c => c.id === "success").total, 0);
  const today = gigaCharts(rangeView(data, "day", null, now, []));
  assert.equal(today[0].values.length, 24);
  assert.equal(today[0].values[23], 500000);
  assert.equal(today[1].total, 2);
});

test("empty GigaCode charts follow every range without inventing model usage, prices or rates", () => {
  const data = prepare([], now);
  for (const { id } of RANGES) {
    const rv = rangeView(data, id, null, now, []);
    const charts = gigaCharts(rv);
    assert.deepEqual(charts.map(c => c.id), ["tokens", "requests", "tools"]);
    for (const chart of charts) {
      assert.equal(chart.total, 0);
      assert.equal(chart.peak, 0);
      assert.deepEqual(chart.series, rv.bars.map(() => 0));
    }
    assert.deepEqual(gigaMetrics(gigaSummary(rv).stats), []);
    assert.equal(rv.byAgent.gigacode, undefined);
  }
});

test("GigaCode joins the shared chart row and narrow switcher without a quota or forecast", t => {
  const { history, run } = fixture(t);
  history([record("one", "/demo", { [qwen]: usage }, shiftDay(now, -2)),
    record("two", "/demo", { [qwen]: usage })]);
  const rv = rangeView(prepare([{ doc: run(), machine: null }], now), "week", null, now, []);
  const state = {};
  const { cx } = events();
  const handlers = new Map(), labels = [], attached = new WeakSet();
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, method) => (arg, cb) => {
      assert.ok(!attached.has(node), "GPUI elements cannot change after being attached");
      if (method === "id") id = arg;
      if (method === "when" && arg) cb(node);
      if (method === "on_click" || method === "on_mouse_move") handlers.set(id, arg);
      if (method === "child") {
        if (typeof arg === "string") labels.push(arg);
        else { assert.ok(!attached.has(arg)); attached.add(arg); }
      }
      return node;
    } });
    return node;
  }
  const open = () => {
    const panel = view(new URL("main.js", import.meta.url), {
      AGENT_LIST, HOUR_MS, MONTHS, WEEKDAYS, YEAR_WEEKS, RANGES, tokens, clock, GIGACODE_CHARTS,
      agentOn, gigaSummary, gigaCharts, gigaMetrics, gigaTip, rubEstimate, shared: k => state[k], setShared: (k, v) => { state[k] = v; },
      subscriptionName: id => id, settings: () => ({}),
      div: element, h_flex: element, v_flex: element, svg: element, agentIcon: element,
    });
    panel.earlierGroups = panel.earlierMonths = () => [];
    panel.snap = {};
    panel.sizes = { gigacode: { width: 328, height: 150 } };
    panel.shape = () => null;
    panel.ruler = panel.week = panel.side = element;
    const rulers = ["codex", "cursor", "cursor-budget"].map(agent => ({ agent, week: true }));
    panel.reading = () => ({ rulers, weeks: {}, waiting: [], verdicts: [], worst: "codex" });
    return panel;
  };
  const render = (panel, range = rv) => {
    handlers.clear();
    labels.length = 0;
    const lay = panel.fit(range);
    panel.rulers({}, lay);
    if (lay.chart) panel.charts({}, lay);
    return lay;
  };
  const panel = open();
  const today = rangeView(prepare([], now), "today", null, now, []);
  const idle = render(panel, today);
  assert.ok(handlers.has("usage-chart-gigacode"));
  assert.ok(labels.includes("Today · Tokens 0") && labels.includes("0 sessions · 0 requests"));
  assert.ok(labels.includes("Uncached input 0") && labels.includes("Output 0"));
  handlers.get("usage-chart-gigacode")({ local_position: { x: 220 } }, cx);
  render(panel, today);
  assert.ok(labels.includes("Total 0"));
  state[GIGACODE_CHARTS] = false;
  render(panel, today);
  assert.ok(!handlers.has("usage-chart-gigacode"));
  state[GIGACODE_CHARTS] = true;
  state["agent-usage.gigacode"] = false;
  render(panel, today);
  assert.ok(!handlers.has("usage-ruler-gigacode") && !handlers.has("usage-chart-gigacode"));
  delete state["agent-usage.gigacode"];
  const filtered = rangeView(prepare([{ doc: run(), machine: null }], now), "week", "another-project", now, []);
  render(panel, filtered);
  assert.ok(handlers.has("usage-chart-gigacode") && labels.includes("7 days · Tokens 0"));
  const wide = render(panel);
  assert.equal(wide.chart, idle.chart);
  assert.equal(wide.wide, true);
  assert.deepEqual(Array.from(wide.chartAgents), ["codex", "cursor", "cursor-budget", "gigacode"]);
  assert.equal(wide.headlineH, 0);
  assert.ok(!panel.weekly().includes("gigacode"));
  assert.ok(labels.includes("≈₽69.20"));
  handlers.get("usage-chart-gigacode")({ local_position: { x: 220 } }, cx);
  render(panel);
  assert.ok(labels.includes("Total 1.6M") && labels.some(l => l.includes("9 requests · ≈₽34.60")));
  handlers.get("giga-metric-1")({}, cx);
  render(panel);
  assert.ok(labels.includes("API requests"));
  panel.dims = { width: 640, height: 700 };
  assert.equal(render(panel).wide, false);
  assert.ok(!handlers.has("usage-chart-gigacode"));
  handlers.get("usage-ruler-gigacode")({}, cx);
  render(panel);
  assert.ok(handlers.has("usage-chart-gigacode"));
  assert.ok(labels.includes("API requests"));
  handlers.get("usage-ruler-gigacode")({}, cx);
  assert.equal(state[GIGACODE_CHARTS], false);
  render(open());
  assert.ok(handlers.has("usage-ruler-gigacode") && !handlers.has("usage-chart-gigacode"));
  state[GIGACODE_CHARTS] = true;
  render(panel);
  assert.ok(handlers.has("usage-chart-gigacode"));
  state["agent-usage.dashboardLimitsHidden"] = true;
  assert.equal(panel.fit(rv).chart, 0);
  assert.equal(panel.fit(rv).giga, null);
  delete state["agent-usage.dashboardLimitsHidden"];
  panel.reading = () => ({ rulers: [], waiting: [], weeks: {}, verdicts: [] });
  assert.deepEqual(Array.from(render(panel).chartAgents), ["gigacode"]);
  assert.deepEqual(Array.from(render(panel, today).chartAgents), ["gigacode"]);
  assert.ok(handlers.has("usage-chart-gigacode"));
  assert.equal(panel.fit(null).chart, 0);
});

test("unsaved telemetry fills gaps on a full scan and yields to the CLI record", t => {
  const { history, run, chats, home } = fixture(t);
  const event = (name, e) => ({ type: "system", subtype: "ui_telemetry", sessionId: "session-private",
    timestamp: new Date(now).toISOString(), cwd: "/home/demo/one", systemPayload: { uiEvent: { "event.name": "qwen-code." + name, ...e } } });
  const content = [
    { type: "user", sessionId: "session-private", timestamp: new Date(now - 6000).toISOString(), cwd: "/home/demo/one", message: "private text" },
    event("api_response", { model: qwen, input_token_count: 220, output_token_count: 60, cached_content_token_count: 20,
      duration_ms: 400, thoughts_token_count: 15, response_text: "private answer" }),
    event("api_error", { model: qwen, duration_ms: 200, error_message: "private error" }),
    event("tool_call", { function_name: "edit", success: true, duration_ms: 320, function_args: "private args", metadata: { model_added_lines: 12 } }),
  ];
  writeFileSync(join(chats, "session-private.jsonl"), content.map(r => JSON.stringify(r)).join("\n"));
  save(join(chats, "other.ledger.jsonl"), [ { ...content[1], sessionId: "ignored" } ]);
  assert.equal(run("--limits").gigacode, undefined);
  const doc = run();
  assert.equal(doc.rows.length, 1);
  assert.equal(doc.rows[0].n, 2);
  assert.equal(doc.rows[0].giga.latencyMs, 600);
  assert.equal(doc.rows[0].giga.session.durationMs, 6000);
  assert.equal(doc.rows[0].giga.session.added, 12);
  assert.equal(doc.gigacode[0].T, 280);
  assert.deepEqual(run("--limits").gigacode, doc.gigacode);
  assert.equal(gigaRow(run("--limits").gigacode, [], now, "today", gigaRates({ [qwen]: 100 })).amount, "≈₽0.03");
  assert.doesNotMatch(JSON.stringify(doc), /private/);
  assert.doesNotMatch(readFileSync(join(home, ".local/state/herdr-usage/gigacode.json"), "utf8"), /private|qwen|\/one/);
  history([record("session-private", "/home/demo/one", { [qwen]: usage })]);
  assert.equal(run("--limits").gigacode[0].T, 1600000);
  assert.equal(run().rows.length, 1);
});

const response = (at, input, output = 0) => JSON.stringify({
  type: "system", subtype: "ui_telemetry", sessionId: "hidden-session", timestamp: new Date(at).toISOString(), cwd: "/home/demo/app",
  systemPayload: { uiEvent: { "event.name": "qwen-code.api_response", model: qwen,
    input_token_count: input, output_token_count: output, response_text: "secret answer" } },
}) + "\n";

test("live reads handle partial writes, rewrites, resumed snapshots and settlement exactly once", t => {
  const { run, chats, history, home } = fixture(t);
  const file = join(chats, "hidden-session.jsonl");
  const read = () => run("--gigacode-live");
  const total = d => d.gigacode?.reduce((n, row) => n + row.T, 0) ?? 0;
  writeFileSync(file, response(now - 9000, 100, 10));
  const first = read();
  assert.equal(total(first), 110);
  assert.equal(first.gigaWatch, true);
  assert.equal(first.limits, undefined);
  const next = response(now - 7000, 300, 20);
  appendFileSync(file, next.slice(0, 85));
  assert.equal(read().gigaRevision, first.gigaRevision);
  const cache = () => readFileSync(join(home, ".local/state/herdr-usage/gigacode-chats.json"), "utf8");
  assert.equal(Object.values(JSON.parse(cache()).chats)[0].offset, Buffer.byteLength(response(now - 9000, 100, 10)));
  appendFileSync(file, next.slice(85));
  const poll = run("--limits", "--gigacode-live");
  assert.equal(total(poll), 430);
  assert.equal(poll.gigaDetail.rows[0].n, 2);
  assert.equal(total(read()), 430);
  assert.equal(total(run()), 430);
  assert.doesNotMatch(cache() + JSON.stringify(poll), /hidden-session|secret answer/);
  const saved = (at, n, tok) => record("hidden-session", "/home/demo/app", { [qwen]: model(n, tok, 0, 0, 0) }, at);
  history([saved(now - 6000, 2, 450)]);
  assert.equal(total(read()), 450);
  appendFileSync(file, response(now - 4000, 50));
  const resumed = read();
  assert.equal(total(resumed), 500);
  assert.equal(resumed.top[0].tok, 500);
  assert.equal(resumed.sessions[0].n, 1);
  assert.equal(resumed.rows[0].n, 3);
  assert.equal(total(run("--limits")), 500);
  history([saved(now - 6000, 2, 465)]);
  assert.equal(total(read()), 515);
  history([saved(now - 2000, 3, 500)]);
  assert.equal(total(read()), 500);
  writeFileSync(file, response(now - 1000, 12));
  assert.equal(total(read()), 512);
  assert.equal(total(run("--no-state", "--gigacode-live")), 512);
  assert.equal(total(run("--no-gigacode", "--gigacode-live")), 0);
  appendFileSync(file, response(now + 1000, 23));
  assert.equal(total(read()), 512);
  assert.equal(total(run("--gigacode-live", "--now", String(now + 2000))), 535);
});

test("the live dashboard replaces local sessions, keeps remote rows and recomputes project filters", async t => {
  const { run, chats, history } = fixture(t);
  const file = join(chats, "hidden-session.jsonl");
  writeFileSync(file, response(now - 3000, 100));
  history([record("other", "/home/demo/second", { [qwen]: usage })]);
  const doc = run();
  const data = prepare([{ doc, machine: null }, { doc, machine: "box" }], now - 1);
  appendFileSync(file, response(now - 1000, 25));
  const liveDoc = run("--gigacode-live");
  const { cx, settle } = events();
  const panel = view(new URL("main.js", import.meta.url), {
    AGENT_LIST, HOUR_MS, MONTHS, WEEKDAYS, YEAR_WEEKS, RANGES, tokens, withLiveGiga, rangeView, yearView, agentOn, shared: () => undefined,
  });
  const project = data.rows.find(r => r.m == null && r.T === 100).p;
  Object.assign(panel, { data, liveDoc, range: "today", filter: project, gigaAt: now - 1,
    snap: { claims: [], ranges: {} }, active: () => true, pending: new Set(), shapes: new Map(), version: 1 });
  panel.followGiga(cx, true);
  await settle();
  const scoped = panel.ensure(cx);
  assert.equal(scoped.T, 125);
  assert.equal(scoped.sessions, 1);
  assert.equal(scoped.byAgent.gigacode.stats.requests, 2);
  panel.filter = null;
  panel.range = "week";
  panel.ensure(cx);
  await settle();
  const w = panel.ensure(cx);
  assert.equal(w.T, 3200225);
  assert.equal(w.byAgent.gigacode.stats.sessions, 4);
  assert.deepEqual(w.machines.map(m => m.T), [1600125, 1600100]);
  assert.equal(panel.snap.year.records.busiest.T, w.T);
  panel.followGiga(cx, true);
  await settle();
  assert.equal(panel.version, 2);
});

test("chat bursts wake only the local collector and cancelling drops queued events", async () => {
  const runs = [], delivered = [], tasks = [], delays = [];
  let fire, resume, active = true;
  const host = {
    home: () => "/test", appHome: () => "/app", app: () => ({ active }),
    watchFolder(root) {
      assert.equal(root, "/test/.gigacode");
      const p = new Promise(resolve => { fire = resolve; });
      p.cancel = () => fire([]);
      return p;
    },
    exec: async (cmd, args) => { runs.push([cmd, ...args]); return { code: 0, stdout: '{"at":42}' }; },
  };
  const cx = {
    spawn(fn) { tasks.push(fn(cx)); },
    sleep(ms) { delays.push(ms); return new Promise(resolve => { resume = resolve; }); },
  };
  const { watchGiga } = functionsFrom(new URL("gigacode-live.js", import.meta.url), host, ["watchGiga"]);
  const watch = watchGiga(cx, true, "/bin/node", () => true, doc => delivered.push(doc.at));
  const signal = async file => { fire(["/test/.gigacode/" + file]); await new Promise(resolve => setImmediate(resolve)); };
  await signal("audit.log");
  await signal("projects/a/chats/read.ledger.jsonl");
  assert.deepEqual(delays, []);
  await signal("projects/a/chats/read.jsonl");
  await signal("projects/a/chats/read.jsonl");
  await signal("usage_record.jsonl");
  assert.deepEqual(delays, [3000]);
  resume();
  await tasks.at(-1);
  assert.deepEqual(runs, [["/bin/node", "/app/mods/agent-usage/collect.mjs", "--gigacode-live"]]);
  assert.deepEqual(delivered, [42]);
  active = false;
  await signal("usage_record.jsonl");
  resume();
  await tasks.at(-1);
  active = true;
  await signal("projects/a/chats/read.jsonl");
  watch.cancel();
  resume();
  await Promise.all(tasks);
  assert.equal(runs.length, 1);
});

test("the widget shares only totals, ignores an older poll and releases the watch when collection stops", async () => {
  const state = {}, { cx, settle } = events();
  const counts = T => [{ d: dayString(now), sessions: 1, n: 1, T }];
  let send, running, stops = 0;
  const panel = view(new URL("glance.js", import.meta.url), {
    limitRows, gigaRow, quotaPrefs, settingsSources, agentOn, quotaAgentsOn, POLL_SOURCES,
    shared: k => state[k], setShared: (k, value) => { state[k] = value; },
    layoutOptions: () => ({}), checking: () => true, app: () => ({}),
    Date: class extends Date { static now() { return now; } },
    watchGiga(_, folder, node, enabled, receive) {
      send = receive;
      running = enabled;
      return { folder, node, cancel() { stops++; } };
    },
  });
  panel.init(cx, "side");
  panel.timer = {};
  panel.look = async () => {};
  const doc = { at: now - 5000, gigaWatch: true, gigaNode: "/bin/node", gigacode: counts(3000),
    gigaRevision: "old", gigaDetail: { rows: [] } };
  panel.observeGiga(cx, doc);
  assert.ok(running());
  send({ at: now, gigaRevision: "new", gigacode: counts(5000), rows: [{ project: "private" }] }, cx);
  panel.observeGiga(cx, doc);
  panel.publishSources(doc, doc.at);
  assert.equal(panel.liveDoc.rows[0].project, "private");
  assert.equal(panel.compactRows(now)[0].value, "5k");
  assert.doesNotMatch(JSON.stringify(state), /private|gigaNode|gigaDetail/);
  state["agent-usage.gigacode"] = false;
  assert.equal(running(), false);
  panel.follow(cx);
  await settle();
  assert.equal(stops, 1);
  assert.equal(panel.liveDoc, null);
});

test("the widget shows activity without a quota, replaces local totals, expires dates and honors Collection", async () => {
  const local = [{ d: dayString(now), n: 3, sessions: 2, T: 3000 }];
  const remote = [{ d: dayString(shiftDay(now, -6)), n: 4, sessions: 1, T: 7000, billable: { [fnv("qwen4-35b")]: 7000 } }];
  const state = { "agent-usage.limits": { at: now, gigacode: local, gigaRemote: remote } };
  const argv = [];
  const { cx } = events();
  const panel = view(new URL("glance.js", import.meta.url), {
    limitRows, gigaRow, quotaPrefs, settingsSources, quotaAgentsOn, POLL_SOURCES,
    shared: k => state[k], setShared: (k, value) => { state[k] = value; },
    layoutOptions: () => ({}), checking: () => true, app: () => ({}), appHome: () => "/test",
    exec: async (_, args) => { argv.push(args); return { code: 0, stdout: "{}" }; },
    Date: class extends Date { static now() { return now; } },
  });
  panel.init(cx, "side");
  const [row] = panel.shown;
  assert.equal(hasQuota("gigacode"), false);
  assert.equal(row.value, "10k");
  assert.equal(row.words, "3 sessions · 7 requests");
  assert.equal(row.amount, "≈₽0.24");
  state[GIGA_RATES] = { "Qwen4-35B": 10 };
  assert.equal(panel.compactRows(now)[0].amount, "≈₽0.07");
  state[GIGA_PERIOD] = "today";
  assert.equal(panel.compactRows(now)[0].value, "3k");
  assert.equal(panel.compactRows(now)[0].shortPeriod, "Today");
  delete state[GIGA_PERIOD];
  assert.doesNotMatch(panel.tip(row), /reset|% used/);
  assert.equal(panel.compactRows(shiftDay(now, 1))[0].value, "3k");
  assert.equal(panel.compactRows(shiftDay(now, 7))[0].value, "0");
  panel.publishSources({ gigacode: [{ ...local[0], T: 5000 }] }, now + 1);
  assert.equal(panel.compactRows(now)[0].value, "12k");
  state[GIGACODE_CHARTS] = false;
  assert.equal(panel.compactRows(now)[0].value, "12k");
  state[HIDDEN_QUOTAS] = { gigacode: true };
  assert.equal(panel.compactRows(now).length, 0);
  state["agent-usage.simpleMode"] = true;
  assert.equal(panel.compactRows(now).length, 0);
  delete state[HIDDEN_QUOTAS];
  assert.equal(panel.compactRows(now)[0].value, "5k");
  state["agent-usage.gigacode"] = false;
  assert.equal(panel.compactRows(now).length, 0);
  panel.prefs = quotaPrefs(k => state[k]);
  await panel.readLimits(() => true);
  assert.ok(argv[0].includes("--no-gigacode"));
});
