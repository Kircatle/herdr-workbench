// Modified for Herdr Workbench. See NOTICE.txt.
// The glance of the limits: the sidebar widget (props `{ role: "side" }`). A click on it opens
// the dialog.
//
// Local GigaCode changes wake a dedicated incremental read. Every TICK, while Herdr is active,
// the widget also reconciles missed events as part of the collector's
// limits step (`collect.mjs --limits`): for Claude, the statusline's cache file, a few hundred
// bytes, and limits.json, so the widget believes what the dialog does, a reset of the limit
// too; without node, they read the cache file and its age themselves. For Copilot, its user
// cache's newest reading (copilot-user-cache.json, a few KB), or the dialog's when newer. Every
// SLOW_POLL, one small `sh` (CODEX_READ) reads recent account observations across Codex
// sessions. The last successful poll survives closing all clients. Every dashboard collection
// publishes its limits to the widget. Its refresh button reads every agent immediately using the
// same light poll. An agent turned off in Agent Usage settings (usage-agents.js) is not read.
// The limits step also reads independent local quota files. Only explicit opt-ins add
// online Codex, Agy or Copilot quota commands to the five-minute poll.
//
// Each quota window has its own forecast. The rail keeps every icon and
// percentage, with the full reading on hover.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { layoutOptions, readTextFile, home, appHome, theme, settings, layout, run, checking, agents, shared, setShared, window as app } from "herdr";
import { exec } from "./exec.js";
import { checkCursor } from "./cursor.js";
import { fromCache, codexLast, codexPick, sampledCodexWeek, limitRows, levelColor, dur } from "./limits.js";
import { agentIcon } from "./usage-icon.js";
import { gigaRow } from "./gigacode.js";
import { watchGiga } from "./gigacode-live.js";
import { QUOTA_AGENTS, agentOn, quotaAgentsOn } from "./usage-agents.js";
import { quotaPrefs, beginCheck, beginCodexCheck, POLL_SOURCES, settingsSources, mergeAgy, codexFiveHour } from "./subscriptions.js";
import { WEEK_MS } from "./pace.js";
import { sh } from "./sh.js";

const usageOn = () => (shared("powertools.features") ?? layoutOptions()).agent_usage !== false;
const CACHE = () => `${home()}/.claude/statusline/.usage-cache.json`;
const COLLECT = () => `${appHome()}/mods/agent-usage/collect.mjs`;
// The state lock can take up to 15 s after any online request has finished.
const LIMITS_TIMEOUT = 20_000, ONLINE_TIMEOUT = 35_000;
const SNAPSHOT = () => `${home()}/.local/state/herdr-usage/view.json`;
const CODEX_SESSIONS = () => `${home()}/.codex/sessions`;
const SIDE_ID = "usage-side", SIDE_H = 62, SIDE_H3 = 84, MAX_ROWS = 6;
const AUTO_HEIGHT = "usage-side.autoHeight";
const SIDE_FOLD = "agent-usage.sidebarLimitsFold", FOLDED_H = 30;
const sideFolded = () => shared(SIDE_FOLD)?.collapsed === true;
const automaticHeight = px => px === SIDE_H || px === SIDE_H3 || String(px) === localStorage.getItem(AUTO_HEIGHT);
const heightFor = rows => Math.max(SIDE_H, 28 + Math.min(MAX_ROWS, rows) * 36);
export const DASHBOARD_LIMITS = "agent-usage.limits";
const TICK = 60_000;
const SLOW_POLL = 5 * 60_000;
// A new or idle session may contain no account usage. Read bounded tails
// independently so duplicate events in another file cannot suppress a reading.
const CODEX_READ = `cd "$1" 2>/dev/null || exit 0
set --
for d in $(ls -d [0-9]*/[0-9]*/[0-9]* 2>/dev/null | sort | tail -n 2); do
  for f in "$d"/*.jsonl; do [ -f "$f" ] && set -- "$@" "$f"; done
done
[ $# -gt 0 ] || exit 0
ls -1t "$@" | head -n 8 | while IFS= read -r f; do
  tail -c 524288 "$f" | grep '"rate_limits":{' | tail -n 8
  echo
done`;
const MONO = () => settings()?.font_family ?? "JetBrains Mono";
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = find(child, id); if (f) return f; }
  return null;
}
// The sidebar's rail goes by its width, as in spaces-sidebar.
const sidebarWidth = () => find(layout(), "sidebar")?.size?.px ?? Infinity;

