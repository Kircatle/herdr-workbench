import { div } from "gpui-kit";
import { Editor, EditorState, h_flex, v_flex } from "gpui-base";
import { closeOverlay, focused, settings, theme } from "herdr";
import { diskText, editorText } from "./edit.js";
import { readReviewEnv, writeReviewEnv } from "./review-env-io.js";

const active = () => globalThis[Symbol.for("herdr.git-reviews")]?.mode?.(focused()?.space);

// Deliberately separate from file tabs. A secret buffer must never enter the
// document index, persistent drafts, code analysis or a review comment.
export class ReviewEnv {
  constructor(options, cx) {
    this.overlay = options.overlay;
    const session = active();
    if (!session?.worktree || session.id !== options.reviewEnv) return;
    this.session = session;
    this.open = session.openEnv;
    this.root = session.worktree;
    this.load(cx);
  }

  current() {
    const s = this.session;
    return !this.closed && !!s && active() === s && this.open === s.openEnv && this.root === s.worktree;
  }

  load(cx) {
    if (!this.current() || this.session.advancing || this.session.env !== "ready" || this.loading || this.state || this.error) return;
    const version = this.session.version;
    const current = () => this.current() && !this.session.advancing && this.session.version === version;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        await cx.sleep(0);
        if (!current()) return;
        const raw = await readReviewEnv(this.session);
        if (!current() || this.session.env !== "ready") return;
        const font = settings();
        this.raw = raw;
        this.base = editorText(raw);
        this.state = EditorState.new({ value: this.base, language: "txt", readonly: false,
          font_family: font.font_family, font_size: font.font_size });
        this.state.on("change", (_event, cx) => {
          if (this.closed) return;
          this.dirty = this.state.value() !== this.base;
          this.saved = false;
          cx.notify();
        });
        this.state.focus();
      } catch {
        if (current()) this.error = "Could not open the worktree copy. Check its permissions and reopen .env.";
      } finally {
        this.loading = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  save(cx) {
    if (!this.current() || this.session.advancing || this.session.env !== "ready" || !this.dirty || this.saving) return;
    const value = this.state.value(), raw = diskText(this.raw, value);
    this.saving = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (!this.current() || this.session.advancing) return;
        await writeReviewEnv(this.session, raw, this.raw);
        if (!this.current()) return;
        this.raw = raw;
        this.base = value;
        this.dirty = this.state.value() !== value;
        this.saved = !this.dirty;
      } catch (error) {
        this.error = error?.code === "changed" ? "File changed on disk. Reopen .env to load it." :
          "Save failed. Check file permissions and the worktree revision.";
      } finally {
        this.saving = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  close() {
    this.closed = true;
    this.state?.release();
    this.state = this.raw = this.base = null;
  }

  render(cx) {
    const t = theme(), font = settings(), s = this.session;
    const current = this.current(), ready = current && s.env === "ready";
    const button = (id, text, action, primary = false, disabled = false) => h_flex().id("env-" + id)
      .h(30).flex_none().px(11).rounded(6).items_center().text_size(13).font_medium()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .when(disabled, el => el.opacity(0.5))
      .when(!disabled, el => el.cursor_pointer().hover(style => style.opacity(0.8)).on_click((_e, cx) => action(cx)))
      .child(text);
    const bar = () => h_flex().flex_none().gap(8).items_center();
    const close = button("close", this.dirty ? "Discard and close" : "Close", () => closeOverlay(this.overlay), false, this.saving);
    const body = v_flex().id("review-env").size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .text_size(13).rounded(10).border_1().border_color(t.border).overflow_hidden()
      .child(bar().bg(t.chrome).px(16).py(12).border_b_1().border_color(t.border)
        .child(div().text_size(16).font_semibold().child(ready ? "Edit .env" : "Worktree .env"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.accent)
          .child(current ? s.prefix + " #" + s.number + " · " + s.repo : ""))
        .child(close));
    if (!current) return body.child(div().p(18).child("This review ended. Reopen .env in the active review."));
    const change = action => () => { if (this.current() && !s.advancing) s.configureEnv(action); };
    const preference = button("settings", "Worktree settings…", change("settings"), false, s.preparing || s.advancing || this.saving)
      .tooltip("Configure automatic setup for new worktrees across projects");
    if (ready) {
      this.load(cx);
      const label = this.error || (s.advancing ? "Updating worktree…" : this.saving ? "Saving…" : this.saved ? "Saved to worktree" :
        this.dirty ? "Unsaved changes" : "Worktree copy only. Keep .env out of Git.");
      return body.child(div().px(16).py(10).flex_none().truncate().text_color(t.muted)
          .tooltip(this.root + "/.env").child(this.root + "/.env"))
        .child(v_flex().flex_1().min_h(0).px(14).py(6)
          .when(!!this.state, el => el.child(Editor.new(this.state).font_family(font.font_family)
            .text_size(font.font_size).flex_1().min_h(0)))
          .when(!!this.loading, el => el.child("Opening .env…")))
        .child(bar().px(16).py(12).border_t_1().border_color(t.border)
          .child(div().flex_1().min_w(0).text_color(this.error ? t.ansi1 : t.muted).child(label))
          .child(preference)
          .child(button("save", this.saving ? "Saving…" : "Save", cx => this.save(cx), true, !this.dirty || this.saving || s.advancing)));
    }
    if (s.advancing) return body.child(div().p(18).child("Updating worktree…"));
    const available = s.env === "available";
    const message = available ? "Only the root .env is copied. Editing the copy leaves the original unchanged." :
      s.env === "missing" ? "No .env found at the project root. Add one there and retry." :
      s.env === "blocked" ? "Cannot use this .env. Check for a tracked file, a link or unsafe permissions." :
      "Could not prepare .env. Check the file permissions and retry.";
    return body.child(v_flex().flex_1().min_h(0).justify_center().px(36).gap(14)
      .child(div().text_size(18).font_semibold().child(available ? "Copy .env into this worktree?" : "Worktree configuration"))
      .child(div().text_color(t.muted).child(message))
      .when(available, el => el.child(div().text_color(t.ansi3)
        .child("Code you run from this PR can read these values. Use only with trusted code.")))
      .child(bar()
        .when(available, el => el.child(button("once", "Copy once", change("once"), true, s.preparing)))
        .when(!available, el => el.child(button("retry", "Retry", change("retry"), true, s.preparing)))
        .child(preference)
        .when(!!s.preparing, el => el.child("Preparing…"))));
  }
}
