// Adapted from Herdr Power Tools for Workbench (NOTICE.txt).
// Keep usage tooltips, the numbered rail and group actions alongside unread marks and tasks.

import { AgentLimits } from "./limits.js";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, machines, run, notify, hc, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, nextCommand, checking } from "herdr";
import AgentMenu, { openAgentMenu } from "./agent-menu.js";
import { byAttention, nextAttention, agentAction } from "./attention.js";
import { KEY as UNREAD, marks, toggle } from "./unread.js";
import { RANK, kidStatus, tree, status, statusMark, labelsOf, nameUnder, helperChoices, saveHelperChoices, helpersOf, agentRow, subRow } from "./agent-row.js";
import * as pins from "./agent-pins.js";
import * as alias from "./alias.js";
import { TaskReader, TaskView, enabled as tasksEnabled } from "./tasks.js";

const MOD = "agents-limits";
// How long a marked agent must be missing, its machine's layout readable, before its mark goes.
const GONE_MS = 10000;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "By space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function sectionRank(agent, subs, listed) {
  // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
  return subs.reduce((rank, { t }) => {
    const status = kidStatus(t, listed);
    return Math.max(rank, RANK[status === "done" ? "idle" : status] ?? 0);
  }, RANK[agent.status] ?? 0);
}

function openCloseMenu(cx, actions) {
  cx.stop_propagation();
  if (!actions.length) return;
  openOverlay({ mod: MOD, kind: "popup", width: actions[0].space ? 420 : 230, height: 12 + 31 * Math.min(actions.length, 10),
    props: { closeMenu: { actions } } });
}

