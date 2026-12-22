// Adapted from Herdr Power Tools file-explorer/menu.js (see NOTICE.txt).
// Keep the popup in Files so a click, a picker and its result share the same tree.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popup, ScrollHandle } from "gpui-base";
import { settings, theme } from "herdr";
import { absolute } from "./navigation.js";
import { history } from "./source-git.js";
import * as external from "./external-apps.js";
import * as desktop from "./tree-desktop.js";

const icons = {
  editor: "file-text", diff: "git-compare", history: "clock", back: "chevron-left",
  file: "file-plus", folder: "folder-plus", find: "search", rename: "square-pen",
  duplicate: "layers", paste: "clipboard", add: "files", delete: "trash",
  reveal: "folder", settings: "settings", relative: "copy", copyPath: "copy",
};
const assets = new Set(["clipboard", "copy", "file-plus", "open", "trash"]);
export function icon(action) {
  const name = icons[action] ?? action;
  const base = assets.has(name) ? "files-code/assets" : "workspace-chrome";
  return svg("mods/" + base + "/" + name + ".svg").size(15).flex_none();
}

const base = path => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

export function menuRows(menu) {
  const { path, dir, context, git, apps, ghost, paths } = menu;
  const { cwd, on } = context;
  const full = path ? absolute(cwd, path) : cwd;
  const into = dir ? full : full.slice(0, full.lastIndexOf("/")) || "/";
  const rows = [{ section: paths ? paths.length + " items" : base(full) }];
  const item = (id, label, rule = false, extra = {}) => rows.push({ id, label, rule, ...extra });
  const remove = () => item("delete", desktop.canTrash(on) ? "Move to " + desktop.trashName() + "…" : "Delete Permanently…", true);
  if (paths) {
    if (desktop.canShare(on)) item("copy", "Copy");
    item("copyPath", "Copy Path", rows.length > 1);
    item("relative", "Copy Relative Path");
    remove();
    return rows;
  }
  if (menu.commits) {
    item("back", "Back to File");
    if (menu.message) rows.push({ section: menu.message });
    for (const commit of menu.commits)
      item("commit", commit.id.slice(0, 8) + "  " + commit.title, false,
        { icon: "history", commit: commit.id, tip: commit.title + " · " + commit.author + " · " + commit.age });
    return rows;
  }
  if (!dir && !ghost) item("editor", "Open in Editor");
  if (!dir && git?.change) item("diff", "Open Diff");
  if (!dir && git?.history) item("history", "Open History");
  if (!ghost) {
    item("file", "New File…", rows.length > 1);
    item("folder", "New Folder…");
    if (dir) item("find", "Find in Folder…");
    if (path) {
      item("rename", "Rename…", true);
      item("duplicate", "Duplicate");
    }
    if (desktop.canShare(on)) {
      if (path) item("copy", "Copy", true);
      item("paste", "Paste in “" + base(into) + "”", !path);
      item("add", "Add Files…");
    }
  }
  item("copyPath", "Copy Path", rows.length > 1);
  if (path) item("relative", "Copy Relative Path");
  if (path && !ghost) remove();

  // Append results of local probes. Never move the keyboard selection while they run.
  function applications(section, target, choices) {
    if (!choices.length) return;
    rows.push({ section, rule: true });
    for (const { id, label } of choices)
      item("app", label, false, { icon: external.isReveal(id) ? "reveal" : "open", app: id, target });
  }
  if (apps && !on) {
    const repo = git?.root, project = repo || cwd;
    if (path && !ghost) {
      const target = { path: full, dir, repo };
      applications(dir ? "Folder · " + base(full) : "File · " + base(full), target, external.choices(apps, target));
    }
    if (project !== full || !path) {
      const target = { path: project, dir: true };
      applications("Project · " + base(project), target, external.choices(apps, target));
    }
    if (apps.settingsInstalled) item("settings", "Configure external apps…", true);
  }
  if (on && menu.localCopy && !dir && !ghost)
    applications("Local copy on this Mac", { path: full, dir: false, localCopy: true }, [
      { id: "default", label: "Open with Default App" }, { id: "reveal", label: "Reveal in Finder" },
    ]);
  return rows;
}