function snapshotCodex(s) {
  const w = s?.weeks?.codex;
  const lx = s?.codex;
  const shorts = [lx?.primary, lx?.secondary]
    .filter(x => x?.pct != null && x.resets && x.windowMinutes > 0 && x.windowMinutes < 10080)
    .map(x => ({ pct: x.pct, resets: x.resets, windowMs: x.windowMinutes * 60_000 }));
  return {
    at: lx?.at ?? null,
    week: w?.end || w?.stale ? { pct: w.pct ?? null, resets: w.end ?? w.stale, windowMs: WEEK_MS, samples: w.samples ?? [], trail: w.trail, at: w.at } : null,
    shorts, short: shorts[0] ?? null,
  };
}

// Copilot's month in the dialog's snapshot, as the limits step gives it. A dated unlimited
// reading is kept: newer than a finite one, it takes the row away.
function snapshotCopilot(s) {
  const w = s?.weeks?.copilot;
  if (!w || w.at == null) return null;
  if (w.none && !w.stale && !w.free && !w.unlimited && w.entitlement !== 0) return null;
  return { at: w.at, cacheMachine: w.cacheMachine, cacheKey: w.cacheKey, pct: w.pct ?? null, resets: w.end ?? w.stale ?? null, start: w.start ?? null,
    entitlement: w.entitlement ?? null, unlimited: w.unlimited === true, ...(w.free && { free: w.free }) };
}

function snapshotWeek(w) {
  return w?.at != null ? { at: w.at, shortAt: w.shortAt, weekMachine: w.weekMachine, shortMachine: w.shortMachine, pct: w.pct ?? null, resets: w.end ?? w.stale ?? null, samples: w.samples ?? [], fiveHour: w.fiveHour ?? null } : null;
}

function compactQuotas(files) {
  // Shared state is read on every draw. Keep the recent burst samples but leave full
  // weekly trails and previous windows in the dialog.
  return (files ?? []).map(({ weeks, week, ...q }) => {
    if (week) q.week = { pct: week.pct, resets: week.resets, samples: week.samples ?? [] };
    return q;
  });
}

function snapshotLimits(s) {
  const quotas = compactQuotas(s.quotas);
  return { at: s.at, agents: s.agents, scanAt: s.scanAt, cacheAt: s.cacheAt, claude: snapshotWeek(s.weeks.claude), codex: snapshotCodex(s),
    copilot: snapshotCopilot(s), agy: snapshotWeek(s.weeks.agy), quotas, quotasAt: s.quotasAt, online: s.online ?? [],
    gigacode: s.gigacode, gigaRemote: s.gigaRemote,
    gigaModels: s.ranges?.all?.byAgent?.gigacode?.models?.map(m => m.id) };
}

export function publishLimits(s) {
  const previous = shared(DASHBOARD_LIMITS);
  if ((previous?.at ?? 0) >= s.at) return;
  const limits = snapshotLimits(s);
  if ((previous?.quotasAt ?? 0) > (limits.quotasAt ?? s.at)) {
    limits.quotas = previous.quotas;
    limits.quotasAt = previous.quotasAt;
  }
  if ((previous?.cacheAt ?? 0) > (limits.cacheAt ?? 0) && !previous.copilot?.cacheMachine && !limits.copilot?.cacheMachine) {
    limits.copilot = previous.copilot;
    limits.cacheAt = previous.cacheAt;
  }
  // Keep the last reading across off/on, including limits collected on other machines.
  for (const { id } of QUOTA_AGENTS) if (!s.agents.includes(id)) limits[id] = previous?.[id] ?? null;
  setShared(DASHBOARD_LIMITS, limits);
}

export default class Glance {
  init(cx, role, { onStart, hasDialog } = {}) {
    this.role = role;
    this.onStart = onStart;
    this.hasDialog = hasDialog;
    this.reading = null;   // Claude's limits and the time of their reading
    this.codex = null;     // { week, short }: the session file's or the snapshot's, by codexPick
    this.codexKeep = {}; // codexPick's held readings and resets, keyed by "week" or duration in ms
    this.codexAt = 0;
    this.copilot = null;   // its month: the limits step's or the snapshot's, the newer
    this.agy = null;
    this.agyAt = 0;
    this.codexOnlineAt = 0;
    this.copilotOnlineAt = 0;
    this.online = [];
    this.quotas = [];
    this.prefs = quotaPrefs(shared);
    this.dashboardAt = 0;
    this.enabled = quotaAgentsOn(shared);
    this.pollId = 0;
    this.refreshing = null;
    this.sig = null;
    this.shown = null;
    // Populate the first frame from disk-backed shared state. A user who
    // never opened the dashboard may have only light polls and Cursor data.
    const now = Date.now();
    const saved = settingsSources(shared);
    this.reading = saved.claude ?? null;
    this.codex = saved.codex ?? null;
    if (this.prefs.online) this.acceptAgy(saved.agy, now);
    this.syncSources(saved);
    this.updateShown(now);
    if (!checking()) this.start(cx);
  }

