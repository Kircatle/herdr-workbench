import { dayString, gigaStart, gigaSummary, tokens, RANGES } from "./reduce.js";
import { gigaPrices } from "./gigacode-prices.js";
import { span } from "./limits.js";

export const rubEstimate = value => value == null ? "" : "≈₽" + value.toFixed(2);
export const GIGA_PRICE_NOTE = "Estimated at the current GigaCode rates.\nExcludes cached input and models without a price.";
const MISSING_PRICE = "Set missing prices in Subscriptions → Set up GigaCode.";

const rate = (part, total) => (100 * part / total).toFixed(1) + "%";
const seconds = ms => (ms / 1000).toFixed(1) + "s";
const count = (n, unit) => n + " " + unit + (n === 1 ? "" : "s");
const exact = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function gigaMetrics(s) {
  return [
    s.input && rate(s.cached, s.input) + " cache hit",
    s.calls && rate(s.success, s.calls) + " tool success",
    s.requests && seconds(s.latencyMs / s.requests) + " avg latency",
  ].filter(Boolean);
}

// Totals accumulate like the quota charts. Rates and latency describe just
// their interval. Missing observations leave gaps, including next to a real 0%.
export function gigaCharts(rv) {
  const group = gigaSummary(rv);
  const chart = (id, title, value, format, cumulative = false) => {
    const values = rv.bars.map(b => value(b.giga, b.rub));
    const total = value(group.stats, group.rub);
    let sum = 0;
    const series = cumulative ? values.map(v => sum += v ?? 0) : values;
    const percent = format === pct;
    const peak = percent ? 100 : series.reduce((max, v) => Math.max(max, v ?? 0), 0);
    return { id, title, values, series, total, peak, format, cumulative, percent };
  };
  const pct = v => v.toFixed(1) + "%";
  return [
    chart("tokens", "Tokens", s => s ? s.input + s.output : 0, tokens, true),
    chart("requests", "API requests", s => s?.requests ?? 0, exact, true),
    chart("cost", "Est. cost", (_s, rub) => rub ?? null, rubEstimate, true),
    chart("tools", "Tool calls", s => s?.calls ?? 0, exact, true),
    chart("cache", "Cache hit", s => s?.input ? 100 * s.cached / s.input : null, pct),
    chart("success", "Tool success", s => s?.calls ? 100 * s.success / s.calls : null, pct),
    chart("latency", "Avg latency", s => s?.requests ? s.latencyMs / s.requests : null, seconds),
  ].filter(c => c.total != null);
}

export function gigaTip(name, s, rub) {
  const duration = s.durationMs < 60000 ? seconds(s.durationMs) : span(s.durationMs)
    + (s.durationMs >= 86400000 ? " " + Math.floor(s.durationMs / 60000) % 60 + "m" : "");
  return [
    name + " · " + count(s.requests, "request") + " · " + exact(s.input + s.output) + " tokens",
    s.sessions && count(s.sessions, "session") + " · " + duration + " total",
    exact(s.input) + " input · " + exact(s.output) + " output · " + exact(s.thoughts) + " reasoning",
    gigaMetrics(s).join(" · "),
    rub != null ? rubEstimate(rub) + " · " + GIGA_PRICE_NOTE : s.requests && MISSING_PRICE,
    s.calls && `${count(s.calls, "tool call")} · ${s.success} succeeded · ${s.calls - s.success} failed`,
    ...(s.tools ?? []).map(t => `${t.name} · ${count(t.calls, "call")} · ${rate(t.success, t.calls)} · ${seconds(t.ms)}`),
    s.sessions && `Lines changed  +${s.added}  −${s.removed}`,
  ].filter(Boolean).join("\n");
}

// A fresh local poll replaces the local part of the last dashboard scan.
// Recheck dates even when the panel has been asleep across midnight.
export function gigaRow(local, remote, now, period = "week", rates) {
  const range = RANGES.find(r => r.id === period) ?? RANGES.find(r => r.id === "week");
  const start = gigaStart(range.id, now), first = start == null ? null : dayString(start);
  const today = dayString(now), prices = gigaPrices(rates, true);
  let sessions = 0, n = 0, T = 0, rub, unpriced = 0;
  for (const day of [...local, ...remote]) {
    if ((first && day.d < first) || day.d > today) continue;
    if (range.id === "day" && (day.hour == null || day.hour < start || day.hour > now)) continue;
    sessions += day.sessions; n += day.n; T += day.T;
    for (const [id, count] of Object.entries(day.billable ?? {})) {
      const rate = prices.get(id);
      if (rate != null) rub = (rub ?? 0) + count * rate / 1e6;
      else unpriced += count;
    }
  }
  if (!local.length && !remote.length) return null;
  const counts = count(sessions, "session") + " · " + count(n, "request");
  const amount = rubEstimate(rub);
  const shortPeriod = { day: "24h", week: "7d", month: "30d" }[range.id] ?? range.label;
  const title = `GigaCode · ${range.label} · ${exact(T)} tokens`;
  return { agent: "gigacode", label: "GigaCode", activity: true, value: tokens(T), amount,
    period: range.label, shortPeriod,
    words: counts, tip: [title, counts, amount && amount + " · " + GIGA_PRICE_NOTE,
      unpriced && exact(unpriced) + " uncached tokens without a price. " + MISSING_PRICE,
      remote.length && "Includes connected machines from the last dashboard refresh."].filter(Boolean).join("\n") };
}