export class TreeMenu {
  constructor(actions, path, dir, ghost, paths, cx) {
    this.actions = actions;
    this.path = path;
    this.dir = dir;
    this.ghost = ghost;
    this.paths = paths;
    this.context = actions.owner.context;
    this.git = actions.owner.gitTree.target(path);
    this.index = 0;
    this.scroll = ScrollHandle.new();
    const { cwd, on } = this.context;
    if (!paths && (!on || (!dir && !ghost))) cx.spawn(async cx => {
      if (!on) this.apps = await external.load(on);
      else this.localCopy = await desktop.hasLocalCopy(absolute(cwd, path));
      if (actions.menu === this) cx.notify();
    });
  }

  choose(row, cx) {
    if (this.actions.menu !== this || !this.actions.owner.current(this.context)) return;
    if (row.id === "back" || row.id === "history") {
      this.index = 0;
      this.scroll.scroll_to_item(0);
      this.commits = null;
      if (row.id === "history") {
        const pending = this.commits = [];
        this.message = "Loading history…";
        cx.spawn(async cx => {
          try {
            const commits = await history({ root: this.git.root, on: this.context.on, head: "HEAD" }, this.git.file);
            if (this.commits !== pending) return;
            this.commits = commits;
            this.message = commits.length ? "" : "No commits for this path";
          } catch (error) {
            if (this.commits === pending) this.message = error.message;
          }
          if (this.actions.menu === this) cx.notify();
        });
      }
      cx.notify();
    } else this.actions.choose(row, this, cx);
  }

  key(e, cx) {
    const rows = menuRows(this), choices = rows.filter(row => row.id);
    if (e.key === "enter") this.choose(choices[this.index], cx);
    else if (e.key === "up" || e.key === "down") {
      this.index = (this.index + (e.key === "up" ? -1 : 1) + choices.length) % choices.length;
      this.scroll.scroll_to_item(rows.indexOf(choices[this.index]));
    } else return false;
    cx.stop_propagation(); cx.notify(); return true;
  }

  anchor(element) {
    const t = theme(), rows = menuRows(this);
    const height = (globalThis.window?.viewport_size?.().height ?? 800) / (settings().zoom || 1);
    const max = Math.max(112, Math.min(700, height - 40));
    const total = rows.reduce((h, row) => h + (row.rule ? 9 : 0) + (row.section ? 23 : 28), 0);
    let index = 0;
    const list = v_flex().id("file-actions-list").h(Math.min(max, total)).track_scroll(this.scroll).overflow_y_scrollbar()
      .children(rows.map((row, i) => v_flex().flex_none()
        .when(row.rule, el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(row.section
          ? div().h(23).px(8).pt(3).text_size(11).text_color(t.dim).truncate().tooltip(row.section).child(row.section)
          : h_flex().id("file-action-" + row.id + "-" + i).h(28).px(8).gap(8).items_center().rounded(5)
            .cursor_pointer().when(index++ === this.index, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .text_color(row.id === "delete" ? t.ansi1 : t.foreground)
            .accessibility_label(row.label).when(row.tip || row.label.length > 26, el => el.tooltip(row.tip || row.label))
            .child(icon(row.icon || row.id)).child(div().flex_1().min_w(0).truncate().child(row.label))
            .on_click((_e, cx) => { cx.stop_propagation(); this.choose(row, cx); }))));
    const items = v_flex().id("file-actions-menu").w(this.commits ? 348 : 242).p(5).rounded(8).border_1()
      .border_color(t.border).bg(t.popover).text_size(13).shadow_lg()
      .on_mouse_down_out((_e, cx) => { if (this.actions.menu === this) { this.actions.menu = null; cx.notify(); } })
      .child(list);
    return Popup.new("file-actions-anchor", element).w_full().flex_none().anchor("top_left").content(items);
  }
}
