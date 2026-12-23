import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { window } from "herdr";

// EditorState and JS strings both use UTF-16 offsets. Case folding a copy of
// the whole buffer can change offsets, so let the matcher handle case instead.
function patternFor(query, { caseSensitive, wholeWord, regex }) {
  const text = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = "[\\p{L}\\p{M}\\p{N}_]";
  return new RegExp(wholeWord ? `(?<!${word})(?:${text})(?!${word})` : text, caseSensitive ? "gmu" : "gimu");
}

function lowerBound(matches, offset) {
  let lo = 0, hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (matches[mid] < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Keep dollars literal outside regex mode. Resolve captures against the
// original buffer, including any context used by anchors or lookarounds.
function expand(text, hit) {
  return text.replace(/\$(\$|&|\d{1,2}|\{(\w+)\}|<(\w+)>)/g, (token, key, braced, named) => {
    if (key === "$") return "$";
    if (key === "&") return hit[0];
    const group = braced ?? named ?? key;
    if (/^\d+$/.test(group)) return +group < hit.length ? hit[+group] ?? "" : token;
    return Object.prototype.hasOwnProperty.call(hit.groups ?? {}, group) ? hit.groups[group] ?? "" : token;
  });
}

export class FileFind {
  static bindKeys(cx) {
    if (this.keysBound) return;
    cx.bind_keys(["tab", "shift-tab"].map(keystroke => ({
      keystroke, action: "file_find_switch", context: "FileReplace > Input",
    })));
    this.keysBound = true;
  }

  constructor(owner) {
    this.owner = owner;
    this.matches = [];
    this.visible = this.replacing = this.caseSensitive = this.wholeWord = this.regex = false;
    this.input = InputState.new({ placeholder: "Find in file" });
    this.to = InputState.new({ placeholder: "Replace" });
    this.input.on("change", (_e, cx) => {
      if (this.visible && this.query !== this.input.value()) this.refresh(cx);
    });
    this.input.on("submit", (e, cx) => this.step(e.shift ? -1 : 1, cx));
    this.to.on("submit", (e, cx) => this.replace(cx, e.secondary));
    for (const field of [this.input, this.to]) {
      field.on("focus", (_e, cx) => { this.focused = field; cx.notify(); });
      field.on("blur", (_e, cx) => { if (this.focused === field) this.focused = null; cx.notify(); });
    }
  }

  focus(field) {
    field.set_selected_range({ start: 0, end: field.value().length });
    field.focus();
  }

  open(cx, replace = false) {
    const { source, edit, rich, completion } = this.owner;
    completion?.dismiss(cx);
    rich.dismiss(cx);
    if (rich.peek) rich.closePeek(cx);
    const { start, end } = this.initial = edit.state.selected_range();
    this.origin = start;
    const selected = source.slice(start, end);
    // A match selected by a regex search is not the pattern to reuse.
    if (!this.focused && !this.regex && selected && !/[\r\n]/.test(selected))
      this.input.set_value(selected);
    this.visible = true;
    if (replace) this.replacing = true;
    this.refresh(cx);
    this.focus(replace && this.query ? this.to : this.input);
  }

  close(cx) {
    this.reset();
    this.owner.edit.state.focus();
    cx.notify();
  }

  reset() {
    this.visible = this.replacing = false;
    this.focused = this.afterReplace = null;
    this.pending?.cancel();
    this.pending = null;
    this.matches = [];
    this.lengths = null;
  }

  release() {
    this.reset();
    this.input.release();
    this.to.release();
  }

  refresh(cx, reveal = true) {
    if (!this.visible) return;
    this.pending?.cancel();
    this.pending = null;
    const { source, edit } = this.owner;
    if (!reveal) {
      this.initial = edit.state.selected_range();
      // The native change event arrives after replace(). Advance only for
      // Replace, leaving ordinary edits, undo and Replace All at their caret.
      reveal = this.afterReplace?.next != null;
      this.origin = this.afterReplace?.next ?? this.initial.start;
      this.afterReplace = null;
    }
    const query = this.query = this.input.value();
    const matches = this.matches = [];
    const lengths = this.lengths = this.regex ? [] : null;
    this.error = null;
    try { this.pattern = query ? patternFor(query, this) : null; }
    catch (error) { this.error = error.message; }
    if (!query || this.error) {
      if (reveal) edit.state.set_selected_range(this.initial);
      cx.notify();
      return;
    }
    // matchAll advances by a Unicode character even for zero-width regexes.
    const hits = source.matchAll(this.pattern);
    // Yield between batches for dense files. An edit or a new query cancels
    // the remaining work. Only navigate once, never on an editor change.
    const scan = cx => {
      if (matches !== this.matches) return;
      this.pending = null;
      for (let i = 0; i < 4096; i++) {
        const hit = hits.next().value;
        if (!hit) break;
        matches.push(hit.index);
        lengths?.push(hit[0].length);
        if (i === 4095) this.pending = cx.timer.after(0, scan);
      }
      if (reveal && (!this.pending || matches[matches.length - 1] >= this.origin)) {
        if (matches.length) this.select(lowerBound(matches, this.origin) % matches.length);
        else edit.state.set_selected_range(this.initial);
        reveal = false;
      }
      cx.notify();
    };
    scan(cx);
  }

  length(index) { return this.lengths?.[index] ?? this.query.length; }

  select(index) {
    const { rich } = this.owner;
    const start = this.matches[index], length = this.length(index);
    const line = rich.rowAt(start);
    rich.reveal({ line, character: start - rich.lineStart(line), length });
  }

  current() {
    const { start, end } = this.owner.edit.state.selected_range();
    const index = lowerBound(this.matches, start);
    return { index, exact: this.matches[index] === start && end - start === this.length(index) };
  }

  step(by, cx) {
    const count = this.matches.length;
    if (!count) return;
    const { index, exact } = this.current();
    const next = (index + (by < 0 ? -1 : exact ? 1 : 0) + count) % count;
    this.origin = this.matches[next];
    this.select(next);
    cx.notify();
  }

  replace(cx, all = false) {
    const { matches, owner: { edit, source, completion } } = this;
    if (!this.visible || !this.replacing || this.pending || !matches.length || this.afterReplace ||
        this.query !== this.input.value() || edit.state.value() !== source) return;
    this.to.focus();
    const { index, exact } = this.current();
    if (!all && !exact) return this.step(1, cx);

    const first = all ? 0 : index, last = all ? matches.length - 1 : index;
    const start = matches[first], end = matches[last] + this.length(last);
    const to = this.to.value().replace(/\r\n?/g, "\n");
    const captures = this.regex && to.includes("$");
    // Build the affected range once so even Replace All is one native undo step.
    const parts = [];
    let from = start;
    for (let i = first; i <= last; i++) {
      if (from < matches[i]) parts.push(source.slice(from, matches[i]));
      if (captures) this.pattern.lastIndex = matches[i];
      parts.push(captures ? expand(to, this.pattern.exec(source)) : to);
      from = matches[i] + this.length(i);
    }
    const text = parts.join("");
    if (text === source.slice(start, end)) {
      if (!all) this.step(1, cx);
      return;
    }
    // A zero-width match can still be present just after the inserted text.
    this.afterReplace = { next: all ? null : start + text.length + (start === end ? 1 : 0) };
    if (completion) completion.applied = source.slice(0, start) + text + source.slice(end);
    edit.state.set_selected_range({ start, end });
    edit.state.replace(text);
  }

  // Only the rendered rows need highlight spans. Combine adjacent hits so a
  // line of repeated characters doesn't turn into thousands of UI elements.
  inLine(base, length) {
    const hits = this.matches, spans = [];
    // The previous match may have started on an earlier line.
    for (let i = Math.max(0, lowerBound(hits, base) - 1); i < hits.length && hits[i] < base + length; i++) {
      const start = Math.max(0, hits[i] - base), end = Math.min(length, hits[i] - base + this.length(i));
      if (end <= start) continue;
      if (spans[spans.length - 1] === start) spans[spans.length - 1] = end;
      else spans.push(start, end);
    }
    return spans;
  }

  render(t) {
    const count = this.matches.length;
    const { index, exact } = this.current();
    const label = this.error ? "Invalid regex" : this.pending ? "Finding…" : !this.query ? "" : !count ? "No results"
      : exact ? `${index + 1} of ${count}` : count === 1 ? "1 match" : `${count} matches`;
    const mac = window()?.platform === "macos";
    const button = (id, glyph, tip, act, active = false, disabled = false) =>
      h_flex().id("find-" + id).h(25).min_w(25).flex_none().rounded(5).items_center().justify_center()
        .text_size(12).text_color(active ? t.accent : t.muted).accessibility_label(tip).tooltip(tip)
        .when(active, el => el.bg(t.selected)).when(disabled, el => el.opacity(0.4))
        .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); act(cx); }))
        .child(glyph);
    const flip = (key, cx) => {
      this[key] = !this[key];
      this.refresh(cx);
      this.input.focus();
    };
    const move = (by, cx) => { this.step(by, cx); this.input.focus(); };
    const icon = name => svg("mods/workspace-chrome/" + name + ".svg").size(14).flex_none();
    const field = state => Input.new(state).h(26).min_w(0).flex_1().max_w(340).px(8).rounded(6).border_1()
      .border_color(state === this.input && this.error ? t.ansi1 : this.focused === state ? t.accent : t.input)
      .bg(t.background).text_size(12.5).text_color(t.foreground);
    const row = () => h_flex().h(26).gap(3).items_center().justify_end().flex_none();
    // Route Tab from the row that received it. Native blur/focus notifications
    // can still be in flight just after a click on a search option.
    const fieldRow = other => row().when(this.replacing, el => el.key_context("FileReplace")
      .on_action("file_find_switch", (_e, cx) => { cx.stop_propagation(); this.focus(other); }));
    const compact = this.owner.rich.viewSize?.width < 430;
    const disabled = !count || !!this.pending;
    const options = row()
      .child(button("case", "Aa", "Match case", cx => flip("caseSensitive", cx), this.caseSensitive))
      .child(button("word", div().underline().child("ab"), "Match whole words", cx => flip("wholeWord", cx), this.wholeWord))
      .child(button("regex", ".*", "Regular expression", cx => flip("regex", cx), this.regex));
    const navigation = row()
      .child(div().min_w(76).px(3).text_center().text_size(11.5).text_color(count || this.pending ? t.muted : t.ansi1)
        .when(!!this.error, el => el.tooltip(this.error)).child(label))
      .child(button("previous", icon("chevron-left"), "Previous match (Shift+Enter)", cx => move(-1, cx), false, !count))
      .child(button("next", icon("chevron-right"), "Next match (Enter)", cx => move(1, cx), false, !count))
      .child(button("close", icon("x"), "Close find (Esc)", cx => this.close(cx)));
    return v_flex().id("file-find").px(10).py(6).gap(5).flex_none().border_b(1).border_color(t.border)
      .child(fieldRow(this.to)
        .child(button("toggle", icon(this.replacing ? "chevron-down" : "chevron-right"),
          this.replacing ? "Hide replace" : mac ? "Replace (⌘⌥F)" : "Replace (Ctrl+H)", cx => {
            this.replacing = !this.replacing;
            this.focus(this.replacing ? this.to : this.input);
            cx.notify();
          }))
        .child(field(this.input))
        .child(options)
        .when(!compact, el => el.child(navigation)))
      .when(this.replacing, el => el.child(fieldRow(this.input).pl(28)
        .child(field(this.to))
        .child(row().when(!compact, el => el.w(245).justify_start())
          .child(button("replace", "Replace", "Replace and find next (Enter)", cx => this.replace(cx), false, disabled).px(8))
          .child(button("replace-all", "Replace All", mac ? "Replace all (⌘Enter)" : "Replace all (Ctrl+Enter)",
            cx => this.replace(cx, true), false, disabled).px(8)))))
      .when(compact, el => el.child(navigation));
  }
}
