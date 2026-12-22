// Adapted for Workbench (NOTICE.txt). Target the clicked agent, even when another pane has focus.
// An agent row's right-click menu and the layout's terminal popup.
// ↑/↓ move, Enter runs, Esc closes. Drawn like Herdr's own menu.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, run, props, openOverlay, closeOverlay, theme, keys, window } from "herdr";
import { marked, mark, unmark } from "./unread.js";
import { formatShortcut } from "./shortcut.js";
import * as pins from "./agent-pins.js";

// The palette command can also have a user-defined key.
const TOGGLE = "agents-limits.toggle";

// Opens the menu for agent `a`, as a popup of `mod` (the mod calling).
export function openAgentMenu(mod, a) {
  openOverlay({ mod, kind: "popup", width: 244, height: 250, props: { agentMenu: { address: a.address, mod } } });
}

// The key bound to a command, for the hint on the right, written as Herdr's menus write it.
function shortcut(name, bindings = keys()) {
  return formatShortcut(bindings.find((b) => b.action === name)?.keys, window()?.platform === "macos");
}

// Recheck at click time, including for a hover button built before a status change.
export function closeIdle(agent) {
  const current = agents().find(a => a.address === agent.address);
  if (current?.status !== "idle" || !current.pane || current.pane !== agent.pane) return;
  if (!pins.pinnedOf(current) && !marked(current.address)) run("pane.close", { pane: current.pane });
}

function rows(address, mod) {
  // Drawn as the list draws it: a pin just asked for shows at once (agent-pins.js).
  const a = pins.drawn(agents().filter((a) => a.address === address))[0];
  if (!a) return [];
  const unread = marked(address);
  // The toggle key acts on the agent being looked at: its hint belongs on that row only.
  const hint = a.focused ? shortcut(TOGGLE) : "";
  const cwd = panes().find(p => p.pane === a.pane && p.terminal === address)?.cwd;
  return [
    { label: "Focus Agent", icon: "mods/workspace-chrome/terminal.svg", act: () => run("agent.focus", { terminal: address }) },
    ...(a.pane ? [{ label: "Rename…", icon: "mods/workspace-chrome/square-pen.svg", act: () => run("pane.rename", { pane: a.pane }) }] : []),
    { label: "Copy Terminal Address", icon: `mods/${mod}/copy.svg`, act: cx => cx.write_to_clipboard(address) },
    ...(cwd ? [{ label: "Copy Working Directory", icon: "mods/workspace-chrome/folder.svg", act: cx => cx.write_to_clipboard(cwd) }] : []),
    ...(unread ? [{ label: "Mark as read", icon: `mods/${mod}/read.svg`, hint, act: () => unmark(address) }]
      : a.status === "idle" ? [{ label: "Mark as unread", icon: `mods/${mod}/unread.svg`, hint, act: () => mark(address) }] : []),
    { label: a.pinned ? "Unpin" : "Pin to the top", icon: `mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`, act: () => pins.toggle(a) },
    ...(!a.pinned && a.status === "idle" && !unread && a.pane ? [{ label: "Close", rule: true, icon: "mods/pane/close.svg", act: () => closeIdle(a) }] : []),
  ];
}

// Codex paints its own selection in both the transcript and the composer.
// Herdr can't see that range. Super+C (Cmd+C on macOS) asks Codex to copy
// without sending Ctrl+C, which can interrupt a turn when nothing is selected.
const codexCopy = term => term.state === "live" && (term.program?.key === "codex" || term.report?.app === "codex");

// Copy, paste and find take no target argument. Never send them to the
// previously focused split, even if the clicked terminal has disappeared.
function terminalAction({ target: { pane, terminal }, overlay }, name, cx) {
  const current = () => {
    const f = focused();
    return (f?.shown ?? f?.terminal) === terminal;
  };
  const finish = () => {
    const term = terminals().find(t => t.address === terminal);
    closeOverlay(overlay);
    if (!term || !current()) return;
    if (name === "terminal.copy" && !term.selection) {
      if (codexCopy(term)) run("terminal.send_key", { terminal, keys: "super-c" });
      return;
    }
    run(name);
  };
  if (current()) return finish();
  const model = panes().find(p => p.pane === pane);
  if (model && model.terminal !== terminal) return closeOverlay(overlay);
  run("pane.focus", model ? { pane } : { terminal });
  // Herdr applies run() after the event. Keep this popup alive until the
  // new focus can be checked, and cancel the action if the popup is lost.
  cx.timer.after(0, finish);
}

