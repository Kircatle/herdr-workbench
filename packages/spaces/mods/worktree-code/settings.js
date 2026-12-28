import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { closeOverlay, run, setShared, shared, theme } from "herdr";
import { checkedRules, defaultRules, rulesKey } from "./rules.js";

const lines = input => input.value().split(/\r?\n/).filter(line => line.trim());

export class WorktreeSettings {
  constructor(options, cx) {
    this.sidebar = options.sidebar;
    this.overlay = options.overlay;
    this.copy = TextareaState.new({ rows: 3, placeholder: "No copies" });
    this.link = TextareaState.new({ rows: 3, placeholder: "No links" });
    this.load();
    for (const input of [this.copy, this.link]) {
      input.on("change", (_, cx) => {
        this.error = this.notice = null;
        cx.notify();
      });
    }
  }

  fill(value) {
    this.copy.set_value(value.copy.join("\n"));
    this.link.set_value(value.link.join("\n"));
    this.error = this.notice = null;
  }

  load() {
    const saved = shared(rulesKey);
    this.version = JSON.stringify(saved);
    try { this.fill(checkedRules(saved)); }
    catch {
      this.fill({ copy: [], link: [] });
      this.error = "Invalid saved rules. Both lists are off until you save valid paths.";
    }
  }

  stale() {
    return this.version !== JSON.stringify(shared(rulesKey));
  }

  save() {
    if (this.closed || this.stale()) return;
    let next;
    try { next = checkedRules({ copy: lines(this.copy), link: lines(this.link) }); }
    catch (error) { this.error = error.message; return; }
    try {
      setShared(rulesKey, next);
      this.version = JSON.stringify(shared(rulesKey));
    } catch {
      this.error = "Could not save worktree settings. Try again.";
      return;
    }
    this.error = null;
    this.notice = "Saved for new worktrees.";
    if (this.overlay) closeOverlay(this.overlay);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.copy.release();
    this.link.release();
  }

  render(cx) {
    const t = theme(), stale = this.stale(), pad = this.sidebar ? 14 : 20;
    const row = () => h_flex().flex_none().items_center().gap(8).px(pad).py(11);
    const button = (id, label, action, primary = false) => h_flex().id("worktree-" + id)
      .flex_none().h(29).px(10).rounded(6).items_center().cursor_pointer().text_size(12.5).font_medium()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover(s => s.opacity(0.82)).on_click((_, cx) => {
        if (!this.closed) { action(); cx.notify(); }
      }).child(label);
    const note = (text, color = t.muted) => div().flex_none().text_size(12.5).text_color(color).child(text);
    const field = (title, hint, state) => v_flex().min_w(0).flex_none().gap(5)
      .child(div().font_semibold().child(title))
      .child(note(hint))
      .child(Textarea.new(state).w_full().flex_none().px(10).py(7).rounded(6).border_1().border_color(t.input)
        .bg(t.background).text_color(t.foreground).text_size(13));
    const message = stale ? "Settings changed elsewhere. Reload to replace your edits." : this.error || this.notice;
    return v_flex().size_full().min_h(0).min_w(0).bg(t.surface).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.overlay) closeOverlay(this.overlay);
        else if (e.key === "s" && (e.modifiers.platform || e.modifiers.control) && !e.modifiers.shift) this.save();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(row().bg(t.chrome).border_b_1().border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(16).child("Worktree settings"))
        .when(!!this.sidebar, el => el.child(button("look", "Settings ↗", () => run("app.settings", { section: "look" }))))
        .when(!!this.overlay, el => el.child(button("close", "×", () => closeOverlay(this.overlay)).tooltip("Close without saving"))))
      .child(v_flex().id("worktree-paths").min_h(0).flex_1().overflow_y_scrollbar().px(pad).py(14).gap(14)
        .child(note("Applies across all projects to new worktrees, including PR and MR worktrees. Existing worktrees stay unchanged."))
        .child(note("List untracked files or folders relative to the project root, one per line. Clear a list to skip it."))
        .child(field("Copy", "Create independent copies. Use this list for .env.", this.copy))
        .child(field("Symbolic links", "Share the original files or folders through links.", this.link))
        .child(note("Use only with trusted code. It can read copied secrets and change the originals through links.", t.ansi3)))
      .when(!!message, el => el.child(div().flex_none().px(pad).py(6).bg(t.raised)
        .child(note(message, stale || this.error ? t.ansi1 : t.ansi2))))
      .child(row().border_t_1().border_color(t.border)
        .when(!stale, el => el.child(button("defaults", "Reset to defaults", () => {
          this.fill(defaultRules());
          this.notice = "Save to apply the default paths.";
        })))
        .child(div().flex_1())
        .child(stale ? button("reload", "Reload", () => this.load(), true)
          : button("save", "Save", () => this.save(), true)));
  }
}