  start(cx) {
    if (this.timer || !usageOn()) return;
    this.onStart?.();
    this.timer = cx.timer.every(TICK, (cx) => {
      // The hidden widget can miss the redraw that switched it off.
      if (!usageOn()) return this.stop();
      if (app()?.active === false || this.inFlight) {
        // Retire expired numbers even while the app is in the background.
        if (this.updateShown(Date.now())) cx.notify();
        return;
      }
      cx.spawn(async (cx) => this.look(cx, false));
    });
    cx.spawn(async cx => this.look(cx, true));
  }

  stop() {
    this.stopGiga();
    this.timer?.cancel();
    this.timer = null;
    this.pollId++;
    this.inFlight = null;
    this.refreshing = null;
  }

  stopGiga() {
    this.gigaWatch?.cancel();
    this.gigaWatch = null;
    this.liveDoc = null;
  }

  // Keep project and model details in memory for a dashboard sharing this
  // poll. Only anonymous time buckets go through persisted shared state.
  observeGiga(cx, doc) {
    if (!doc || !this.prefs.gigacode) return;
    if (doc.gigaDetail && doc.at >= (this.liveDoc?.at ?? 0)) {
      this.liveDoc = { ...doc.gigaDetail, gigaRevision: doc.gigaRevision, gigacode: doc.gigacode, at: doc.at };
    }
    if (this.gigaWatch?.folder === doc.gigaWatch && this.gigaWatch?.node === doc.gigaNode && !this.gigaWatch?.ended) return;
    this.gigaWatch?.cancel();
    this.gigaWatch = null;
    if (!doc.gigaWatch || !this.timer) return;
    this.gigaWatch = watchGiga(cx, doc.gigaWatch, doc.gigaNode, () => this.timer && usageOn() && agentOn(shared, "gigacode"), (next, task) => {
      if (next.at < (this.liveDoc?.at ?? 0) || next.gigaRevision === this.liveDoc?.gigaRevision) return;
      this.liveDoc = next;
      const poll = shared(POLL_SOURCES) ?? {};
      if (next.at < (poll.gigacodeAt ?? 0)) return;
      setShared(POLL_SOURCES, { ...poll, gigacodeAt: next.at, gigacode: next.gigacode ?? [] });
      this.syncSources(settingsSources(shared));
      if (this.updateShown(Date.now())) task.notify();
    });
  }

  // The sidebar and Settings use the same winner when a full scan overlaps
  // a local poll. An empty successful scan counts, a failed one does not.
  publishSources(doc, now, onlineCopilot, native = false) {
    const next = { ...shared(POLL_SOURCES) };
    const at = doc?.quotasAt ?? doc?.at ?? now;
    if (doc && at >= (next.quotasAt ?? 0)) {
      next.quotasAt = at;
      next.quotas = compactQuotas(doc.quotas);
    }
    const cacheAt = doc?.cacheAt ?? now;
    if (doc && this.prefs.gigacode && now >= (next.gigacodeAt ?? 0)) {
      next.gigacodeAt = now;
      next.gigacode = doc.gigacode ?? [];
    }
    if (doc?.limits?.copilot !== undefined && cacheAt >= (next.cacheAt ?? 0) && this.enabled.includes("copilot")) {
      next.cacheAt = cacheAt;
      if (doc.limits.copilot || next.copilot?.cacheKey || !next.copilot) next.copilot = doc.limits.copilot;
    }
    if (onlineCopilot && now >= (next.onlineAt ?? 0)) {
      this.copilotOnlineAt = next.onlineAt = now;
      const cli = doc?.limits?.copilotOnline;
      next.cli = cli ? { ...cli, machine: null } : null;
    }
    if (native) {
      if (this.enabled.includes("claude") && this.reading?.at != null) next.claude = this.reading;
      if (this.enabled.includes("codex") && (this.codex?.week || this.codex?.short)) next.codex = this.codex;
      if (this.enabled.includes("agy") && this.prefs.online && this.agy) next.agy = this.agy;
    }
    if (doc || onlineCopilot || (native && JSON.stringify(next) !== JSON.stringify(shared(POLL_SOURCES) ?? {}))) setShared(POLL_SOURCES, next);
    this.syncSources(settingsSources(shared));
  }

  syncSources(update) {
    this.gigacode = update.gigacode ?? [];
    this.gigaRemote = update.gigaRemote ?? [];
    this.quotas = update.quotas ?? [];
    this.copilot = update.copilot ?? null;
    this.online = this.prefs.copilotOnline ? update.online ?? [] : [];
  }

