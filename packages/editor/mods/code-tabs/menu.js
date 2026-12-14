// The tab's context menu, and the question before a bulk close ends programs
// or the space. Opened as this mod's popup with props { menu: "tab", target: { id, space } },
// or as its dialog with props { menu: "confirm", space, target, action }.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, keys, panes, props, run, shared, spaces, window } from "herdr";
import { ACTIONS, apply, closeTabs, isFileTab, plan } from "./tab-close.js";

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

// Bulk closes are bound per layout, since only this layout shows the mod that runs them.
function shortcut(action) {
  const sections = ["global", `layout:${shared("layout")}`];
  const k = keys().find(b => sections.includes(b.section) && b.action === action);
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

export class TabMenu {
  constructor(options, cx) {
    this.options = options;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.at = 0;
  }

  close() { closeOverlay(props().overlay); }

  items() {
    const { id, space: spaceId } = this.options.target ?? {};
    const space = spaces().find(s => s.id === spaceId);
    const all = panes();
    const command = (label, icon, name, args) => ({ label, icon, hint: shortcut(name), action: () => run(name, args) });
    const bulk = action => ({
      label: ACTIONS[action], hint: shortcut(`code-tabs.close_${action}`),
      disabled: !plan(space, id, action, all)?.ids.length, action: () => closeTabs(spaceId, id, action),
    });
    const files = (space?.tabs ?? []).filter(t => isFileTab(t, all)).length;
    return [
      command("Rename", "square-pen", "tab.rename", { id }),
      command("New tab", "plus", "code-tabs.new_terminal"),
      { ...command("Close", "x", "tab.close", { id }), separated: true },
      bulk("others"),
      bulk("right"),
      bulk("left"),
      // Only when it differs from Close All and from nothing.
      ...(files > 0 && files < space.tabs.length ? [bulk("files")] : []),
      bulk("all"),
    ];
  }

  choose(item) {
    if (!item || item.disabled) return;
    this.close();
    item.action();
  }

  move(list, by) {
    for (let i = 1; i <= list.length; i++) {
      const next = (this.at + by * i + list.length * i) % list.length;
      if (!list[next].disabled) { this.at = next; return; }
    }
  }

  render(t) {
    return this.options.menu === "confirm" ? this.confirm(t) : this.menu(t);
  }

  menu(t) {
    const list = this.items();
    if (list[this.at]?.disabled) this.move(list, 1);
    return v_flex().id("code-tab-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.move(list, 1);
        else if (e.key === "up") this.move(list, -1);
        else if (e.key === "enter") this.choose(list[this.at]);
        else if (e.key === "escape") this.close();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(list.map((item, i) => v_flex()
        .when(Boolean(item.separated), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`tab-menu-${i}`).h(31).px(8).gap(9).rounded(7).items_center()
          .text_color(item.disabled ? t.dim : t.foreground)
          .when(i === this.at && !item.disabled, el => el.bg(t.selected))
          .when(!item.disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.choose(item)))
          .child(item.icon ? svg(`mods/workspace-chrome/${item.icon}.svg`).size(14).flex_none().text_color(t.muted) : div().w(14).flex_none())
          .child(div().flex_1().truncate().child(item.label))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)))));
  }

  confirm(t) {
    const o = this.options;
    const p = plan(spaces().find(s => s.id === o.space), o.target, o.action);
    const count = p?.ids.length ?? 0;
    const yes = () => { this.close(); apply(p); };
    const title = p?.closesSpace ? "Close all tabs?" : `Close ${count} ${count === 1 ? "tab" : "tabs"}?`;
    const button = (id, label, bg, fg, border, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(border).bg(bg).text_color(fg).cursor_pointer().hover(s => s.opacity(0.88)).on_click(action).child(label);
    return v_flex().id("code-tab-confirm").track_focus(this.handle).size_full().min_h(0).p(18).gap(12).rounded(8).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "enter") yes();
        else if (e.key === "escape") this.close();
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(title))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().flex_1().min_h(0).gap(6).overflow_y_scrollbar().text_color(t.muted)
        .when(Boolean(p?.closesSpace), el => el.child(div().child(`The space “${p.name}” closes with its last tab.`)))
        .when(Boolean(p?.running.length), el => el.child(div().child(`This ends ${p.running.join(", ")}.`))))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(button("no", "Cancel", t.raised, t.foreground, t.input, () => this.close()))
        .child(button("yes", p?.closesSpace ? "Close space" : count === 1 ? "Close tab" : "Close tabs", t.solid, t.solid_foreground, t.solid, yes)));
  }
}
