import test from "node:test";
import assert from "node:assert/strict";
import { cursorReading, cursorPrefs, checkCursor } from "./cursor.js";
import { CURSOR_QUOTA_NETWORK } from "./usage-agents.js";
import { widgetRows, limitRows } from "./limits.js";
import { weekView } from "./reduce.js";
import { quotaPrefs, beginCheck, HIDDEN_QUOTAS, quotaFlags } from "./subscriptions.js";
import { events, functionsFrom } from "../../../../tests/mod-view.mjs";

const day = 86_400_000;
const now = Date.now();
const reset = now + 5 * day;
const report = (left, at = now, end = reset) => ({at: at/1000, windows: [{left, reset: end/1000}]});
const key = "agents-limits.cursor";

test("Cursor converts seconds and percentage remaining, with real zero and exhausted limits", () => {
  assert.equal(cursorReading(report(100)).pct, 0);
  assert.equal(cursorReading(report(0)).pct, 100);
  const r = cursorReading(report(71.625));
  assert.equal(r.at, now);
  assert.equal(r.resets, reset);
  assert.equal(r.pct, 28.38);
  for (const left of [undefined, NaN, null, "30", -1, 110]) assert.equal(cursorReading(report(left)), null);
  for (const end of [null, now, now+42*day]) assert.equal(cursorReading(report(11, now, end)), null);
});
test("billing cycles use the reported start or clamp the prior month in UTC", () => {
  const end = Date.UTC(2028,2,31,1,20);
  const at = end-10*day, r = report(60,at,end);
  assert.equal(cursorReading(r,at).start,Date.UTC(2028,1,29,1,20));
  r.start=(at-3*day)/1000;
  assert.equal(cursorReading(r,at).start,at-3*day);
});
test("Auto and API stay separate and the most used active pool is named", () => {
  const r = report(71);
  r.windows[0].label = "API";
  r.windows.push({ label: "Auto", left: 14, reset: reset/1000 });
  const result = cursorReading(r);
  assert.equal(result.pct,86);
  assert.equal(result.pool,"Auto");
});
test("the widget, compact view and monthly graph show the same quota and no project spending", () => {
  const state = { [key]: report(68) };
  const prefs = () => quotaPrefs(k=>state[k]);
  const rows = (f,time=now) => f(null,null,time,null,null,[],prefs());
  for (const f of [widgetRows,limitRows]) {
    const [q] = rows(f);
    assert.equal(q.agent,"cursor");
    assert.equal(q.pct,32);
    assert.equal(q.month,true);
    assert.equal(rows(f,reset)[0].reset,reset);
  }
  const cursor=prefs().cursor;
  const graph = weekView({rows:[],cursor:{month:cursor,at:now,source:cursor.source}},now,"cursor");
  assert.equal(graph.month,true);
  assert.equal(graph.pct,32);
  assert.equal(graph.tops.at(-1).at(-1),32);
  assert.deepEqual(graph.pts,[]);
  state[HIDDEN_QUOTAS]={cursor:true};
  assert.deepEqual(rows(widgetRows),[]);
  delete state[HIDDEN_QUOTAS];
  state["agent-usage.cursor"]=false;
  assert.deepEqual(rows(limitRows),[]);
});
test("network checks require permission, use the local helper only, and share a five-minute cooldown", async () => {
  let calls=0;
  const state={};
  const opts={ shared:k=>state[k], setShared:(k,v)=>{ state[k]=v; }, appHome:()=>"/app", beginCheck, current:()=>true,
    exec:async (cmd,args,options)=>{
      calls++;
      assert.equal(cmd,"python3");
      assert.deepEqual(args,["-IB","/app/mods/agents-limits/limits.py","cursor"]);
      assert.equal(options.on,undefined);
      return {code:0,stdout:JSON.stringify(report(58))};
    } };
  await checkCursor(opts);
  assert.equal(calls,0);
  state[CURSOR_QUOTA_NETWORK]=true;
  await Promise.all([checkCursor(opts),checkCursor(opts)]);
  await checkCursor(opts);
  assert.equal(calls,1);
  assert.equal(cursorPrefs(opts.shared).cursor.pct,42);
  assert.deepEqual(quotaFlags(["cursor"],quotaPrefs(opts.shared)),[]);
  state[key]=report(98,now+100);
  assert.equal(cursorPrefs(opts.shared).cursor.pct,2);
  state["agent-usage.cursor"]=false;
  await checkCursor({...opts,manual:true});
  assert.equal(calls,1);
  assert.equal(cursorPrefs(opts.shared).cursor,undefined);
});
test("revoked and failed checks cannot inject data or overwrite a panel reading",async()=>{
  const state={ [key]:report(75), [CURSOR_QUOTA_NETWORK]:true };
  const shared=k=>state[k];
  const opts={ shared,setShared:(k,v)=>{state[k]=v},appHome:()=>"/app",beginCheck,current:()=>true,manual:true };
  await checkCursor({...opts,exec:async()=>({code:1,stdout:"invalid"})});
  assert.equal(cursorPrefs(shared).cursor.pct,25);
  await checkCursor({...opts,exec:async()=>{
    state[CURSOR_QUOTA_NETWORK]=false;
    return {code:0,stdout:JSON.stringify(report(12))};
  }});
  assert.equal(state["agent-usage.cursorReading"],undefined);
  assert.equal(cursorPrefs(shared).cursor.pct,25);
});