function openSpaceMenu(cx, spaceId) {
  const hidden = shared("names.hidden") === true;
  const members = new Map();
  for (const agent of agents()) {
    if (spaceId && agent.space !== spaceId) continue;
    if (!members.has(agent.space)) members.set(agent.space, []);
    members.get(agent.space).push(agent.address);
  }
  const choices = spaces().filter(s => members.has(s.id));
  const actions = choices.map(s => {
    const duplicateName = choices.some(other => other.id !== s.id && other.name === s.name);
    return { space: s.id, addresses: members.get(s.id),
      label: `Close agents in "${hidden ? alias.project(s.name) : s.name}"${duplicateName ? ` · ${s.index}` : ""}` };
  });
  openCloseMenu(cx, actions);
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu || props()?.closeMenu) return;
    // Row popups and the layout's terminal menu don't run sidebar tasks.
    if (props()?.agentMenu || props()?.tab === "pane") {
      this.other = new AgentMenu();
      this.other.init(cx);
      return;
    }
    this.limits = new AgentLimits();
    this.folded = new Set();
    if (localStorage.getItem("idle.open") === "false") this.folded.add("sec-1");
    this.attentionCycle = {};
    this.missing = new Map(); // marked agent -> time first missing from a readable layout
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    this.writingPins = new Set(); // addresses whose pin this copy is writing now: one write per row
    // Each agent's task list (tasks.js): read from its session log, drawn under its row.
    this.tasks = new TaskReader();
    this.taskView = new TaskView();
    // Background work: not in a check, which would leave the loop and the timer stranded.
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        this.command(await nextCommand());
        cx.notify();
      }
    });
    // The ages move on: redrawn only while the window shows and there are agents (as sheet-side).
    cx.timer.every(30000, (cx) => { if (window()?.visible && agents().length) cx.notify(); });
    this.tasks.start(cx, () => {
      const sidebar = find(layout(), "sidebar");
      return !sidebar?.hidden && (sidebar?.size?.px ?? Infinity) >= 160;
    });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  // Stamped with the agent's own `since` when Herdr knows it (it is also left alone by a look at a
  // done agent), so an agent first seen after a restart shows how long it has really been so.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: typeof a.since === "number" ? Math.min(a.since, now) : now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
    // A helper fold outlives its agent only as long as the agent's age record does (as sheet-side).
    const choices = helperChoices();
    const stale = Object.keys(choices).filter((k) => !listed.has(k) && !(k in this.changed));
    if (stale.length) { for (const k of stale) delete choices[k]; saveHelperChoices(choices); }
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  // The pin requests (agent-pins.js), from render(): writes those not written yet, one write per row at a
  // time, drops those that have served, and redraws when an instant look runs out. Each task first
  // waits `cx.sleep()`, out of the draw (see AGENTS.md).
  pinWork(all, raw, now, cx) {
    const asked = Object.entries(all);
    if (!asked.length) return;
    for (const [address, entry] of asked) {
      if (!entry || entry.accepted || this.writingPins.has(address)) continue;
      this.writingPins.add(address);
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        try {
          // A newer click while a write runs: that one is written next, so a slow pin can't
          // overwrite a later unpin.
          for (let next = pins.pending()[address]; next && !next.accepted; next = pins.pending()[address]) {
            let ok = false;
            try {
              const r = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
              ok = r.code === 0;
            } catch {}
            const latest = pins.pending();
            if (latest[address]?.id !== next.id) continue;
            const rest = { ...latest };
            if (ok) rest[address] = { ...next, accepted: true };
            else delete rest[address];
            setShared(pins.KEY, rest);
            break;
          }
        } finally {
          this.writingPins.delete(address);
        }
        cx.notify();
      });
    }
    const done = pins.served(all, new Map(raw.map((a) => [a.address, a.pinned])), now);
    if (done.length && !this.cleaningPins) {
      this.cleaningPins = true;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        this.cleaningPins = false;
        const latest = pins.pending();
        const gone = new Set(pins.served(latest, new Map(agents().map((a) => [a.address, a.pinned]))));
        if (gone.size) setShared(pins.KEY, Object.fromEntries(Object.entries(latest).filter(([k]) => !gone.has(k))));
      });
    }
    const wake = pins.nextExpiry(all, now);
    if (wake !== null && wake !== this.pinWake) {
      this.pinWake = wake;
      cx.spawn(async (cx) => {
        await cx.sleep(Math.max(0, wake - Date.now()) + 20);
        cx.notify();
      });
    }
  }

  since(a) {
    return a.since ?? this.changed[a.address]?.at ?? 0;
  }

  // Key commands: "toggle" marks the agent being looked at unread, or read again.
  command(c) {
    if (c === "next-attention") {
      const list = byAttention(agents(), terminals(), marks());
      const target = nextAttention(list, focused()?.terminal, this.attentionCycle);
      if (target) run(...agentAction(target));
      else notify({ title: "No agents need your attention" });
      return;
    }
    if (c !== "toggle") return;
    const a = agents().find((a) => a.focused);
    if (a) toggle(a.address);
  }

  // The unread marks, less the ones that have served: the agent was opened again after the
  // focus had been elsewhere, it is no longer idle (it says for itself now), or it is gone.
  // A missing agent may only be unlisted while a layout loads: its mark waits.
  settle(list, now, cx) {
    const all = marks();
    for (const address of this.missing.keys()) if (!all[address]) this.missing.delete(address);
    if (!Object.keys(all).length) return all;
    const by = new Map(list.map((a) => [a.address, a]));
    const at = focused()?.pane;
    let next = null, ready;
    for (const [address, m] of Object.entries(all)) {
      const a = by.get(address);
      let keep = m;
      if (!a) {
        const machine = address.includes("/") ? address.split("/")[0] : null;
        ready ??= new Set(machines().filter(x => x.layout === "ready").map(x => x.name));
        // Only time with the layout readable counts.
        if (!ready.has(machine)) this.missing.delete(address);
        else if (!this.missing.has(address)) {
          this.missing.set(address, now);
          cx.timer.after(GONE_MS + 20, cx => cx.notify());
        } else if (now - this.missing.get(address) >= GONE_MS) keep = null;
      } else {
        this.missing.delete(address);
        if (a.status !== "idle" || (a.focused && m.left)) keep = null;
        else if (!m.left && !a.focused && at && at !== a.pane) keep = { left: true };
      }
      if (keep === m) continue;
      next ??= { ...all };
      if (keep) next[address] = keep;
      else { delete next[address]; this.missing.delete(address); }
    }
    if (next) setShared(UNREAD, next);
    return next ?? all;
  }

  // A menu may outlive its targets. Recheck status, group and pins on the final click.
  closeTargets(menu) {
    const all = terminals();
    const unread = marks();
    const list = pins.drawn(agents());
    const byAddress = new Map(list.map(a => [a.address, a]));
    const listed = new Map(list.map(a => [a.address, a.status]));
    // A kill can also stop the terminal's dependent children.
    const protectedRow = a => a?.pinned || unread[a?.address];
    return menu.actions.map(action => action.addresses.filter(address => {
      const a = byAddress.get(address);
      const children = tree(all, address);
      if (children.some(({t}) => protectedRow(byAddress.get(t.address)))) return false;
      if (action.parent) {
        return !a && all.some(t => t.address === address && t.state === "live" && t.parent === action.parent);
      }
      if (!a || protectedRow(a)) return false;
      if (action.space) return a.space === action.space;
      return sectionRank(a, children, listed) === action.rank;
    }));
  }

  closeMenu(t, menu) {
    const current = this.closeTargets(menu);
    return v_flex().id("agent-close-actions").size_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(menu.actions.length > 10, el => el.overflow_y_scrollbar())
      .children(menu.actions.map((action, i) => {
        const count = current[i].length;
        const label = action.label ?? (action.rank ? `Закрыть всех в ${SECTION[action.rank]}` : "Закрыть агента");
        return h_flex().id(`close-agents-${action.space || action.rank || "one"}`).h(31).flex_none().px(8).gap(9).rounded(7).items_center()
          .text_color(count ? t.foreground : t.dim)
          .when(count > 0, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => {
            const addresses = this.closeTargets(menu)[i];
            closeOverlay(props().overlay);
            for (const terminal of addresses) run("terminal.kill", { terminal });
          }))
          .child(svg("mods/workspace-chrome/x.svg").size(14).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().child(label))
          .when(Boolean(action.space), el => el.tooltip(label))
          .when(Boolean(action.space || action.rank), el => el.child(div().text_color(t.dim).child(String(count))));
      }));
  }

  sortMenu(t) {
    const on = sortOf().id;
    const showTasks = tasksEnabled();
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))))
      .child(div().h(1).my(4).bg(t.border))
      .child(h_flex().id("agent-tasks").h(31).px(8).gap(9).rounded(7).items_center()
        .text_color(t.foreground).cursor_pointer().hover(el => el.bg(t.hover))
        .tooltip("Read task lists from local agent sessions")
        .on_click(() => {
          setShared("powertools.features", { ...shared("powertools.features"), agent_tasks: !tasksEnabled() });
          closeOverlay(props().overlay);
        })
        .child(svg("mods/workspace-chrome/circle-check.svg").size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child("Agent tasks"))
        .when(showTasks, el => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground))));
  }

  render(cx) {
    const t = theme();
    if (props()?.closeMenu) return this.closeMenu(t, props().closeMenu);
    if (this.other) return this.other.render();
    if (props()?.sortMenu) return this.sortMenu(t);
    // The Agent tasks switch: off, forget the lists now, not on the next tick (tasks.js).
    this.tasks.observe();
    const collapsed = narrow();
    const sort = sortOf();
    const hidden = shared("names.hidden") === true;
    const now = Date.now();
    // A pin or unpin just asked for shows at once (agent-pins.js): the order, the Pinned group and the
    // buttons all go by it.
    const asked = pins.pending();
    const core = agents();
    if (!checking()) this.pinWork(asked, core, now, cx);
    const raw = pins.drawn(core, asked, now);
    const unread = this.settle(raw, now, cx);
    // A marked idle agent reads as done from here on: its dot, its section, its place.
    let list = raw.map((a) => (a.status === "idle" && unread[a.address] ? { ...a, status: "done", unread: true } : a));
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    // Agents by address: a kept helper (one with a pane) is drawn by subRow() with its tasks.
    this.byAddress = new Map(list.map((a) => [a.address, a]));
    const all = terminals();
    this.limits.update(core, all, cx);
    this.migratePins(all);
    const shown = focused()?.agent;
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map(a => [a.address, sectionRank(a, tree(all, a.address), this.listed)]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    // Helper folds, as the person chose them (shared `agents.helpersFolded`, agent-row.js). Until they
    // choose, the layout's Helpers option decides; a helper that needs you always shows (as sheet-side).
    const choices = helperChoices();

    const agentMenu = a => (_event, cx) => {
      cx.stop_propagation();
      openAgentMenu(MOD, a);
    };
    const withKids = (a, i) => {
      const subs = collapsed ? [] : tree(all, a.address);
      const helpers = helpersOf(a, subs, this.listed, choices);
      const r = row(a, i, subs, helpers);
      // Its tasks between the row and its helpers (tasks.js).
      const tasks = collapsed ? [] : this.taskView.rows(t, a, this.tasks.get(a.address), { indent: 8, hidden });
      if (helpers.folded) return [r, ...tasks];
      return [r, ...tasks, ...subs.flatMap((s) => {
        // A kept helper's tasks under it, lined up with its icon (28 px in, 13 px a tree line).
        const agent = this.byAddress.get(s.t.address);
        const own = agent ? this.taskView.rows(t, agent, this.tasks.get(s.t.address), { indent: 28 + 13 * s.lines.length, hidden }) : [];
        const chip = agent ? this.taskView.chip(t, agent, this.tasks.get(s.t.address)) : null;
        const onMenu = agent ? agentMenu(agent) : (_e, cx) => openCloseMenu(cx, [{ addresses: [s.t.address], parent: s.t.parent }]);
        return [subRow(t, s, { agent, listed: this.listed, shown, hidden, chip, compact: byPriority })
          .tooltip(this.limits.tooltip(s.t, now)).on_mouse_down("right", onMenu), ...own];
      })];
    };

    // Read the pane snapshot once: every host read copies the whole list into JS.
    const labelOf = labelsOf(list, panes(), spaces());

    const row = (a, i, subs = [], helpers = { folded: false, forced: false }) => {
      const { label, more } = labelOf(a);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .tooltip(this.limits.tooltip(a, now))
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("right", agentMenu(a))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(statusMark(t, a, true)));
      }
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || a.pinned;
      const name = full ? a.space_name || label : nameUnder({ label, more }, a);
      // Hide names: what the row says, made up.
      const shownName = !hidden ? name : full && a.space_name ? alias.project(name) : alias.label(name, a.program?.name);
      const shownMore = hidden && more ? alias.label(more, a.program?.name) : more;
      const shownMachine = hidden && machine ? alias.machine(machine) : machine;
      return agentRow(t, a, {
        name: shownName,
        more: shownMore,
        full,
        machine: shownMachine,
        tip: this.limits.tooltip(a, now),
        when: this.since(a),
        now,
        hovered: this.hovered === a.address,
        setHovered: (h) => { this.hovered = h; },
        onMenu: agentMenu(a),
        subs,
        helpers,
        listed: this.listed,
        chip: this.taskView.chip(t, a, this.tasks.get(a.address)),
        compactMark: byPriority && !a.pinned,
      });
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, rank: byPriority ? r : null, label: byPriority ? SECTION[r] : hidden ? alias.project(a.space_name) : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    const closeGroup = (rank, members) => ({ rank, addresses: members.map(a => a.address) });
    const panelMenu = (_event, cx) => {
      if (!byPriority) return openSpaceMenu(cx);
      openCloseMenu(cx, [RANK.idle, RANK.working].map(rank =>
        closeGroup(rank, list.filter(a => (rankOf(a) || RANK.idle) === rank))));
    };

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_mouse_down("right", (_event, cx) => {
          if (!byPriority && g.id !== "pinned") openSpaceMenu(cx, g.members[0].space);
          else if (g.rank === RANK.idle || g.rank === RANK.working) openCloseMenu(cx, [closeGroup(g.rank, g.members)]);
          else cx.stop_propagation();
        })
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          if (g.rank === RANK.idle) localStorage.setItem("idle.open", String(!open));
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    const needs = byPriority ? 0 : core.filter(a => a.status === "blocked").length;
    return v_flex()
      .id("agents-panel")
      .on_mouse_down("right", panelMenu)
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(h_flex().min_w(0).gap(6).items_center().text_size(11.5).font_medium().text_color(t.dim)
              .child("Агенты")
              .when(core.length > 0, el => el.child(String(core.length)))
              .when(needs > 0, el => el.child(div().truncate().text_color(t.blocked).child(`${needs} need${needs === 1 ? "s" : ""} you`))))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: MOD, kind: "popup", width: 200, height: 146, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
