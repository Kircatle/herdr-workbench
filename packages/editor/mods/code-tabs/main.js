import { loadProjectIcons, projectIcon } from "./project-icons.js";
import { TabMenu } from "./menu.js";
import { ACTIONS, closeTabs } from "./tab-close.js";
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, spaces, panes, terminals, focused, exec, run, openOverlay, theme, window, shared, setShared, layout, settings, props, nextCommand } from "herdr";

// What the files-code tree is dragging: { path, props, ended?, open?(space, index, cx) } (no open: a folder).
const DRAG = Symbol.for("herdr.files-code.drag");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function toggleReader() {
  const center = find(layout(), "work-center");
  if (!find(center, "openspec-reader")) return;
  const child = center.active === "openspec-reader" ? "main" : "openspec-reader";
  run("layout.select", { stack: center.id, child });
}

const enabledPanels = () => shared("workspace.panels") ?? ["files", "changes"];

function tool(t, id, title, icon, active, click, compact = false) {
  return h_flex().id(id).relative().size(compact ? 26 : 36).flex_none().items_center().justify_center()
    .rounded(compact ? 6 : 8).text_color(active ? t.foreground : t.muted)
    .when(active, el => el.bg(t.selected))
    .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(title)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(click)
    .child(icon.size(compact ? 15 : 21))
    .when(active && !compact, el => el.child(div().absolute().left(-2).top(8).w(2).h(20).rounded(1).bg(t.accent)));
}

function panelTools(t, root, compact = false) {
  const panel = find(root, "panel"), body = find(panel, "panel-body");
  const enabled = enabledPanels(), buttons = [];
  for (const [id, label, icon] of [["files", "Files", "mods/files/file.svg"], ["changes", "Changes", "mods/changes/changes.svg"]]) {
    if (!enabled.includes(id) || !find(body, id)) continue;
    const on = !panel.hidden && body.active === id;
    buttons.push(tool(t, "panel-" + id, label, svg(icon), on, () => {
      if (on) run("layout.hide", { id: "panel" });
      else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
    }, compact));
  }
  const center = find(root, "work-center");
  if (find(center, "openspec-reader")) {
    const reading = center.active === "openspec-reader";
    buttons.push(tool(t, "panel-openspec-reader", reading ? "OpenSpec · Return to tabs" : "OpenSpec",
      svg("mods/openspec-reader/openspec.svg"), reading, toggleReader, compact));
  }
  return buttons;
}

