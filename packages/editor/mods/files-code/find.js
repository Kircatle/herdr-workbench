import { div, svg } from "gpui-kit";
import { h_flex, Input, InputState } from "gpui-base";

// EditorState and JS strings both use UTF-16 offsets. Case folding a copy of
// the whole buffer can change offsets, so let the matcher handle case instead.
function literal(query, caseSensitive, wholeWord) {
  const text = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = "[\\p{L}\\p{M}\\p{N}_]";
  return new RegExp(wholeWord ? `(?<!${word})${text}(?!${word})` : text, caseSensitive ? "gu" : "giu");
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

export class FileFind {
  constructor(owner) {
    this.owner = owner;
    this.matches = [];
    this.visible = this.caseSensitive = this.wholeWord = false;
    this.input = InputState.new({ placeholder: "Find in file" });
    this.input.on("change", (_e, cx) => {
      if (this.visible && this.query !== this.input.value()) this.refresh(cx);
    });
    this.input.on("submit", (e, cx) => this.step(e.shift ? -1 : 1, cx));
    this.input.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
  }

  open(cx) {
    const { source, edit, rich, completion } = this.owner;
    completion?.dismiss(cx);
    rich.dismiss(cx);
    if (rich.peek) rich.closePeek(cx);
    const { start, end } = this.initial = edit.state.selected_range();
    this.origin = start;
    const selected = source.slice(start, end);
    if (!this.focused && selected && !/[\r\n]/.test(selected)) this.input.set_value(selected);
    this.visible = true;
    this.refresh(cx);
    this.input.set_selected_range({ start: 0, end: this.query.length });
    this.input.focus();
  }

  close(cx) {
    this.reset();
    this.owner.edit.state.focus();
    cx.notify();
  }

  reset() {
    this.visible = this.focused = false;
    this.pending?.cancel();
    this.pending = null;
    this.matches = [];
  }

  release() {
    this.reset();
    this.input.release();
  }

  refresh(cx, reveal = true) {
    if (!this.visible) return;
    this.pending?.cancel();
    this.pending = null;
    const { source, edit } = this.owner;
    if (!reveal) {
      this.initial = edit.state.selected_range();
      this.origin = this.initial.start;
    }
    const query = this.query = this.input.value();
    const matches = this.matches = [];
    if (!query) {
      if (reveal) edit.state.set_selected_range(this.initial);
      cx.notify();
      return;
    }
    const pattern = literal(query, this.caseSensitive, this.wholeWord);
    // Yield between batches for dense files. An edit or a new query cancels
    // the remaining work. Only navigate once, never on an editor change.
    const scan = cx => {
      if (matches !== this.matches) return;
      this.pending = null;
      for (let i = 0; i < 4096; i++) {
        const hit = pattern.exec(source);
        if (!hit) break;
        matches.push(hit.index);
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

  select(index) {
    const { rich } = this.owner;
    const start = this.matches[index], length = this.query.length;
    const line = rich.rowAt(start);
    rich.reveal({ line, character: start - rich.lineStart(line), length });
  }

  current() {
    const { start, end } = this.owner.edit.state.selected_range();
    const index = lowerBound(this.matches, start);
    return { index, exact: this.matches[index] === start && end - start === this.query.length };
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

  // Only the rendered rows need highlight spans. Combine adjacent hits so a
  // line of repeated characters doesn't turn into thousands of UI elements.
  inLine(base, length) {
    const hits = this.matches, spans = [];
    for (let i = lowerBound(hits, base); i < hits.length && hits[i] < base + length; i++) {
      const start = hits[i] - base, end = start + this.query.length;
      if (spans[spans.length - 1] === start) spans[spans.length - 1] = end;
      else spans.push(start, end);
    }
    return spans;
  }

  render(t) {
    const count = this.matches.length;
    const { index, exact } = this.current();
    const label = this.pending ? "Finding…" : !this.query ? "" : !count ? "No results"
      : exact ? `${index + 1} of ${count}` : count === 1 ? "1 match" : `${count} matches`;
    const button = (id, glyph, tip, act, active = false, disabled = false) =>
      h_flex().id("find-" + id).size(25).flex_none().rounded(5).items_center().justify_center()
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
    return h_flex().id("file-find").h(38).px(10).gap(3).items_center().justify_end().flex_none()
      .border_b(1).border_color(t.border)
      .child(Input.new(this.input).h(26).min_w(0).flex_1().max_w(340).px(8).rounded(6).border_1()
        .border_color(this.focused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(button("case", "Aa", "Match case", cx => flip("caseSensitive", cx), this.caseSensitive))
      .child(button("word", div().underline().child("ab"), "Match whole words", cx => flip("wholeWord", cx), this.wholeWord))
      .child(div().min_w(70).px(4).text_center().text_size(11.5).text_color(count || this.pending ? t.muted : t.ansi1).child(label))
      .child(button("previous", icon("chevron-left"), "Previous match (Shift+Enter)", cx => move(-1, cx), false, !count))
      .child(button("next", icon("chevron-right"), "Next match (Enter)", cx => move(1, cx), false, !count))
      .child(button("close", icon("x"), "Close find (Esc)", cx => this.close(cx)));
  }
}
