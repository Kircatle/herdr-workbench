import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar } from "gpui-base";
import { byName, strongerMark } from "./git-tree.js";
import { treeStatus } from "./tree-status.js";
import { projectIcon } from "./project-icons.js";
import { reviewCount, reviewFile } from "./source-control.js";

// Overlay changes (including paths deleted from the head) on that commit's
// own tree. No checkout paths, unsaved buffers or file operations belong here.
function child(parent, name, dir) {
  const key = (dir ? "d:" : "f:") + name;
  let item = parent.children.get(key);
  if (!item) {
    const path = parent.path ? parent.path + "/" + name : name;
    item = { name, path, dir, depth: parent.depth + 1 };
    if (dir) item.children = new Map();
    parent.children.set(key, item);
    parent.sorted = null;
  }
  return item;
}

export function reviewEnvRow(session, t, dark, current) {
  return h_flex().id("review-dotenv").flex_none().h(30).px(12).gap(7)
    .items_center().cursor_pointer().hover(s => s.bg(t.hover))
    .tooltip("Worktree only · " + session.worktree + "/.env")
    .on_click(() => { if (current()) session.openEnv(); })
    .child(image(projectIcon(".env", dark)).size(16).flex_none())
    .child(div().flex_1().min_w(0).child(".env"))
    .child(div().text_size(12).text_color(t.accent).child(session.env === "ready" ? "Edit .env" : "Copy…"));
}

export class ReviewTree {
  constructor(session, scroll, previous) {
    this.session = session;
    this.version = session.version;
    this.expanded = new Set(previous?.rows?.filter(item => item.dir && item.open).map(item => item.path));
    this.scroll = scroll;
    this.root = { path: "", depth: -1, children: new Map(), present: true, open: true };
    for (const file of session.files) {
      const parts = file.filename.split("/");
      const mark = reviewFile(file).status;
      // Keep the provider's R/C/T on the file. They count as modifications
      // when combining descendant colors, including in collapsed folders.
      const folderMark = ["R", "C", "T"].includes(mark) ? "M" : mark;
      let item = this.root;
      for (let i = 0; i < parts.length; i++) {
        item = child(item, parts[i], i < parts.length - 1);
        if (item.dir && this.expanded.has(item.path)) item.open = true;
        item.mark = item.dir ? strongerMark(item.mark, folderMark) : mark;
      }
      item.file = file;
    }
  }

  close() {
    this.closed = true;
  }

  current() {
    return !this.closed && this.version === this.session.version;
  }

  load(folder, cx) {
    if (!folder.present || folder.read || this.failed || !this.current()) return;
    folder.read = true;
    cx.spawn(async cx => {
      try {
        const entries = await this.session.folder(folder.path);
        if (!this.current()) return;
        for (const { name, dir } of entries) {
          const item = child(folder, name, dir);
          if (dir && !item.present && (this.expanded.has(item.path) || this.selected?.startsWith(item.path + "/"))) item.open = true;
          item.present = true;
          if (!dir) item.file = this.session.fileAt(item.path);
        }
        folder.listed = true;
      } catch (error) {
        if (!this.current()) return;
        folder.read = false;
        this.failed = String(error?.message ?? error);
      }
      // Loading unrelated folders must not pull the user back to the
      // selection if they've scrolled through a large tree.
      this.rebuild(cx, !folder.path || this.selected?.startsWith(folder.path + "/"));
      cx.notify();
    });
  }

  rebuild(cx, reveal) {
    const rows = this.rows = [];
    const visit = folder => {
      this.load(folder, cx);
      folder.sorted ??= [...folder.children.values()].sort(byName);
      for (const item of folder.sorted) {
        // Only a successful listing can confirm a whole directory is gone.
        item.ghost = item.mark === "D" && (!item.dir || (!item.present && (folder.listed || folder.ghost)));
        rows.push(item);
        if (item.dir && item.open) visit(item);
      }
    };
    visit(this.root);
    const index = reveal && this.selected ? rows.findIndex(item => !item.dir && item.path === this.selected) : -1;
    if (index >= 0) cx.spawn(async () => {
      if (this.current() && this.rows === rows) this.scroll.scroll_to_item(index, "center");
    });
  }

  select(path, cx) {
    if (path === this.selected && this.rows) return;
    this.selected = path;
    let parent = this.root;
    for (const name of path?.split("/").slice(0, -1) ?? []) {
      parent = parent.children.get("d:" + name);
      if (!parent) break;
      parent.open = true;
    }
    this.rebuild(cx, true);
  }

  render(cx, t, dark, openFile) {
    const rows = this.rows, height = 28;
    const { session } = this;
    // Comments may change without a new comparison or any folder reads.
    const comments = !session.comparison ? session.comments : null;
    const env = !session.comparison && session.worktree && (session.env === "ready" || session.env === "available");
    const revision = session.comparison?.label ?? session.head;
    const row = item => {
      const { path, dir, open, mark } = item;
      const count = dir ? 0 : comments?.count(path) ?? 0;
      const active = !dir && path === this.selected;
      const line = h_flex().h(height).w_full().pl(12 + Math.min(item.depth, 10) * 16).pr(12).gap(7)
        .items_center().cursor_pointer().overflow_hidden()
        .when(active, el => el.bg(t.selected).border_l(2).border_color(t.accent))
        .when(!active, el => el.hover(s => s.bg(t.hover)))
        .child(dir ? svg("mods/files-code/chevron-" + (open ? "down" : "right") + ".svg").size(12).flex_none()
          .text_color(t.dim) : div().w(12).flex_none())
        .child(image(projectIcon(path, dark, dir, open)).size(16).flex_none());
      return treeStatus(line, item, mark, t, dark).when(count > 0, el => el.child(reviewCount(count, t)));
    };
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().h(28).px(12).gap(7).items_center().text_size(12).text_color(t.accent)
        .tooltip(session.repo + " · " + revision)
        .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(revision))
        .when(!!session.comparison || !session.branch, el => el.child(div().flex_none().text_color(t.muted).child("Read only"))))
      .when(!!env, el => el.child(reviewEnvRow(session, t, dark, () => this.current())))
      .when(!!this.failed, el => el.child(v_flex().flex_none().px(12).py(5).gap(4).text_size(12)
        .child(div().text_color(t.ansi3).child(this.failed))
        .child(div().id("review-retry").cursor_pointer().text_color(t.accent).child("Retry")
          .on_click((_e, cx) => { this.failed = null; this.rebuild(cx, true); cx.notify(); }))))
      .child(div().id("review-tree").relative().flex_1().min_h(0)
        .on_mouse_down("left", e => { this.clicks = e.click_count; })
        .child(v_virtual_list("review-tree-rows", rows.length, height, i => String(i),
          range => rows.slice(range.start, range.end).map(row)).size_full().track_scroll(this.scroll)
          .on_item_click((key, cx) => {
            const item = rows[Number(key)];
            if (!this.current() || rows !== this.rows || !item) return;
            if (item.dir) {
              item.open = !item.open;
              this.rebuild(cx, false);
              cx.notify();
            } else if (item.file) openFile(item.file, cx, this.clicks >= 2);
          }))
        .child(Scrollbar.vertical("review-tree-rows").viewport_from_layout().absolute().inset_0()));
  }
}
