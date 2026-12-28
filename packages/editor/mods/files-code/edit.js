import { div } from "gpui-kit";
import { EditorState, h_flex } from "gpui-base";
import { focused, layoutOptions, settings, theme, window, writeTextFile } from "herdr";
import { helperCall, withInput } from "./input.js";
import { commentStyle } from "./syntax.js";
import { toggleComment } from "./comment.js";

const saveMode = () => layoutOptions().auto_save ?? "on_focus_change";

export const editorText = raw => raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

// Keep the original separators on unchanged lines, including a mixed-ending
// prefix or suffix when lines are inserted or removed in the middle.
export function diskText(raw, value) {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const original = raw.slice(bom.length);
  const endings = original.match(/\r\n|\r|\n/g) ?? [];
  const fallback = endings[0] ?? "\n";
  if (endings.every(e => e === fallback)) return bom + value.replace(/\n/g, fallback);
  const before = original.split(/\r\n|\r|\n/), after = value.split("\n");
  let oldEnd = before.length, newEnd = after.length;
  while (oldEnd && newEnd && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  return bom + after.map((line, i) => {
    if (i === after.length - 1) return line;
    const index = i >= newEnd ? oldEnd + i - newEnd : i < oldEnd ? i : -1;
    return line + (endings[index] ?? fallback);
  }).join("");
}

async function writeFile(path, on, text, expected) {
  if (!on) return writeTextFile(path, text, expected);
  // The native compare-and-write API is local. Pipe the remote payload
  // through Herdr Core so file contents never become command-line arguments.
  await withInput(JSON.stringify({ path, text, expected }), stage => helperCall(["send", on, stage]));
}

export function readDraft(key) {
  const saved = localStorage.getItem(key);
  if (!saved) return null;
  try { return JSON.parse(saved); } catch { return null; }
}

function button(id, label, action, accent = false) {
  const t = theme();
  return div().id(id).px(9).py(4).flex_none().rounded(5).cursor_pointer()
    .text_size(12).text_color(accent ? t.accent : t.muted)
    .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(label);
}

export class FileEdit {
  constructor(path, on, raw, key, draft, changed, saved) {
    this.path = path; this.on = on; this.key = key;
    this.comment = commentStyle(path);
    this.raw = draft?.raw ?? raw;
    this.base = editorText(this.raw);
    const value = draft?.value ?? this.base;
    this.dirty = value !== this.base;
    this.notice = draft ? (raw === this.raw ? "Unsaved draft restored" : "Draft restored · file changed on disk") : "";
    const font = settings();
    // Symbol view paints the visible lines itself. A native grammar would
    // synchronously parse the entire buffer underneath it, even before layout.
    // Keep one plain input state for both views so undo and selection survive.
    this.state = EditorState.new({ value, language: "txt", readonly: false,
      font_family: font.font_family, font_size: font.font_size });
    this.saved = saved;
    this.restoredDraft = draft ? localStorage.getItem(key) : null;
    this.state.on("change", (_event, cx) => {
      if (this.closed) return;
      const value = this.state.value();
      this.dirty = value !== this.base;
      changed(value, cx);
      this.confirmDiscard = false;
      if (!this.error) this.notice = "";
      this.edited = true;
      this.scheduleSave(cx);
      cx.notify();
    });
    this.state.on("blur", (_e, cx) => this.focusLost(cx));
  }

  focusLost(cx) {
    if (this.autoSave === "on_focus_change") this.tryAutoSave(cx);
  }

  // Reading the layout option during render subscribes this tab to changes.
  // A restored draft stays a draft until the user actually edits the buffer.
  configureSave(cx) {
    const mode = saveMode();
    if (mode === this.autoSave) return;
    this.autoSave = mode;
    this.scheduleSave(cx);
  }

  cancelAutoSave() {
    this.saveTimer?.cancel();
    this.saveTimer = null;
    if (this.queuedSave === "auto") this.queuedSave = null;
  }

  scheduleSave(cx) {
    this.cancelAutoSave();
    if (!this.edited || this.closed || this.error || this.confirmDiscard || (!this.dirty && !this.saving)) return;
    if (this.autoSave === "after_delay") {
      this.saveTimer = cx.timer.after(1000, cx => {
        this.saveTimer = null;
        this.tryAutoSave(cx);
      });
    } else if (this.autoSave === "on_window_change" || this.autoSave === "on_focus_change") {
      // Switching tabs or deactivating Herdr can hide the editor without
      // sending a blur event to its input.
      const pane = this.autoSave === "on_focus_change" && focused()?.pane;
      let active = window()?.active;
      this.saveTimer = cx.timer.every(200, cx => {
        const current = window()?.active;
        if ((active && current === false) || (pane && focused()?.pane !== pane)) this.tryAutoSave(cx);
        active = current;
      });
    }
  }

  tryAutoSave(cx) {
    if (this.closed || !this.edited || this.error || this.confirmDiscard || this.readOnly?.()) return;
    if (this.autoSave !== saveMode()) return this.configureSave(cx);
    if (this.autoSave !== "off") this.save(cx, "auto");
  }

  toggleComment() {
    if (!this.closed && this.comment && !this.readOnly?.()) toggleComment(this.state, this.comment);
  }

  commentKey(e, cx) {
    if (!this.comment || this.closed || e.modifiers.platform || e.modifiers.control || e.modifiers.alt) return;
    // Herdr reports the physical key and the character separately, e.g.
    // Shift+3 is "#" with key_char "№" on a Russian Mac keyboard.
    const marker = this.comment.open[0];
    if (marker === "<" || (e.key_char !== marker && e.key !== marker)) return;
    const { start, end } = this.state.selected_range();
    if (start === end) return;
    cx.stop_propagation();
    if (!e.is_held) this.toggleComment();
  }

  save(cx, reason = "manual") {
    if (this.closed || this.readOnly?.()) return;
    this.cancelAutoSave();
    if (this.saving) {
      if (this.queuedSave !== "manual") this.queuedSave = reason;
      return;
    }
    const value = this.state.value();
    if (value === this.base) return;
    const expected = this.raw, text = diskText(expected, value);
    this.saving = true; this.pendingRaw = text; this.error = false; this.notice = ""; this.confirmDiscard = false;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const verification = this.verify?.();
        if (verification) await verification;
        await writeFile(this.path, this.on, text, expected);
        this.raw = text; this.base = value;
        if (this.closed) return;
        this.dirty = this.state.value() !== value;
        this.clearDraft();
        if (!this.dirty) this.edited = false;
        this.notice = this.dirty || reason === "auto" ? "" : "Saved";
        this.saved(cx);
      } catch (error) {
        this.cancelAutoSave();
        this.error = true; this.notice = "Save failed · " + (error?.message ?? String(error));
      } finally {
        this.pendingRaw = undefined;
        this.saving = false;
        const queued = this.queuedSave;
        this.queuedSave = null;
        if (!this.closed) {
          if (!this.error && this.dirty && queued === "manual") this.save(cx);
          else if (!this.error && this.dirty && queued === "auto") this.tryAutoSave(cx);
          if (!this.dirty) this.cancelAutoSave();
          cx.notify();
        }
      }
    });
  }

  clearDraft() {
    if (this.restoredDraft !== null && localStorage.getItem(this.key) === this.restoredDraft)
      localStorage.removeItem(this.key);
    this.restoredDraft = null;
  }

  release(keepDraft) {
    this.cancelAutoSave();
    // The host can close a tab directly. Recover its unsaved buffer when
    // that file tab opens again, without writing anything to the project.
    const value = this.state.value();
    if (keepDraft && (value !== this.base || this.saving))
      localStorage.setItem(this.key, JSON.stringify({ file: this.file, raw: this.raw, value, pendingRaw: this.pendingRaw }));
    else this.clearDraft();
    this.closed = true;
    this.state.release();
  }

  controls(reload) {
    const t = theme();
    const shortcut = window()?.platform === "macos" ? "⌘S" : "Ctrl+S";
    return h_flex().flex_none().items_center().gap(5)
      .when(this.confirmDiscard, el => el
        .child(button("edit-keep", "Keep editing", cx => {
          this.confirmDiscard = false; this.scheduleSave(cx); this.state.focus(); cx.notify();
        }))
        .child(button("edit-discard", "Discard changes", reload)))
      .when(!this.confirmDiscard, el => el
        .when(this.dirty, row => row.child(div().text_size(11).text_color(t.muted).child("Unsaved")))
        .child(button("edit-save", this.saving ? "Saving…" : "Save", cx => this.save(cx), true)
          .tooltip("Save (" + shortcut + ")"))
        .when(this.dirty && !this.saving, row => row.child(button("edit-revert", "Discard…", cx => {
          this.cancelAutoSave(); this.confirmDiscard = true; cx.notify();
        }))));
  }
}