function renderRail(group, t, root) {
  const column = v_flex().size_full().items_center().py(2).gap(4);
  if (group === "panels") return column.children(panelTools(t, root));
  if (group === "skillshare") {
    const panel = find(root, "skillshare-panel");
    return column.when(panel, el => el.child(tool(t, "toggle-skillshare", "Skillshare",
      image("mods/skillshare/mark.svg"), !panel.hidden, () => run("layout.toggle", { id: panel.id }))));
  }
  const sidebar = find(root, "sidebar");
  return column.justify_end()
    .child(tool(t, "search", "Go to a tab, space or agent", svg("mods/workspace-chrome/search.svg"),
      false, () => run("mod.open", { name: "picker" })))
    .when(sidebar, el => el.child(tool(t, "sidebar-toggle", sidebar.hidden ? "Show right sidebar" : "Hide right sidebar",
      svg("mods/workspace-chrome/panel-right.svg"), !sidebar.hidden, () => run("layout.toggle", { id: sidebar.id }))));
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  if (lead?.mod === "files-code" && tab.named) return tab.name.split(/[\\/]/).pop() || tab.name;
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

const reviews = () => globalThis[Symbol.for("herdr.git-reviews")];
const reviewMode = space => space && reviews()?.mode?.(space.id);
const reviewFolder = (path, machine) => path && reviews()?.isReviewFolder?.(path, machine);

// Older layouts and reviews without a local checkout can still have tabs
// for different snapshots in one space. Keep those tabs and their drafts.
function reviewTabs(space, session, documents) {
  const tabs = space?.tabs ?? [];
  if (!session || !tabs.length) return tabs;
  const live = panes();
  return tabs.filter(tab => {
    const own = live.filter(p => p.tab === tab.id);
    return !own.length || own.some(p => {
      const diff = documents[p.pane]?.diff;
      return diff?.kind !== "review" || diff.commit === session.id;
    });
  });
}

function reviewLabel(session, opening, t) {
  const { prefix, number, head, shortSha, preparing, worktree, worktreeError } = session;
  const name = prefix + " #" + number;
  const details = [name, head, shortSha].filter(Boolean).join(" · ");
  const status = preparing ? "Preparing worktree…" : worktreeError;
  const retry = worktreeError && session.terminal && !preparing ? "Use + → Terminal to retry." : null;
  return div().id("review-mode").flex_none().px(8).text_size(12).font_semibold().text_color(t.accent)
    .tooltip([details, session.branch, worktree, status, retry].filter(Boolean).join("\n"))
    .child(opening ? "Opening " + name + "…" : name);
}

// Core can inherit a live shell's cwd itself. An editor pane has no shell,
// so keep the last terminal directory separately for each space.
const folderKey = space => "last-terminal-folder:" + space.id;
const terminalMachine = address => address.includes("/") ? address.split("/")[0] : null;

function rememberFolder(space) {
  const focus = focused();
  if (!space || focus?.space !== space.id || !focus.pane || !focus.terminal || !focus.cwd) return;
  const machine = terminalMachine(focus.terminal);
  if (machine === space.machine && !reviewFolder(focus.cwd, machine) && localStorage.getItem(folderKey(space)) !== focus.cwd)
    localStorage.setItem(folderKey(space), focus.cwd);
}

async function newTerminal(space) {
  const session = reviewMode(space);
  if (session) return session.terminal?.();
  const args = space ? { space: space.id } : {};
  const focus = focused();
  // A review shell can outlive the mode. Don't inherit its worktree in Local.
  const fromReview = focus?.terminal && reviewFolder(focus.cwd, terminalMachine(focus.terminal));
  if (space && focus?.space === space.id && (!focus.terminal || fromReview)) {
    const doc = !focus.terminal && shared("files-code.documents")?.[focus.pane];
    const folder = [localStorage.getItem(folderKey(space)), (doc?.on ?? null) === space.machine && doc?.root,
      fromReview && space.folder].find(path => path && !reviewFolder(path, space.machine));
    if (folder) {
      // The directory may have been deleted while the editor was open.
      // Omitting folder keeps Herdr's normal fallback in that case.
      const windowsPath = /^(?:[a-z]:[\\/]|\\\\)/i.test(folder);
      try {
        const check = await exec(windowsPath ? "cmd.exe" : "pwd", windowsPath ? ["/d", "/c", "cd"] : [],
          { cwd: folder, on: space.machine });
        if (check.code === 0) args.folder = folder;
      } catch { /* Use the space's default directory. */ }
      if (!spaces().some(s => s.id === space.id)) return;
      if (focused()?.space !== space.id) args.focus = false;
    }
  }
  run("tab.new", args);
}

// GigaCode's prompt handles Ctrl+Z and Ctrl+Shift+Z. Preserve the original
// Command chord for other terminals, where Ctrl+Z could suspend the process.
function terminalUndo(redo) {
  const focus = focused();
  const terminal = focus?.shown ?? focus?.terminal;
  if (!terminal) return;
  const term = terminals().find(t => t.address === terminal);
  if (term?.state !== "live") return;
  const gigacode = (term.report?.app ?? term.program?.key) === "gigacode";
  const keys = (gigacode ? "ctrl-" : "super-") + (redo ? "shift-z" : "z");
  run("terminal.send_key", { terminal, keys });
}

export default class Tabs extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) { this.menu = new TabMenu(options, cx); return; }
    // Only the tab strip should listen for commands and restore per-space state.
    if (options?.rail) { this.rail = options.rail; return; }
    if (!checking()) {
      loadProjectIcons(cx);
      cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (command === "openspec") {
            toggleReader();
            continue;
          }
          if (command === "terminal_undo" || command === "terminal_redo") {
            if (!this.reading) terminalUndo(command === "terminal_redo");
            continue;
          }
          const space = spaces().find(s => s.active), tab = space?.tabs.find(t => t.active);
          if (command === "new_terminal") {
            cx.spawn(() => newTerminal(space));
            continue;
          }
          const action = command.replace(/^close_/, "");
          if (action in ACTIONS && tab) closeTabs(space.id, tab.id, action);
        }
      });
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    // Older installations saved the reader as a choice in the Files stack.
    for (const id in this.panels) if (this.panels[id] === "openspec-reader") delete this.panels[id];
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = space.id in this.panels ? this.panels[space.id] : "files";
        const want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    if (this.rail) return renderRail(this.rail, t, layout());
    const space = spaces().find(p => p.active);
    shared("git-reviews.changed");
    const review = reviewMode(space);
    if (!checking()) rememberFolder(space);
    const opening = space && reviews()?.opening?.(space.id);
    const documents = shared("files-code.documents") ?? {};
    const shown = reviewTabs(space, review, documents);
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const root = layout(), rail = find(root, "activity-bar"), w = window();
    const center = find(root, "work-center");
    const reading = center?.active === "openspec-reader";
    // Keyboard navigation, opening a file or following an agent should reveal the new tab.
    if (reading && this.reading && (space?.id !== this.space || selected !== this.selected))
      run("layout.select", { stack: center.id, child: "main" });
    this.reading = reading;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    // A tree drag over the bar marks the slot it would land in (0 = before the first tab).
    const over = (e, slot, cx) => {
      const drag = globalThis[DRAG];
      const at = drag?.open && !drag.ended && e.pressed_button === "left" ? slot : null;
      if (at !== this.dropAt) { this.dropAt = at; cx.notify(); }
    };
    const drop = cx => {
      const drag = globalThis[DRAG], at = this.dropAt;
      if (at == null) return false;
      this.dropAt = null;
      cx.notify();
      if (!drag || !space || (drag.ended && Date.now() - drag.ended > 250)) return false;
      globalThis[DRAG] = null;
      drag.open(space.id, at + 1, cx);
      return true;
    };
    const kinds = shared("files-code.tabs") ?? {};
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const dark = settings().dark;
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const current = c.active && !reading;
      const own = panes().filter(p => p.tab === c.id);
      // A file preview: the next file clicked in the tree replaces it (see files-code).
      const preview = own.length === 1 && own[0].mod === "files-code" && kinds[c.id]?.kind !== "pinned";
      const marker = this.dropAt === i ? "left" : this.dropAt === shown.length && i === shown.length - 1 ? "right" : null;
      return h_flex().id(`tab-${c.id}`).relative().h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(current ? t.border : t.chrome).bg(current ? t.raised : t.chrome).text_color(current ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_move((e, cx) => {
          this.overTab = e.position;
          over(e, i + (e.local_position.x > e.bounds.width / 2 ? 1 : 0), cx);
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation(); this.pressed = i;
          if (e.click_count !== 2) return;
          if (preview) setShared("files-code.tabs", { ...kinds, [c.id]: { space: space.id, kind: "pinned" } });
          else run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", (_e, cx) => {
          if (drop(cx)) { this.pressed = null; return; }
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else {
            if (reading) run("layout.select", { stack: center.id, child: "main" });
            run("tab.select", { id: c.id });
          }
        })
        .on_mouse_up("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "code-tabs", kind: "popup", width: 236, props: { menu: "tab", target: { id: c.id, space: space.id } } }); })
        .when(lead?.mod === "files-code", el => el.tooltip(preview ? `${c.name} · preview, double-click to keep` : c.name)
          .child(image(projectIcon(documents[lead.pane]?.file ?? c.name, dark)).size(16).flex_none()))
        .when(lead?.mod === "openspec-reader", el => el.tooltip(name)
          .child(svg("mods/openspec-reader/openspec.svg").size(16).flex_none()))
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        // The UI font may have no italic face, so a preview is also dimmer.
        .child(div().max_w(170).truncate().when(preview, el => el.italic().text_color(c.active ? t.muted : t.dim)).child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(current, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))))
        .when(Boolean(marker), el => el.child(div().absolute().top(4).bottom(4).w(2).rounded(1).bg(t.accent)
          .when(marker === "left", m => m.left(-2)).when(marker === "right", m => m.right(-2))));
    };
    // The sidebar is on the right in Workbench. Leave the full inset for macOS.
    const sidebar = !rail && find(root, "sidebar");
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    this.syncPanel(space, panel, body, enabledPanels());
    return h_flex().id("code-tabs").size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center()
      .bg(this.dropAt == null ? t.chrome : t.selected).border_b(1).border_color(this.dropAt == null ? t.border : t.accent)
      .when(this.dropAt != null, el => el.cursor_copy())
      // A tab under the pointer already chose the slot for this move.
      .on_mouse_move((e, cx) => { if (this.overTab?.x !== e.position.x || this.overTab?.y !== e.position.y) over(e, shown.length, cx); })
      // GPUI reports no hover during a native drag: watch the pointer leave the bar instead.
      .when(this.dropAt != null, el => el.on_window_mouse_move((e, cx) => {
        const p = e.local_position, b = e.bounds;
        if (e.pressed_button === "left" && p.x >= 0 && p.y >= 0 && p.x < b.width && p.y < b.height) return;
        this.dropAt = null;
        cx.notify();
      }))
      .on_mouse_up("left", (_e, cx) => { this.pressed = null; drop(cx); })
      .on_scroll_wheel(e => this.wheel(e))
      .when(rail, el => el.child(h_flex().flex_none().items_center().gap(8).pl(4).pr(18)
        .child(image("frame/welcome/herdr.png").size(20).rounded(5))
        .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!!(opening || review), el => el.child(reviewLabel(opening ?? review, !!opening, t)))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu-code", kind: "popup", width: 250, height: 512 })))
      // Standalone tab strips can still control panels without a separate rail.
      .when(!rail, el => el.children(panelTools(t, root, true)))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/code-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/code-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/code-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
