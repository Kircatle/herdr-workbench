// Read the same local, display-only snapshot as the Agents panel. No account
// identifiers, authentication material or transcript text enter Agent Usage.
import { agentOn, CURSOR_QUOTA_NETWORK } from "./usage-agents.js";

const PANEL = "agents-limits.cursor";
const OWN = "agent-usage.cursorReading";
const DAY = 86_400_000;
const PERIOD = 5 * 60_000;

function previousMonth(end) {
  const d = new Date(end);
  const day = d.getUTCDate();
  d.setUTCDate(0);
  d.setUTCDate(Math.min(day, d.getUTCDate()));
  return d.getTime();
}

const dollars = cents => "$" + (cents / 100).toFixed(2).replace(/\.00$/, "");

// A complete reconciled series is the only evidence for zero-spend days.
// A missing page, a legacy snapshot or a reset must never draw a spike.
function paidHistory(history, start, at, used, limit) {
  const points = history?.points;
  if (!Array.isArray(points) || points.length > 800) return {};
  let last = start - 1, sum = 0;
  const trail = [[start, 0]];
  for (const point of points) {
    if (!Array.isArray(point)) return {};
    const [time, cents] = point;
    if (!Number.isSafeInteger(time) || time <= last || time > at || !Number.isFinite(cents) || cents < sum) return {};
    last = time;
    sum = cents;
    trail.push([time, Math.min(100, Math.round(cents) * 100 / limit)]);
  }
  if (Math.round(sum) !== used) return {};
  return { trail, history };
}

// The signed-in team member's on-demand spend is independent of the plan.
// Keep its own cycle and cap. An absent report never means a zero balance.
function teamBudget(value, at) {
  if (!value) return null;
  const { usedCents, limitCents } = value;
  if (!Number.isSafeInteger(usedCents) || usedCents < 0 || !Number.isSafeInteger(limitCents) || limitCents <= 0) return null;
  const resets = Math.round(value.reset * 1000);
  if (!Number.isSafeInteger(resets) || resets <= at || resets > at + 32 * DAY) return null;
  const reported = Math.round(value.start * 1000);
  const start = reported > 0 && reported <= at && resets - reported <= 32 * DAY
    ? reported : Math.min(previousMonth(resets), at);
  const cap = dollars(limitCents);
  const left = dollars(Math.max(0, limitCents - usedCents)) + " left";
  const summary = dollars(usedCents) + " of " + cap + " · " + left;
  return { at, start, resets, usedCents, limitCents, cap, left, summary,
    trail: null, ...paidHistory(value.history, start, at, usedCents, limitCents),
    pct: Math.min(100, usedCents * 100 / limitCents), monthly: true, source: "Cursor CLI" };
}

export function cursorReading(snapshot, now = Date.now()) {
  if (!Number.isFinite(snapshot?.at) || !Array.isArray(snapshot.windows)) return null;
  const at = Math.round(snapshot.at * 1000);
  if (at <= 0 || at > now + 60_000) return null;
  const readings = [];
  for (const w of snapshot.windows) {
    if (!Number.isFinite(w?.left) || w.left < 0 || w.left > 100 || !Number.isFinite(w.reset)) continue;
    const resets = Math.round(w.reset * 1000);
    if (resets <= at || resets > at + 32 * DAY) continue;
    const reported = Math.round(snapshot.start * 1000);
    // Team reports can supply only the next reset. Infer the previous billing
    // date in UTC, clamping the 29th–31st in shorter months.
    const start = reported > 0 && reported <= at && resets - reported <= 32 * DAY
      ? reported : Math.min(previousMonth(resets), at);
    const pool = ["Auto", "API"].includes(w.label) ? w.label : null;
    const pct = Math.round((100 - w.left) * 100) / 100;
    readings.push({ at, pct, start, resets, pool, monthly: true, source: "Cursor CLI" });
  }
  // If the plan exposes two independent pools, report the most used one.
  // A percentage must never be added to another percentage.
  const live = readings.filter(r => r.resets > now);
  const included = (live.length ? live : readings).sort((a, b) => b.pct - a.pct)[0];
  const budget = teamBudget(snapshot.teamSpend, at);
  return budget ? { at, ...included, budget } : included ?? null;
}

export function cursorPrefs(shared) {
  if (!agentOn(shared, "cursor")) return {};
  const cursorOnline = shared(CURSOR_QUOTA_NETWORK) === true;
  const panel = cursorReading(shared(PANEL));
  const own = cursorOnline ? shared(OWN) : null;
  // Never combine two account snapshots. Switching logins drops the old cap.
  const latest = own && (!panel || panel.at < own.at) ? own : panel;
  const cursor = latest?.pct != null ? latest : null;
  const cursorBudget = latest?.budget ?? null;
  let cursorNotice = null;
  if (!cursor && !cursorBudget) {
    const last = (shared("agent-usage.onlineChecks") ?? []).find(c => c.id === "cursor" && !c.host);
    cursorNotice = !cursorOnline ? "Waiting for CLI" : last?.ok === false ? "Check sign-in" : "Awaiting reading";
  }
  return { cursorOnline, cursor, cursorBudget, cursorNotice };
}

export async function checkCursor({ shared, setShared, exec, appHome, beginCheck, current, manual = false }) {
  const allowed = () => current() && agentOn(shared, "cursor") && shared(CURSOR_QUOTA_NETWORK) === true;
  if (!allowed()) return;
  const last = (shared("agent-usage.onlineChecks") ?? []).find(c => c.id === "cursor" && !c.host);
  const now = Date.now();
  if (last && last.ok == null && now - last.started < 20_000) return;
  const prefs = cursorPrefs(shared);
  if (!manual && now - Math.max(last?.started ?? 0, prefs.cursor?.at ?? prefs.cursorBudget?.at ?? 0) < PERIOD) return;
  const finish = beginCheck(shared, setShared, "cursor");
  let reading = null;
  try {
    const helper = appHome() + "/mods/agents-limits/limits.py";
    const result = await exec("python3", ["-IB", helper, "cursor"], { timeout: 16_000 });
    if (result.code === 0) reading = cursorReading(JSON.parse(result.stdout));
  } catch {} // Status is shown in Subscriptions, never expose command output.
  if (!allowed() || !finish(reading)) return;
  if (reading) setShared(OWN, reading);
}
