import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, exec, notify, pickFiles, readTextFile, run, window } from "herdr";
import { absolute } from "./navigation.js";
import { TreeMenu, icon } from "./tree-menu.js";
import * as desktop from "./tree-desktop.js";

const labels = { file: "New file", folder: "New folder", rename: "Rename", move: "Move" };
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const leaf = path => path.slice(path.lastIndexOf("/") + 1);
const join = (parent, name) => parent ? parent + "/" + name : name;

// Text copies include every selected path. A folder on the file clipboard
// or in the Trash already includes its selected descendants.
function outermost(paths) {
  const selected = new Set(paths);
  return paths.filter(path => {
    for (let p = parentOf(path); p; p = parentOf(p)) if (selected.has(p)) return false;
    return true;
  });
}

async function changeEntry(form, name) {
  const { context, parent, path, action } = form;
  if (action === "delete" && form.trash) return desktop.trash(absolute(context.cwd, path), context.on);
  if (action === "add" && context.on) throw new Error("Files can only be added to a local folder.");
  const script = appHome() + "/mods/files-code/tree_files.py";
  const args = context.on ? ["-IBc", await readTextFile(script)] : ["-IB", script];
  // A move names both paths from the root folder; the others work inside `parent`.
  const moving = action === "move";
  args.push(action, moving ? path : ["rename", "delete", "duplicate"].includes(action) ? leaf(path) : name);
  if (action === "rename") args.push(name);
  if (moving) args.push(parent || ".");
  const cwd = parent && !moving ? absolute(context.cwd, parent) : context.cwd;
  const result = await exec("python3", args, { cwd, on: context.on, timeout: 600000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "File operation failed.");
  if (action === "add" || action === "duplicate") return JSON.parse(result.stdout);
}

export class TreeActions {
  constructor(owner, openDiff) {
    this.owner = owner;
    this.openDiff = openDiff;
    this.clearSelection();
  }

  clearSelection() {
    this.selection = new Set();
    this.start = null;
  }

  select(path, modifiers, cx) {
    const toggle = window()?.platform === "macos" ? modifiers?.platform : modifiers?.control;
    const paths = this.owner.visiblePaths;
    if (modifiers?.shift && this.start && paths.includes(this.start)) {
      const a = paths.indexOf(this.start), b = paths.indexOf(path);
      this.selection = new Set(paths.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else {
      if (!toggle) this.selection.clear();
      this.start = path;
      if (toggle && this.selection.has(path)) this.selection.delete(path);
      else this.selection.add(path);
    }
    if (toggle || modifiers?.shift) this.owner.handle.focus();
    cx.notify();
    return Boolean(toggle || modifiers?.shift);
  }

  reset() {
    this.form?.input?.release();
    this.form = this.menu = null;
  }

  openMenu(path, dir, cx, ghost = false) {
    cx.stop_propagation();
    if (this.form?.busy || !this.owner.root || !this.owner.current(this.owner.context)) return;
    this.reset();
    if (!this.selection.has(path) || ghost) this.clearSelection();
    const paths = this.owner.visiblePaths.filter(p => this.selection.has(p));
    this.menu = new TreeMenu(this, path, dir, ghost, paths.length > 1 ? paths : null, cx);
    this.owner.handle.focus();
    cx.notify();
  }

  choose(row, menu, cx) {
    const { path, dir, context, git, paths } = menu;
    if (this.menu !== menu || !this.owner.current(context)) return;
    const { cwd, on } = context, action = row.id;
    const full = path ? absolute(cwd, path) : cwd;
    this.reset();
    cx.notify();
    if (action === "editor") return this.owner.openFile(path, cx, true);
    if (action === "find") return this.owner.searchFolder(full);
    if (action === "settings") return run("mod.open", { name: "powertools-settings" });
    if (action === "diff" || action === "commit") {
      const kind = row.commit ? "history" : git.change.kind;
      const entry = { path: git.file, status: git.change?.status };
      return this.openDiff({ root: git.root, on, file: git.file, diff: { cwd, kind, entry, commit: row.commit ?? null } }, cx);
    }
    if (action === "copyPath" || action === "relative") {
      const text = paths ? paths.map(p => action === "relative" ? p : absolute(cwd, p)).join("\n")
        : action === "relative" ? path : full;
      cx.write_to_clipboard(text);
      notify({ title: action === "relative" ? "Relative path copied" : "Path copied", body: text });
      return;
    }
    if (["file", "folder", "rename", "delete"].includes(action)) return this.prompt(action, path, dir, cx, paths);
    cx.spawn(async cx => {
      try {
        if (action === "app") return await desktop.openApp(row.app, row.target);
        if (action === "copy") {
          const files = paths ? outermost(paths).map(p => absolute(cwd, p)) : [full];
          await desktop.copyFiles(files, on);
          notify({ title: paths ? "Copied " + files.length + " items" : "Copied “" + leaf(path) + "”" });
        } else if (action === "duplicate") {
          const form = { action, context, parent: parentOf(path), path };
          const name = await changeEntry(form);
          this.owner.treeChanged(form, join(form.parent, name), cx);
          notify({ title: "Created “" + name + "”" });
        } else if (action === "paste" || action === "add") {
          const files = action === "paste" ? await desktop.clipboardFiles(on)
            : await pickFiles({ prompt: "Add Files", multiple: true });
          if (!files?.length || !this.owner.current(context)) return;
          const form = { action: "add", context, parent: dir ? path : parentOf(path) };
          let added = 0;
          try {
            for (const source of files) {
              await changeEntry(form, source);
              added++;
            }
          } finally {
            if (added) this.owner.treeChanged(form, null, cx);
          }
          notify({ title: "Added " + added + (added === 1 ? " item" : " items") });
        }
      } catch (error) {
        notify({ title: row.label, body: error.message || String(error), level: "error" });
      }
      cx.notify();
    });
  }

  prompt(action, path, dir, cx, paths) {
    if (this.form?.busy) return;
    this.reset();
    const context = this.owner.context;
    if (!context?.cwd || !this.owner.current(context)) return;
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
    } else {
      form.trash = desktop.canTrash(context.on) ? desktop.trashName() : null;
      if (paths) form.paths = outermost(paths);
      this.owner.handle.focus();
    }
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
        if (form.paths) {
          // Check all drafts before removing anything. On a partial failure
          // leave only the remaining names in the confirmation.
          for (const path of form.paths) this.owner.checkTreeChange({ ...form, path });
          while (form.paths.length) {
            if (!this.owner.current(form.context)) return;
            const path = form.paths[0], item = { ...form, path, parent: parentOf(path) };
            this.owner.checkTreeChange(item);
            await changeEntry(item);
            form.paths.shift();
            this.owner.treeChanged(item, null, cx);
          }
        } else {
          this.owner.checkTreeChange(form);
          await changeEntry(form, name);
          this.owner.treeChanged(form, join(form.parent, name), cx);
        }
      } catch (error) {
        if (this.form === form) {
          form.error = error.message || String(error); form.busy = false;
          form.input?.focus();
        }
        cx.notify(); return;
      }
      if (this.form === form) { this.reset(); this.clearSelection(); }
      if (form.trash) notify({ title: form.paths ? "Selection moved to " + form.trash : "Moved “" + leaf(form.path) + "” to " + form.trash });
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
    if (e.key === "escape" && this.selection.size) {
      this.clearSelection(); cx.stop_propagation(); cx.notify(); return true;
    }
    return this.menu?.key(e, cx) ?? false;
  }

  anchor(element, path) {
    return this.menu?.path === path ? this.menu.anchor(element) : element;
  }

  toolbar(action, t) {
    const label = labels[action] + " in root folder";
    return h_flex().id("files-new-" + action).size(23).flex_none().items_center().justify_center().rounded(4)
      .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_click((_e, cx) => this.prompt(action, "", true, cx)).child(icon(action));
  }

  controls(t) {
    const form = this.form;
    const { action, path, parent, dir, busy, input } = form;
    const deleting = action === "delete", moving = action === "move";
    const remove = form.trash ? "Move to " + form.trash : "Permanently delete";
    const destination = parent ? absolute(form.context.cwd, parent) : form.context.cwd;
    const button = (id, label, color, fn) => div().id("files-form-" + id).rounded(4).px(6).py(3).text_size(12)
      .cursor_pointer().text_color(color).hover(s => s.bg(t.hover)).on_click((_e, cx) => { if (!busy) fn(cx); }).child(label);
    return v_flex().flex_none().gap(4).px(8).py(6).border_b(1).border_color(t.border).bg(t.raised)
      .child(div().font_semibold().truncate().child(deleting ? remove + "?" : moving ? `Move ${leaf(path)}?` : labels[action]))
      .child(div().text_size(11).text_color(t.muted).truncate()
        .tooltip(form.paths ? form.paths.join("\n") : deleting ? absolute(form.context.cwd, path) : destination)
        .child(form.paths ? form.paths.length + " selected · " + form.paths.join(", ") : deleting ? path : (moving ? "To " : "In ") + (parent || destination)))
      .when(deleting && (dir || form.paths), el => el.child(div().text_size(11).text_color(t.muted).child("Includes folder contents.")))
      .when(Boolean(input), el => el.child(Input.new(input).h(28).px(6).rounded(4).border_1().border_color(t.accent).bg(t.background)))
      .when(Boolean(form.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(form.error)))
      .child(h_flex().justify_end().gap(4)
        .child(button("cancel", "Cancel", t.muted, cx => { this.reset(); this.owner.handle.focus(); cx.notify(); }))
        .child(button("submit", busy ? "Working…" : deleting ? form.trash ? remove : "Delete" : action === "rename" || moving ? labels[action] : "Create",
          deleting ? t.ansi1 : t.accent, cx => this.submit(form, cx))));
  }
}
