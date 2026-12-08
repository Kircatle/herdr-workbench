import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, focused, panes, shared, setShared, exec, checking } from "herdr";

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

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.timer.every(4000, cx => {
      if (window()?.visible !== false) this.refreshBranch(cx, true);
    });
  }

  refreshBranch(cx, poll = false) {
    const space = spaces().find(s => s.active), focus = focused();
    const pane = focus?.pane && panes().find(p => p.pane === focus.pane);
    const doc = pane?.mod === "files-code" && shared("files-code.documents")?.[pane.pane];
    let cwd = pane?.cwd || focus?.cwd || space?.folder, on = space?.machine ?? null;
    if (doc) {
      const file = doc.currentFile ?? doc.file;
      const full = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(file) ? file : doc.root.replace(/[\\/]$/, "") + "/" + file;
      const slash = Math.max(full.lastIndexOf("/"), /^[A-Za-z]:|^\\\\/.test(full) ? full.lastIndexOf("\\") : -1);
      cwd = full.slice(0, slash + 1);
      on = doc.on;
    } else {
      if (focus?.pane === null && focus.terminal) on = focus.terminal.includes("/") ? focus.terminal.split("/")[0] : null;
      const remote = !on && Object.entries(shared("remote.folders") ?? {})
        .find(([path]) => cwd === path || cwd?.startsWith(path + "/"))?.[1];
      if (remote) { on = remote.machine; cwd = remote.root; }
    }
    if (pane?.mod === "files-code" && !doc) cwd = null;
    const key = JSON.stringify([on, cwd]), target = focus?.pane ?? focus?.terminal;
    if (key !== this.branchContext?.key) {
      this.branchContext = { key, cwd, on };
      this.branch = "";
    } else if (this.branchContext.busy || (!poll && this.branchContext.target === target)) return;
    this.branchContext.target = target;
    if (!cwd) return;
    const context = this.branchContext;
    context.busy = true;
    cx.spawn(async cx => {
      let label = "";
      try {
        const ref = await exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on });
        if (ref.code === 0) label = ref.stdout.trim().replace(/^refs\/heads\//, "");
        else if (ref.code === 1) {
          const head = await exec("git", ["rev-parse", "--short", "HEAD"], { cwd, on });
          if (head.code === 0) label = "HEAD @ " + head.stdout.trim();
        }
      } catch { /* Git is optional and a remote may be offline. */ }
      context.busy = false;
      if (context === this.branchContext && this.branch !== label) { this.branch = label; cx.notify(); }
    });
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  render(cx) {
    if (!checking()) {
      this.refreshBranch(cx);
      const focus = focused();
      const entry = { space: focus?.space, pane: focus?.pane, terminal: focus?.terminal, name: this.branch || "",
        cwd: this.branchContext?.cwd, on: this.branchContext?.on };
      const signature = JSON.stringify(entry);
      if (this.publishedBranch !== signature) {
        this.publishedBranch = signature;
        setShared("code-status.branch", entry);
      }
    }
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(this.branch), el => el.child(h_flex().gap(6).items_center().min_w(0).tooltip(this.branch)
        .child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none())
        .child(div().max_w(320).truncate().text_color(t.foreground).child(this.branch))))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
