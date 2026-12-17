// GigaCode uses one RUB rate for uncached input and output. Keep prices in
// the app so changing them also reprices past usage and remote counters.
import { fnv } from "./remote-run.js";

export const GIGA_RATES = "agent-usage.gigacodeRates";
export const GIGA_PERIOD = "agent-usage.gigacodePeriod";

export const GIGA_DEFAULTS = [
  ["Qwen4-35B", 34, "qwen4-35b-a3b-fp8"],
  ["Qwen3.8-Flash-Next", 34.6, "qwen3.8-flash-next-fp8"],
  ["GLM-5.3-Flash", 34.6],
  ["GigaChat-4", 50.8],
  ["DeepSeek-V4.1-Flash-1214", 60.9],
];

// The picker adds the context size. Usage logs may use a deployment ID.
const aliases = new Map();
for (const [name, , ...ids] of GIGA_DEFAULTS) {
  for (const id of [name, ...ids]) aliases.set(id.toLowerCase(), name);
}
export function gigaName(id) {
  const name = id.trim().replace(/-262k$/i, "");
  return aliases.get(name.toLowerCase()) ?? name;
}

export function gigaRates(saved) {
  const rates = new Map(GIGA_DEFAULTS.map(([name, rate]) => [name, rate]));
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    for (const [id, price] of Object.entries(saved)) {
      const name = gigaName(id);
      if (name && Number.isFinite(price) && price >= 0) rates.set(name, price);
    }
  }
  return Object.fromEntries(rates);
}

export function gigaPrices(rates = gigaRates(), anonymous = false) {
  const prices = new Map();
  for (const [name, rate] of Object.entries(rates)) {
    const key = name.toLowerCase();
    prices.set(anonymous ? fnv(key) : key, rate);
  }
  if (anonymous) for (const [id, name] of aliases) prices.set(fnv(id), rates[name]);
  return prices;
}

export function gigaCost(prices, model, billable) {
  const rate = prices.get(gigaName(model).toLowerCase());
  return rate == null ? undefined : billable * rate / 1e6;
}