  acceptAgy(reading, now) {
    if (!reading) return;
    const windows = r => r && { ...r, week: r.resets ? { pct: r.pct, resets: r.resets, samples: r.samples } : null };
    const incoming = windows(reading);
    const merged = mergeAgy(windows(this.agy), incoming, now);
    if (!merged) return;
    const { week, at, fiveHour, shortAt, weekMachine, shortMachine } = merged;
    this.agy = { ...week, at, fiveHour, shortAt, weekMachine, shortMachine };
    // Only an observation that won its window can postpone a local poll.
    return Math.max(week && week === incoming.week ? at : 0, fiveHour && fiveHour === incoming.fiveHour ? shortAt : 0);
  }

  syncDashboard(now) {
    const full = shared(DASHBOARD_LIMITS);
    if (!full || full.at <= this.dashboardAt) return false;
    const update = settingsSources(shared);
    this.dashboardAt = update.at;
    if (update.claude && (!this.reading || !update.agents || update.agents.includes("claude"))) this.reading = update.claude;
    if (!this.codex || !update.agents || update.agents.includes("codex")) {
      if (update.codex?.week || update.codex?.short || update.codex?.shorts?.length) this.codex = update.codex;
      this.codexAt = update.at;
    }
    if (this.prefs.online && full.agy) {
      const observed = this.acceptAgy(full.agy, now);
      if (observed) this.agyAt = Math.max(this.agyAt, Math.min(observed, update.at));
    }
    this.syncSources(update);
    return this.updateShown(now);
  }

  async look(cx, force, manual = false) {
    if (!usageOn() || (manual && this.inFlight)) return;
    const id = ++this.pollId;
    if (manual) {
      this.refreshing = id; // Only this manual poll may end its spinner.
      cx.notify();
    }
    this.inFlight = id;
    const now = Date.now();
    if (this.syncDashboard(now)) cx.notify();
    const dashboardAt = this.dashboardAt;
    try {
      const checkCodex = force || now - this.codexAt >= SLOW_POLL;
      const enabled = quotaAgentsOn(shared);
      const on = (id) => enabled.includes(id);
      const active = manual || app()?.active !== false;
      if (active && on("cursor") && this.prefs.cursorOnline) {
        cx.spawn(async () => checkCursor({ shared, setShared, exec, appHome, beginCheck, current: usageOn, manual }));
      }
      const checkAgy = active && on("agy") && this.prefs.online && (manual || now - this.agyAt >= SLOW_POLL);
      const onlineCopilot = active && on("copilot") && this.prefs.copilotOnline && (manual || now - this.copilotOnlineAt >= SLOW_POLL);
      // Local quota files work even when all agents are disabled. They share the Node poll.
      const onlineCodex = active && on("codex") && this.prefs.codexOnline && (manual || now - this.codexOnlineAt >= SLOW_POLL);
      if (onlineCodex) this.codexOnlineAt = now;
      const step = this.readLimits(on, onlineCopilot, onlineCodex);
      const [doc, local, codex, agy] = await Promise.all([
        step,
        on("claude") ? step.then((d) => usageOn() && id === this.pollId ? this.readClaude(d?.limits) : null) : null,
        !on("codex") ? null : checkCodex ? this.readCodex(id) : this.codex,
        checkAgy ? this.readAgy() : this.agy,
      ]);
      if (!usageOn()) return this.stop();
      if (this.syncDashboard(Date.now())) cx.notify();
      // A dashboard collection or a manual refresh can finish while a poll is in flight.
      if (id !== this.pollId) return;
      this.observeGiga(cx, doc);
      if (checkAgy && quotaPrefs(shared).online && quotaAgentsOn(shared).includes("agy")) {
        this.acceptAgy(agy, Date.now());
        this.agyAt = Math.max(this.agyAt, now);
      }
      this.prefs.codexSources = quotaPrefs(shared).codexSources;
      if (dashboardAt !== this.dashboardAt) {
        this.publishSources(doc, now, onlineCopilot);
        if (this.updateShown(Date.now())) cx.notify();
        return;
      }
      const collected = settingsSources(shared).claude ?? this.reading;
      // The limits step's reading is the newest of the collector's rule: it stands. Read from the
      // file alone, the local stat only has whole seconds: keep the collected peak for the same week.
      if (on("claude")) {
        if (local?.checked) this.reading = local;
        else if (local && (local.at == null || local.at + 999 >= (collected?.at ?? 0))) {
          if (local.resets && local.resets === collected?.resets) local.pct = Math.max(local.pct, collected.pct);
          this.reading = local;
        } else this.reading = collected ?? null;
      }
      if (on("codex")) {
        if (codex) this.codex = codex;
        if (checkCodex) this.codexAt = now;
      }
      this.publishSources(doc, now, onlineCopilot, true);
      if (this.updateShown(Date.now())) cx.notify();
      // Wake both views even for an undated local fallback.
      if (!doc && !onlineCopilot && this.hasDialog?.()) {
        setShared(POLL_SOURCES, { ...shared(POLL_SOURCES), fallbackAt: now });
      }
    } finally {
      if (this.inFlight === id) this.inFlight = null;
      if (manual && this.refreshing === id) {
        this.refreshing = null;
        cx.notify();
      }
    }
  }

