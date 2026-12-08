import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Popup } from "gpui-base";
import { appHome, exec, readTextFile, theme } from "herdr";
import { absolute } from "./navigation.js";

const labels = { file: "New file", folder: "New folder", rename: "Rename", delete: "Delete", copy: "Copy path", move: "Move" };
const icons = { file: "file-text", folder: "folder-plus", rename: "square-pen", delete: "x", copy: "files" };
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const leaf = path => path.slice(path.lastIndexOf("/") + 1);
const join = (parent, name) => parent ? parent + "/" + name : name;
const icon = action => svg("mods/workspace-chrome/" + icons[action] + ".svg").size(15).flex_none();

async function changeEntry(form, name) {
  const { context, parent, path, action } = form;
  const script = appHome() + "/mods/files-code/tree_files.py";
  const args = context.on ? ["-IBc", await readTextFile(script)] : ["-IB", script];
  // A move names both paths from the root folder; the others work inside `parent`.
  const moving = action === "move";
  args.push(action, moving ? path : action === "rename" || action === "delete" ? leaf(path) : name);
  if (action === "rename") args.push(name);
  if (moving) args.push(parent || ".");
  const cwd = parent && !moving ? absolute(context.cwd, parent) : context.cwd;
  const result = await exec("python3", args, { cwd, on: context.on, timeout: 600000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "File operation failed.");
}

export class TreeActions {
  constructor(owner) { this.owner = owner; }

  reset() {
    this.form?.input?.release();
    this.form = this.menu = null;
  }

  openMenu(path, dir, cx) {
    cx.stop_propagation();
    if (this.form?.busy || !this.owner.root) return;
    this.reset();
    this.menu = { path, dir, index: 0, actions: path ? ["file", "folder", "rename", "copy", "delete"] : ["file", "folder", "copy"] };
    this.owner.handle.focus();
    cx.notify();
  }

  choose(action, path, dir, cx) {
    if (this.form?.busy) return;
    this.reset();
    const context = this.owner.context;
    if (!context?.cwd || !this.owner.current(context)) return;
    if (action === "copy") {
      cx.write_to_clipboard(path ? absolute(context.cwd, path) : context.cwd);
      cx.notify(); return;
    }
    const creating = action === "file" || action === "folder";
    const parent = creating && dir ? path : parentOf(path);
    const form = this.form = { action, path, dir, parent, context };
    if (action !== "delete") {
      const name = action === "rename" ? leaf(path) : "";
      const input = form.input = InputState.new({ value: name, placeholder: action === "rename" ? "New name" : action === "folder" ? "Folder name" : "File name" });
      if (name) input.set_selected_range({ start: 0, end: name.length });
      input.on("change", (_e, cx) => { if (form.error) { form.error = ""; cx.notify(); } });
      input.on("submit", (_e, cx) => this.submit(form, cx));
      cx.timer.after(30, () => { if (this.form === form) input.focus(); });
    } else this.owner.handle.focus();
    cx.notify();
  }

  // A tree drop: asks before moving `path` into `folder` ("" is the root).
  move(path, dir, folder, cx) {
    if (this.form?.busy) return;
    this.reset();
    const context = this.owner.context;
    if (!context?.cwd || !this.owner.current(context)) return;
    this.form = { action: "move", path, dir, parent: folder, context };
    this.owner.handle.focus();
    cx.notify();
  }

  submit(form, cx) {
    if (this.form !== form || form.busy || !this.owner.current(form.context)) return;
    const name = form.action === "move" ? leaf(form.path) : form.input?.value() ?? "";
    if (form.input && (!name.trim() || name.includes("/") || name === "." || name === "..")) {
      form.error = "Enter a single file or folder name."; cx.notify(); return;
    }
    if (form.action === "rename" && name === leaf(form.path)) { this.reset(); cx.notify(); return; }
    form.busy = true;
    form.error = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        this.owner.checkTreeChange(form);
        await changeEntry(form, name);
      } catch (error) {
        if (this.form === form) {
          form.error = error.message || String(error); form.busy = false;
          form.input?.focus();
        }
        cx.notify(); return;
      }
      if (this.form === form) this.reset();
      this.owner.treeChanged(form, join(form.parent, name), cx);
      cx.notify();
    });
  }

  key(e, cx) {
    if (e.key === "escape" && (this.menu || this.form)) {
      cx.stop_propagation();
      if (!this.form?.busy) { this.reset(); this.owner.handle.focus(); cx.notify(); }
      return true;
    }
    if (e.key === "enter" && this.form?.action === "move") {
      cx.stop_propagation(); this.submit(this.form, cx); return true;
    }
    const menu = this.menu;
    if (!menu) return false;
    if (e.key === "enter") this.choose(menu.actions[menu.index], menu.path, menu.dir, cx);
    else if (e.key === "up" || e.key === "down")
      menu.index = (menu.index + (e.key === "up" ? -1 : 1) + menu.actions.length) % menu.actions.length;
    else return false;
    cx.stop_propagation(); cx.notify(); return true;
  }

  anchor(element, path) {
    const menu = this.menu;
    if (menu?.path !== path) return element;
    const t = theme();
    const items = v_flex().id("file-actions-menu").w(164).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover)
      .on_mouse_down_out((_e, cx) => { if (this.menu === menu) { this.menu = null; cx.notify(); } })
      .children(menu.actions.map((action, i) => h_flex().id("file-action-" + action).h(28).gap(8).px(8).items_center()
        .rounded(4).cursor_pointer().when(i === menu.index, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .text_color(action === "delete" ? t.ansi1 : t.foreground).child(icon(action)).child(labels[action])
        .on_click((_e, cx) => { cx.stop_propagation(); this.choose(action, path, menu.dir, cx); })));
    return Popup.new("file-actions-anchor", element).w_full().flex_none().anchor("top_left").content(items);
  }

  toolbar(action, t) {
    const label = labels[action] + " in root folder";
    return h_flex().id("files-new-" + action).size(23).flex_none().items_center().justify_center().rounded(4)
      .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_click((_e, cx) => this.choose(action, "", true, cx)).child(icon(action));
  }

  controls(t) {
    const form = this.form;
    const { action, path, parent, dir, busy, input } = form;
    const deleting = action === "delete", moving = action === "move";
    const destination = parent ? absolute(form.context.cwd, parent) : form.context.cwd;
    const button = (id, label, color, fn) => div().id("files-form-" + id).rounded(4).px(6).py(3).text_size(12)
      .cursor_pointer().text_color(color).hover(s => s.bg(t.hover)).on_click((_e, cx) => { if (!busy) fn(cx); }).child(label);
    return v_flex().flex_none().gap(4).px(8).py(6).border_b(1).border_color(t.border).bg(t.raised)
      .child(div().font_semibold().truncate().child(deleting ? "Permanently delete?" : moving ? `Move ${leaf(path)}?` : labels[action]))
      .child(div().text_size(11).text_color(t.muted).tooltip(deleting ? absolute(form.context.cwd, path) : destination)
        .child(deleting ? path : (moving ? "To " : "In ") + (parent || destination)))
      .when(deleting && dir, el => el.child(div().text_size(11).text_color(t.muted).child("Includes the folder’s contents.")))
      .when(Boolean(input), el => el.child(Input.new(input).h(28).px(6).rounded(4).border_1().border_color(t.accent).bg(t.background)))
      .when(Boolean(form.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(form.error)))
      .child(h_flex().justify_end().gap(4)
        .child(button("cancel", "Cancel", t.muted, cx => { this.reset(); this.owner.handle.focus(); cx.notify(); }))
        .child(button("submit", busy ? "Working…" : deleting ? "Delete" : action === "rename" || moving ? labels[action] : "Create",
          deleting ? t.ansi1 : t.accent, cx => this.submit(form, cx))));
  }
}