const team = (usedCents = 7525, limitCents = 10000) => ({
  usedCents, limitCents, start: (now - 13 * day) / 1000, reset: (now + 18 * day) / 1000
});
test("team spend is a second monthly allowance independent of included plan usage", () => {
  const state = { [key]: { ...report(100), teamSpend: team() } };
  const prefs = () => quotaPrefs(k => state[k]);
  for (const f of [widgetRows, limitRows]) {
    const read = (time = now) => f(null, null, time, null, null, [], prefs());
    const [included, paid] = read();
    assert.equal(included.pct, 0);
    assert.equal(paid.agent, "cursor-budget");
    assert.equal(paid.pct, 75);
    assert.equal(paid.label, "Cursor $100");
    assert.equal(paid.summary, "$75.25 of $100 · $24.75 left");
    assert.equal(paid.resets, now + 18 * day);
    assert.equal(read(reset)[0].reset, reset);
    assert.equal(read(reset)[1].pct, 75);
    assert.equal(read(now + 18 * day)[1].reset, now + 18 * day);
    state[HIDDEN_QUOTAS] = { cursor:true };
    assert.deepEqual(read(), []);
    delete state[HIDDEN_QUOTAS];
  }
  state["agent-usage.cursor"] = false;
  assert.equal(prefs().cursorBudget, undefined);
});
test("budget follows the current member only, including zero, cap changes, and overage", () => {
  const input = { [key]: { ...report(81), windows: [], teamSpend: team(0, 5000) } };
  const get = () => cursorPrefs(k => input[k]);
  assert.equal(get().cursor, null);
  assert.equal(get().cursorBudget.left, "$50 left");
  assert.equal(get().cursorBudget.pct, 0);
  input[key].teamSpend = team(7020, 5000);
  assert.equal(get().cursorBudget.left, "$0 left");
  assert.equal(get().cursorBudget.pct, 100);
  assert.equal(get().cursorBudget.summary, "$70.20 of $50 · $0 left");
  input[CURSOR_QUOTA_NETWORK] = true;
  input["agent-usage.cursorReading"] = cursorReading(report(14,now + 5));
  assert.equal(get().cursorBudget, null);
  assert.equal(get().cursor.pct, 86);
});
test("no budget is invented for incomplete reports", () => {
  for (const teamSpend of [null,team(-2),team(0,0),team(1,null),{...team(),reset:null}]) {
    assert.equal(cursorReading({ ...report(98), teamSpend }).budget, undefined);
  }
});

test("temporary team failures keep the last verified spend and its time while the plan advances", async () => {
  const state = { [CURSOR_QUOTA_NETWORK]: true };
  const shared = k => state[k];
  const setShared = (k, v) => { state[k] = v; };
  const teamKey = "a".repeat(64);
  const poll = snapshot => checkCursor({
    shared, setShared, appHome: () => "/app", beginCheck, manual: true, current: () => true,
    exec: async () => ({ code: 0, stdout: JSON.stringify({ teamKey, ...snapshot }) }),
  });
  const at = now - 600_000;
  await poll({ ...report(90, at), teamSpend: team() });
  await poll({ ...report(85, at + 300_000), teamUnavailable: true });
  await poll({ ...report(80), teamUnavailable: true });
  const prefs = cursorPrefs(shared);
  assert.equal(prefs.cursor.pct, 20);
  assert.equal(prefs.cursorBudget.at, at);
  const [, paid] = limitRows(null, null, now, null, null, [], prefs);
  assert.equal(paid.label, "Cursor $100");
  assert.equal(paid.old, true);
  assert.match(paid.words, /^\$24\.75 left as of /);
  await poll({ ...report(79, now + 1), teamSpend: team(8000, 15000) });
  assert.equal(cursorPrefs(shared).cursorBudget.left, "$70 left");
  assert.equal(cursorPrefs(shared).cursorBudget.cached, undefined);
  await poll(report(78, now + 2));
  await poll({ ...report(77, now + 3), teamUnavailable: true });
  assert.equal(cursorPrefs(shared).cursorBudget, null);
});

test("Agents and dashboard share a fallback only for a matching member and active paid cycle", async () => {
  const state = {};
  const shared = k => state[k];
  const teamKey = "b".repeat(64);
  const { cx, settle } = events();
  let next;
  const { AgentLimits } = functionsFrom(new URL("../agents-limits/limits.js", import.meta.url), {
    checking: () => false, appHome: () => "/app", setShared: (k, v) => { state[k] = v; },
    exec: async () => ({ code: 0, stdout: JSON.stringify(next) }),
  }, ["AgentLimits"]);
  async function panel(snapshot) {
    next = snapshot;
    new AgentLimits().update([{ app: "Cursor", address: "t1" }], [], cx);
    await settle();
  }
  await panel({ ...report(90, now - 2000), teamKey, teamSpend: team() });
  await panel({ ...report(65), teamKey, teamUnavailable: true });
  assert.equal(cursorPrefs(shared).cursor.pct, 35);
  assert.equal(cursorPrefs(shared).cursorBudget.usedCents, 7525);
  state[CURSOR_QUOTA_NETWORK] = true;
  state["agent-usage.cursorReading"] = cursorReading({ ...report(85, now - 1000), teamKey, teamSpend: team(8000) });
  assert.equal(cursorPrefs(shared).cursorBudget.usedCents, 8000);
  state[CURSOR_QUOTA_NETWORK] = false;
  assert.equal(cursorPrefs(shared).cursorBudget.usedCents, 7525);
  for (const other of [null, "c".repeat(64)]) {
    await panel({ ...report(60), teamKey: other, teamUnavailable: true });
    assert.equal(cursorPrefs(shared).cursorBudget, null);
  }
  await panel({ ...report(60), teamKey, teamUnavailable: true });
  state[key].teamSpend.reset = (now - 1) / 1000;
  assert.equal(cursorPrefs(shared).cursorBudget, null);
});