  rows(now, prefs, enabled = this.enabled) {
    const on = (id) => enabled.includes(id);
    const rows = limitRows(on("claude") ? this.reading : null, on("codex") ? this.codex : null, now, on("copilot") ? this.copilot : null,
      on("agy") && prefs.online ? this.agy : null, this.quotas, prefs, on("copilot") ? this.online : []);
    if (on("cursor") && prefs.cursorNotice && !prefs.hidden.cursor && app()?.platform === "macos") {
      rows.push({ agent: "cursor", label: "Cursor", pct: null, level: "none", reset: true, words: prefs.cursorNotice,
        pending: prefs.cursorOnline ? "Check Cursor CLI sign-in, then refresh." : "Start Cursor CLI or enable Check online in Agent Usage Settings." });
    }
    if (prefs.gigacode && !prefs.hidden.gigacode && (this.gigacode.length || this.gigaRemote.length)) {
      const row = gigaRow(this.gigacode, prefs.localOnly ? [] : this.gigaRemote, now, prefs.gigaPeriod, prefs.gigaRates);
      if (row) rows.push(row);
    }
    return rows;
  }

  updateShown(now) {
    const shown = this.rows(now, this.prefs);
    this.allHidden = !shown.length && Object.keys(this.prefs.hidden).length > 0 && this.rows(now, { ...this.prefs, hidden: {} }).length > 0;
    const sig = JSON.stringify([shown, this.allHidden]);
    if (sig === this.sig) return false;
    this.sig = sig;
    this.shown = shown;
    return true;
  }

  // The collector's limits step. Keep the previous local files on failure (e.g. no Node).
  async readLimits(on, onlineCopilot, onlineCodex) {
    let finish, finishCodex, doc;
    try {
      const flags = ["claude", "copilot"].filter((a) => !on(a)).map((a) => `--no-${a}`);
      flags.push(this.prefs.gigacode ? "--gigacode-live" : "--no-gigacode");
      if (onlineCopilot && on("copilot") && quotaPrefs(shared).copilotOnline) {
        flags.push("--copilot-quota-network");
        finish = beginCheck(shared, setShared, "copilot");
      }
      if (onlineCodex && quotaPrefs(shared).codexOnline) {
        flags.push("--codex-quota-network");
        finishCodex = beginCodexCheck(shared, setShared);
      }
      const r = await exec("node", [COLLECT(), "--limits", ...flags], { timeout: onlineCopilot || onlineCodex ? ONLINE_TIMEOUT : LIMITS_TIMEOUT });
      if (r.code === 0) doc = JSON.parse(r.stdout);
    } catch {} finally {
      if (usageOn()) {
        finish?.(doc?.limits?.copilotOnline);
        finishCodex?.(doc?.limits);
      }
    }
    return doc;
  }

  // Claude's reading: the collector's limits step, else the cache file alone (the highest of the
  // window, fromCache).
  async readClaude(limits) {
    try {
      const c = limits?.claude;
      if (c === null) return null;
      if (c && typeof c === "object") {
        const w = c.week;
        return w || c.fiveHour ? { pct: w?.pct ?? null, resets: w?.resets ?? null, samples: w?.samples ?? [], fiveHour: c.fiveHour ?? null, at: c.at ?? null, checked: true } : null;
      }
    } catch {}
    let reading, at = null;
    try { reading = fromCache(await readTextFile(CACHE())); } catch {}
    if (!reading || !usageOn()) return null;
    try {
      const mac = app()?.platform !== "linux";
      const r = await exec("stat", mac ? ["-f", "%m", CACHE()] : ["-c", "%Y", CACHE()], { timeout: 5000 });
      const s = Number(r.stdout.trim());
      if (r.code === 0 && Number.isFinite(s)) at = s * 1000;
    } catch {}
    return { ...reading, at };
  }