function paneRows(target) {
  const { pane, terminal } = target;
  const all = terminals(), term = all.find(t => t.address === terminal);
  const parent = term?.parent && all.find(t => t.address === term.parent);
  const model = panes().find(p => p.pane === pane);
  const program = term?.labels?.["herdr.right-click"] === "program";
  const list = [], bindings = keys();
  const item = (label, icon, name, args, rule = false) => {
    const key = name === "pane.split" ? name + ":" + args.direction : name;
    list.push({ label, icon: "mods/" + icon + ".svg", hint: shortcut(key, bindings), rule,
      disabled: name === "terminal.copy" && !term.selection && !codexCopy(term), name, args });
  };
  if (term) {
    item("Copy", "agents-limits/copy", "terminal.copy");
    item("Paste", "agents-limits/clipboard", "terminal.paste");
    item("Select All", "agents-limits/select-all", "terminal.select_all", { terminal });
    item("Find…", "workspace-chrome/search", "terminal.search");
  }
  // Preserve Herdr's pane controls. Layout blocks and floating terminals
  // don't have model panes to rename, split, zoom or close.
  if (model) {
    item("Rename…", "workspace-chrome/square-pen", "pane.rename", { pane }, !!term);
    item("Split Right", "workspace-chrome/panel-right", "pane.split", { direction: "right", pane });
    item("Split Down", "workspace-chrome/panel-bottom", "pane.split", { direction: "down", pane });
    item(model.zoomed ? "Unzoom" : "Zoom", "workspace-chrome/square", "pane.zoom", { pane });
  }
  if (term) item(program ? "Use Herdr Right-Click Menu" : "Send Right-Clicks to Pane", "workspace-chrome/terminal",
    "terminal.right_click", { terminal, to: program ? "menu" : "program" }, true);
  if (parent) item("Send Back to " + (parent.name || parent.address), "workspace-chrome/chevron-left", "terminal.park", { terminal });
  if (model) item("Close Pane", "pane/close", "pane.close", { pane }, true);
  return list;
}

export default class AgentMenu {
  init(cx) {
    this.at = props()?.agentMenu ? 0 : -1;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const list = p.tab === "pane" ? paneRows(p.target) : rows(p.agentMenu?.address, p.agentMenu?.mod);
    const choose = (r, cx) => {
      if (!r || r.disabled) return;
      if (r.name && !r.args) return terminalAction(p, r.name, cx);
      closeOverlay(p.overlay);
      if (r.name) run(r.name, r.args);
      else r.act(cx);
    };
    // The popup is as tall as its rows, so nothing here may scroll.
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down" || e.key === "up") {
          const step = e.key === "down" ? 1 : -1;
          if (this.at < 0 && step < 0) this.at = 0;
          for (let n = 0; n < list.length; n++) {
            this.at = (this.at + step + list.length) % list.length;
            if (!list[this.at].disabled) break;
          }
        } else if (e.key === "enter") choose(list[this.at], cx);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(list.map((r, i) => v_flex().flex_none()
        .when(Boolean(r.rule), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`mi-${i}`).h(31).px(8).gap(9).rounded(7).items_center()
          .accessibility_label(r.label).text_color(r.disabled ? t.dim : t.foreground)
          .when(!r.disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover))
            .when(i === this.at, row => row.bg(t.selected)).on_click((_e, cx) => choose(r, cx)))
          .child(svg(r.icon).size(14).flex_none().text_color(r.disabled ? t.dim : t.muted))
          .child(div().flex_1().min_w(0).truncate().child(r.label))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(r.hint ?? "")))));
  }
}