  // Compare account observations across sessions and the saved readings, per window.
  async readCodex(id) {
    let file = null, snap = settingsSources(shared).codex ?? null;
    try {
      const r = await sh(["-c", CODEX_READ, "sh", CODEX_SESSIONS()], { timeout: 5000 });
      if (r.code === 0 && r.stdout.trim()) {
        file = r.stdout.split(/\n\s*\n/).map(codexLast)
          .filter(x => x?.week || x?.short).sort((a, b) => b.at - a.at)[0];
      }
    } catch {}
    if (!usageOn()) return null;
    if (!snap?.week && !snap?.short && !snap?.shorts?.length) {
      try { snap = snapshotCodex(JSON.parse(await readTextFile(SNAPSHOT()) ?? "null")); } catch {}
    }
    if (!usageOn() || id !== this.pollId) return null;
    if (!file?.week && !file?.short && (!snap?.at || this.codex?.week?.at > snap.at)) return this.codex;
    const pick = (k, a, b) => {
      const x = codexPick(a && { at: file.at, r: a }, b && { at: b.at ?? snap.at, r: b }, this.codexKeep[k]);
      this.codexKeep[k] = x.keep;
      if (x.r?.pct == null) return x.r;
      const at = x.r === a ? file.at : b?.at ?? snap?.at;
      if (k !== "week") return { ...x.r, at };
      return sampledCodexWeek(x.r, at, [snap?.week, this.codex?.week], x.keep?.cut);
    };
    const byDuration = r => {
      const shorts = r?.shorts ?? (r?.short ? [r.short] : []);
      const result = new Map(shorts.map(x => [x.windowMs, x]));
      const five = codexFiveHour(shorts, Date.now());
      if (five) result.set(five.windowMs, five);
      return result;
    };
    const a = byDuration(file), b = byDuration(snap);
    const shorts = [...new Set([...a.keys(), ...b.keys()])].map(ms => pick(ms, a.get(ms), b.get(ms))).filter(Boolean);
    const week = pick("week", file?.week, snap?.week);
    return { at: Math.max(week?.at ?? 0, ...shorts.map(s => s.at ?? 0)), week, shorts, short: shorts[0] ?? null };
  }

  // A transient failure leaves the last known reading with its original timestamp.
  async readAgy() {
    if (!this.enabled.includes("agy") || !quotaPrefs(shared).online) return null;
    const finish = beginCheck(shared, setShared, "agy");
    let reading;
    try {
      const r = await exec("node", [COLLECT(), "--agy-limits", "--agy-quota-network"], { timeout: ONLINE_TIMEOUT });
      const a = r.code === 0 ? JSON.parse(r.stdout)?.limits?.agy : null;
      if (a?.week?.pct != null || a?.fiveHour?.pct != null) {
        reading = { pct: a.week?.pct ?? null, resets: a.week?.resets ?? null, samples: a.week?.samples ?? [], fiveHour: a.fiveHour ?? null, at: a.at };
      }
    } catch {} finally { if (usageOn()) finish(reading); }
    if (!usageOn()) return null;
    if (reading) return reading;
    if (this.agy) return this.agy;
    try { return snapshotWeek(JSON.parse(await readTextFile(SNAPSHOT()))?.weeks?.agy); } catch { return null; }
  }

  // Remember a manually sized block across a fold, including an app restart.
  // A block with automatic sizing expands to fit the current rows.
  toggleFold(cx) {
    const state = shared(SIDE_FOLD);
    const px = find(layout(), SIDE_ID)?.size?.px;
    const collapsed = !sideFolded();
    const manual = collapsed && px != null && px !== FOLDED_H
      ? (automaticHeight(px) ? null : px) : state?.manual ?? null;
    setShared(SIDE_FOLD, { collapsed, manual });
    cx.notify();
  }

  fitBlock(rows) {
    const px = find(layout(), SIDE_ID)?.size?.px;
    if (px == null) return;
    const folded = sideFolded();
    const manual = px === FOLDED_H && shared(SIDE_FOLD)?.manual;
    const want = folded ? FOLDED_H : manual || heightFor(rows);
    if (px === want || (!folded && px !== FOLDED_H && !automaticHeight(px))) return;
    try {
      run("layout.resize", { id: SIDE_ID, px: want });
      if (folded || manual) return;
      if (want !== SIDE_H && want !== SIDE_H3) localStorage.setItem(AUTO_HEIGHT, String(want));
      else localStorage.removeItem(AUTO_HEIGHT);
    } catch {}
  }

  follow(cx) {
    const on = usageOn();
    const restarting = !checking() && on && !this.timer;
    if (restarting || (!on && this.timer)) cx.spawn(async cx => {
      await cx.sleep(0);
      if (usageOn()) this.start(cx);
      else this.stop();
    });
    if (!on) return false;
    const now = Date.now();
    this.syncDashboard(now);
    const enabled = quotaAgentsOn(shared);
    const prefs = quotaPrefs(shared);
    const repoll = this.enabled.join() !== enabled.join() || this.prefs.gigacode !== prefs.gigacode || this.prefs.online !== prefs.online || this.prefs.copilotOnline !== prefs.copilotOnline ||
      this.prefs.codexOnline !== prefs.codexOnline || this.prefs.cursorOnline !== prefs.cursorOnline;
    if (repoll || JSON.stringify(this.prefs) !== JSON.stringify(prefs)) {
      this.enabled = enabled;
      this.prefs = prefs;
      if (!prefs.gigacode) this.stopGiga();
      if (!prefs.codexOnline) this.codexOnlineAt = 0;
      if (!prefs.online) this.agy = null;
      if (!prefs.online || !enabled.includes("agy")) this.agyAt = 0;
      if (!prefs.copilotOnline || !enabled.includes("copilot")) {
        this.copilotOnlineAt = 0;
        this.online = [];
      }
      this.updateShown(now);
    }
    if (repoll && !restarting) {
      const id = ++this.pollId;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        if (id === this.pollId) await this.look(cx, true);
      });
    }
    return true;
  }

  compactRows(now) {
    // A hidden sidebar can miss a settings redraw. Respect the current
    // switches and aliases without scheduling tasks under a borrowed view.
    return this.rows(now, quotaPrefs(shared), quotaAgentsOn(shared));
  }

  render(cx) {
    if (!this.follow(cx)) return div().size_0();
    const rows = this.shown ?? [];
    const folded = sideFolded();
    if ((this.rowCount !== rows.length || this.lastFold !== folded) && !checking()) {
      this.rowCount = rows.length;
      this.lastFold = folded;
      cx.spawn(async cx => { await cx.sleep(0); if (usageOn()) this.fitBlock(this.rowCount); });
    }
    const t = theme(), width = sidebarWidth();
    if (width >= 160) return this.side(t, rows, width);
    const rail = v_flex().size_full().items_center().justify_center().child(this.foldButton(t, true));
    return folded ? rail : rail.pb(2).child(this.rail(t, rows)).child(this.refreshButton(t));
  }

  foldButton(t, narrow = false) {
    const folded = sideFolded();
    const label = folded ? "Expand Agent usage" : "Collapse Agent usage";
    const button = h_flex().id("usage-side-fold").tab_index(0).role("button").accessibility_label(label)
      .h(18).gap(5).items_center().rounded(4).text_color(t.muted).cursor_pointer().tooltip(label)
      .hover(st => st.bg(t.hover).text_color(t.foreground))
      .focus(st => st.border_1().border_color(t.accent))
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggleFold(cx); })
      .child(svg("mods/workspace-chrome/chevron-" + (folded ? "right" : "down") + ".svg").size(11).flex_none());
    return narrow ? button.w(26).flex_none().justify_center()
      : button.flex_1().min_w(0).child(div().min_w(0).truncate().text_size(11.5).font_semibold().child("Agent usage"));
  }

  open() { run("mod.open", { name: "agent-usage" }); }

  refreshButton(t) {
    const b = div().id("usage-refresh").size(18).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.muted)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!this.inFlight) cx.spawn(async (cx) => this.look(cx, true, true));
      });
    if (this.refreshing) return b.tooltip("Refreshing usage").child(svg("mods/workspace-chrome/spinner.svg").size(12).spin(900));
    return b.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
      .tooltip("Refresh usage").child(svg("mods/agent-usage/refresh.svg").size(12));
  }

  track(t, x, h, tickH) {
    const color = x.old ? t.dim : levelColor(x.level, t);
    return div().relative().w_full().h(h).flex_none().rounded(h / 2).bg(t.hover)
      .child(div().absolute().left(0).top(0).h_full().w(`${Math.max(0, Math.min(100, x.pct))}%`).rounded(h / 2).bg(color))
      .when(tickH > 0, (d) => d.child(div().absolute().left(`${Math.max(0, Math.min(100, x.even))}%`).top((h - tickH) / 2).w(2).h(tickH).ml(-1).bg(x.old ? t.dim : t.foreground)));
  }

  tip(x) {
    if (x.activity) return x.tip;
    if (x.pending) return x.pending;
    if (x.reset) return `${x.label} · Awaiting reading since the reset`;
    if (x.summary) return `${x.summary} · ${x.words} · resets in ${dur(x.resets - Date.now())}`;
    const reading = x.old && x.level !== "out" ? x.words : `${x.pct}% used · ${x.words}`;
    const source = x.source && !x.label.split(" · ").includes(x.source) ? ` · ${x.source}` : "";
    const age = x.at ? ` · read ${dur(Math.max(0, Date.now() - x.at))} ago` : "";
    const resets = x.resets ? " · resets in " + dur(x.resets - Date.now()) : "";
    return `${x.label}${x.weekly ? " week" : x.month ? " month" : ""} · ${reading}${x.rate ? ` · last hour ${x.rate}` : ""}${source}${age}${resets}`;
  }

  scrollRows(rows) {
    return rows.length > MAX_ROWS || (find(layout(), SIDE_ID)?.size?.px ?? Infinity) < heightFor(rows.length);
  }

  side(t, rows, width) {
    const el = v_flex().id("usage-side").size_full().px(16).justify_center().gap(5);
    const head = h_flex().h(18).flex_none().items_center().gap(6).child(this.foldButton(t));
    if (sideFolded()) return el.child(head);
    el.cursor_pointer().hover(st => st.bg(t.hover)).on_click(() => this.open());
    const working = agents().filter(a => a.status === "working").length;
    if (working && width >= 216) head.child(div().size(5).rounded(2.5).flex_none().bg(t.working))
      .child(div().text_size(11).text_color(t.dim).child(working + " working"));
    el.child(head.child(this.refreshButton(t)));
    if (!rows.length) return el.child(div().text_size(11.5).text_color(t.dim)
      .child(this.allHidden ? "Limits hidden" : "No reading yet"));

    const mono = MONO(), now = Date.now();
    const names = rows.map(x => x.weekly ? x.label + " week" : x.label);
    const longest = Math.max(...names.map(name => name.length));
    const nameW = Math.min(Math.round((width - 32) * 0.47), Math.max(74, 17 + Math.ceil(longest * 6.5)));
    const list = this.scrollRows(rows) ? v_flex().id("usage-scroll").flex_1().min_h(0).gap(5).overflow_y_scroll() : el;
    rows.forEach((x, i) => {
      const row = v_flex().id("usage-row-" + x.agent + "-" + i).h(31).flex_none().gap(2).tooltip(this.tip(x));
      const line = h_flex().h(15).flex_none().gap(width < 210 ? 5 : 9).items_center()
        .child(h_flex().w(nameW).flex_none().gap(5).items_center()
          .child(agentIcon(x.agent, 12))
          .child(div().min_w(0).truncate().text_size(11.5).text_color(x.old ? t.dim : t.foreground).child(names[i])));
      if (x.activity) {
        line.child(div().flex_1().min_w(0).truncate().text_right().font_family(mono).text_size(11.5).font_semibold()
          .text_color(t.foreground).child(x.value + (width >= 215 ? " tokens" : "")));
        const detail = h_flex().pl(17).h(14).gap(5).items_center().text_size(11).text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().child(x.shortPeriod + " · " + x.words));
        if (x.amount && width >= 240) detail.child(div().flex_none().child(x.amount));
        list.child(row.child(line).child(detail));
        return;
      }
      if (!x.reset) line.child(div().flex_1().min_w(0).child(this.track(t, x, 4, 8)))
        .child(div().w(32).flex_none().text_right().font_family(mono).text_size(12).font_semibold()
          .text_color(x.old ? t.dim : t.foreground).child(x.pct + "%"));
      const color = x.old || x.reset ? t.dim : x.level === "ok" ? t.muted : levelColor(x.level, t);
      const detail = h_flex().h(14).pl(17).items_center().gap(5).text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(color).child(x.words));
      if (!x.reset && !x.old) {
        const right = x.left || (x.resets && "reset in " + dur(x.resets - now));
        if (right && (x.left || width >= 230) && width - 54 >= x.words.length * 5.4 + right.length * 5.6) {
          detail.child(div().flex_none().text_color(x.left ? color : t.dim).child(right));
        }
      }
      list.child(row.child(line).child(detail));
    });
    if (list !== el) el.child(list);
    return el;
  }

  rail(t, rows) {
    const el = v_flex().id("usage-rail").flex_1().min_h(0).w_full().items_center().gap(2).cursor_pointer()
      .hover((st) => st.bg(t.hover)).on_click(() => this.open());
    if (this.scrollRows(rows)) el.overflow_y_scroll();
    else el.justify_center();
    if (!rows.length) return el.tooltip(this.allHidden ? "Limits hidden" : "No reading yet").child(div().text_size(11.5).text_color(t.dim).child("—"));
    for (const [i, x] of rows.entries()) {
      if (x.activity) {
        el.child(v_flex().id("usage-rail-gigacode").flex_none().items_center().tooltip(x.tip)
          .child(agentIcon(x.agent, 11)).child(div().text_size(10).text_color(t.muted).child(x.value)));
        continue;
      }
      el.child(v_flex().id(`usage-rail-${x.agent}-${i}`).flex_none().items_center().tooltip(this.tip(x))
        .child(h_flex().gap(2).items_center().h(14)
          .child(agentIcon(x.agent, 10))
          .child(div().font_family(MONO()).text_size(10.5).font_semibold().text_color(x.old ? t.dim : levelColor(x.level, t)).child(x.reset ? "—" : `${x.pct}%`)))
        .when(!x.reset, (d) => d.child(div().w(28).child(this.track(t, x, 2, 0)))));
    }
    return el;
  }
}
