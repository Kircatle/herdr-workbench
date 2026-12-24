import { div, View } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { settings, window } from "herdr";
import { ChangePeek } from "./diff-peek.js";
import { hoverBlocks, hoverPopup } from "./hover.js";
import { canResolve, definition } from "./navigation.js";
import { initialTokens, sourceColors, typeNamesIn } from "./syntax.js";

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// GPUI rounds each flex row separately, but the caret and scroll target
// use absolute offsets. Give both the same whole-pixel step after zoom.
function sourceRowHeight({ font_size, zoom = 1 }) {
  return Math.round(Math.ceil(font_size * 1.62) * zoom) / zoom;
}

// The gutter strip left of the line numbers that holds the Git change marks.
const MARK_WIDTH = 12;
// Keep the caret clear of both overlaid scrollbars.
const SCROLL_MARGIN = 12;
// Shift the painted window by whole groups so adjacent screens share text.
const ROW_GROUP = 12;
const groupStart = row => Math.floor(row / ROW_GROUP) * ROW_GROUP;
// Allow a short diagonal crossing from a symbol into its documentation.
const HOVER_CROSSING_MS = 90;
// Measure a long sample so rounding its bounds costs very little per cell.
const CELL_SAMPLE = "0".repeat(512);
// The same pane can replace its preview without resizing the scroll target.
let nextJumpId = 0;
// Fill tall windows on the first frame, before the new pane reports its size.
let lastPreviewHeight = 500;
const navigationModifier = e => window()?.platform === "macos" ? e.modifiers.platform : e.modifiers.control;
const wideLetters = /[\p{Ideographic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\uFF01-\uFF60]/gu;
const wideLetter = new RegExp(wideLetters.source, "u");
const complexGlyph = /[\p{M}\p{Cf}\u{10000}-\u{10ffff}]/u;
const nonAscii = /[^\x00-\x7f]/;
const words = /[\p{L}\p{M}\p{N}_]+|\s+|[^\s\p{L}\p{M}\p{N}_]+/gu;
const visual = (s, start) => {
  if (!s.includes("\t")) return s.includes(" ") ? s.replace(/ /g, "\u00a0") : s;
  let result = "", col = start;
  for (const c of s) {
    const width = c === "\t" ? 4 - col % 4 : 1;
    result += c === "\t" || c === " " ? "\u00a0".repeat(width) : c;
    col += width;
  }
  return result;
};
export const widthOf = line => {
  const expanded = line.includes("\t") ? visual(line, 0) : line;
  return expanded.length + (nonAscii.test(expanded) ? expanded.match(wideLetters)?.length ?? 0 : 0);
};

// LSP spans override only their own intervals. TextMate and the local lexer
// still supply the colors between them, even when an LSP span cuts a run in two.
function* overlayTokens(base, semantic) {
  let i = 0, painted = 0;
  for (const span of semantic) {
    const [start, end] = span;
    while (i < base.length && base[i][0] < start) {
      const [a, b, kind] = base[i];
      if (b > painted) yield [Math.max(a, painted), Math.min(b, start), kind];
      if (b > start) break;
      i++;
    }
    yield span;
    painted = end;
    while (i < base.length && base[i][1] <= painted) i++;
  }
  for (; i < base.length; i++) {
    const [a, b, kind] = base[i];
    yield [Math.max(a, painted), b, kind];
  }
}

export class SourcePreview {
  // Bind at the editor input so the preview repaints on the press, even
  // while Command stays down. The Find field has its own native selection.
  static bindKeys(cx) {
    if (this.keysBound) return;
    cx.bind_keys([{ keystroke: window()?.platform === "macos" ? "cmd-a" : "ctrl-a",
      action: "file_select_all", context: "FileSymbols > Input" },
      ...["cmd-/", "ctrl-/"].map(keystroke => ({ keystroke, action: "file_comment", context: "FileComment > Input" }))]);
    this.keysBound = true;
  }

  constructor(owner, source, pos, cached) {
    this.owner = owner;
    owner.previewHeight ??= lastPreviewHeight;
    this.canNavigate = canResolve(owner.file);
    this.python = /\.py[wi]?$/i.test(owner.file);
    this.scroll = ScrollHandle.new();
    this.analyses = {};
    this.revealEdge = 0;
    this.first = 0;
    this.cache = new Map();
    this.anchor = this.end = 0;
    if (cached) Object.assign(this, cached);
    else this.update(source);
    if (pos) this.reveal(pos);
  }

  // Transfer just the display data. A new pane owns its input, selection,
  // scroll handle, service and pending work. Bound the cached viewport too.
  snapshot() {
    this.applyOffset();
    const { source, lines, starts, widths, widest, widthSample, tokens, semantic, completed, runColors,
      discoveryCache, configKey, selectionKey, pinned, envKey, interpreter } = this;
    return { source, lines, starts, widths, widest, widthSample, tokens, semantic, completed, runColors,
      discoveryCache: { ...discoveryCache }, configKey, selectionKey, pinned, envKey, interpreter,
      fallback: this.fallback.slice(0, 128), runCache: this.runCache.slice(0, 128) };
  }

  setTokens(layer, rows, source) {
    // A bounded analysis can stop in the middle of a line. Use the local
    // lexer there and keep the other layer, whichever one arrived first.
    // Own the row index so local edits never invalidate the provider's array.
    this[layer] = rows.slice(0, source.length === this.source.length ? rows.length : this.rowAt(source.length));
    this.runCache = [];
    this.screen = null;
  }

  update(source, cx) {
    this.dismiss(cx);
    this.cache.clear();
    this.completed = {};
    this.hot = null;
    this.lexer = null; this.nextLexRow = 0;
    if (!this.lines || !this.updateLine(source)) this.updateLines(source);
    this.source = source;
    if (cx && !this.owner.markdown) this.followSelection(true);
  }

  // The native input gives us the new buffer, not a change range. Try the
  // previous caret line, checking both sides before touching any cached data.
  // Undo, paste and edits elsewhere can always use the full comparison.
  updateLine(source) {
    const row = this.rowAt(this.end), start = this.lineStart(row);
    const end = start + this.lines[row].length, delta = source.length - this.source.length;
    if (end + delta < start || !source.startsWith(this.source.slice(0, start)) ||
        !source.endsWith(this.source.slice(end))) return false;
    const line = source.slice(start, end + delta);
    if (line.includes("\n")) return false;

    this.peek?.shift?.(row, row + 1, 0);
    // A references pane may still be showing the previous version.
    this.lines = this.lines.slice();
    this.lines[row] = line;
    // A run of keystrokes on the same line shifts every later line equally.
    // Fold the shift into the index only when the next edit moves elsewhere.
    if (delta) {
      if (this.offsetRow !== row) this.applyOffset();
      this.offsetRow = row;
      this.offsetDelta += delta;
    }
    const previousWidth = this.widths[row];
    this.widths[row] = widthOf(line);
    if (row === this.widest || this.widths[row] > this.widths[this.widest] ||
        (row < this.widest && this.widths[row] === this.widths[this.widest])) {
      let widest = row;
      if (row === this.widest && this.widths[row] < previousWidth) {
        widest = 0;
        for (let i = 1; i < this.widths.length; i++) if (this.widths[i] > this.widths[widest]) widest = i;
      }
      this.widest = widest;
      this.widthSample = visual(this.lines[widest], 0);
    }
    if (this.typeNames) typeNamesIn([line], this.typeNames);
    if (row < this.tokens.length) this.tokens[row] = undefined;
    if (row < this.semantic.length) this.semantic[row] = undefined;
    // A multiline comment or string can change the local lexer below the edit.
    if (row < this.runCache.length) this.runCache[row] = undefined;
    for (let i = row + 1; i < this.fallback.length; i++) {
      if (this.runCache[i]?.fallback) this.runCache[i] = undefined;
    }
    if (row < this.fallback.length) this.fallback.length = row;
    if (this.screen) {
      this.screen.layers = null;
      for (const [first, group] of this.screen.groups) {
        if (group.end > row && (first <= row || group.fallback)) this.screen.groups.delete(first);
      }
    }
    return true;
  }

  updateLines(source) {
    this.screen = null;
    const old = this.lines ?? [], lines = source.split("\n");
    const limit = Math.min(old.length, lines.length);
    let same = 0, tail = 0;
    while (same < limit && lines[same] === old[same]) same++;
    while (tail < limit - same && lines[lines.length - 1 - tail] === old[old.length - 1 - tail]) tail++;
    this.peek?.shift?.(same, old.length - tail, lines.length - old.length);
    // Lines below an edit keep their analysis until the next one arrives.
    const shift = (rows, keep = () => true) => {
      const next = rows?.slice(0, same) ?? [];
      for (let i = 1; i <= tail; i++) {
        const row = rows[old.length - i];
        if (row !== undefined && keep(row)) next[lines.length - i] = row;
      }
      return next;
    };
    this.tokens = shift(this.tokens);
    this.semantic = shift(this.semantic);
    // The local lexer runs top to bottom, so only rows above the edit stay valid.
    this.runCache = shift(this.runCache, runs => !runs.fallback);
    this.fallback = this.fallback?.slice(0, same) ?? [];
    const widths = shift(this.widths), starts = new Array(lines.length);
    for (let i = same; i < lines.length - tail; i++) widths[i] = widthOf(lines[i]);
    let offset = 0, widest = 0;
    for (let i = 0; i < lines.length; i++) {
      starts[i] = offset;
      offset += lines[i].length + 1;
      if (widths[i] > widths[widest]) widest = i;
    }
    if (this.typeNames) {
      if (lines.length > 5000) this.typeNames = null;
      else typeNamesIn(lines.slice(same, lines.length - tail), this.typeNames);
    }
    this.lines = lines; this.starts = starts; this.widths = widths; this.widest = widest;
    this.offsetDelta = 0;
    this.widthSample = visual(lines[widest], 0);
  }

  applyOffset() {
    if (this.offsetDelta)
      for (let i = this.offsetRow + 1; i < this.starts.length; i++) this.starts[i] += this.offsetDelta;
    this.offsetDelta = 0;
  }

  lineStart(row) {
    return this.starts[row] + (this.offsetDelta && row > this.offsetRow ? this.offsetDelta : 0);
  }

  get references() { return this.peek?.kind === "references" ? this.peek : null; }

  // Rows below an inline panel sit lower by its height.
  rowTop(row) {
    const peek = this.peek;
    return row * this.rowHeight + (peek && row >= peek.end ? peek.height : 0);
  }

  rowFromY(y, rowHeight = this.rowHeight) {
    const peek = this.peek;
    if (peek && y >= peek.end * rowHeight) y = Math.max(peek.end * rowHeight, y - peek.height);
    return Math.floor(y / rowHeight);
  }

  inPeek(y) {
    const peek = this.peek, top = peek ? peek.end * this.rowHeight : 0;
    return Boolean(peek) && y >= top && y < top + peek.height;
  }

  changeAt(row) {
    const range = this.marks?.rangeAt(row);
    return range ? range.hunk : this.marks?.deleted.get(row)?.hunk ?? -1;
  }

  openPeek(index, cx, moveCaret = false) {
    this.owner.cancelReferences();
    this.showPeek(new ChangePeek(this, index), cx);
    if (moveCaret) this.placeCaret(this.peek.first);
  }

  showPeek(peek, cx) {
    this.clearPeek();
    this.dismiss(cx);
    this.owner.completion?.dismiss(cx);
    this.peek = peek;
    this.revealPeek();
    cx.notify();
  }

  togglePeek(index, cx) {
    if (this.peek?.marks === this.marks && this.peek.index === index) this.closePeek(cx);
    else this.openPeek(index, cx);
  }

  // VS Code's Show Next Change: from the open peek, else from the caret's line.
  stepPeek(step, cx) {
    const hunks = this.marks?.hunks ?? [], total = hunks.length;
    if (!total) return;
    let index = -1;
    if (this.peek?.marks === this.marks) index = (this.peek.index + step + total) % total;
    else {
      const row = this.rowAt(this.end);
      if (step > 0) index = hunks.findIndex(h => h.first + h.count > row);
      else for (let i = 0; i < total; i++) if (hunks[i].first <= row) index = i;
      if (index < 0) index = step > 0 ? 0 : total - 1;
    }
    this.openPeek(index, cx, true);
  }

  clearPeek() {
    this.peek?.release?.();
    this.peek = null;
  }

  closePeek(cx) {
    if (!this.peek) return;
    this.clearPeek();
    this.owner.edit.state.focus();
    cx.notify();
  }

  // Show the entire panel with its source line, scrolling as little as possible.
  revealPeek() {
    this.jump = null;
    this.sync?.cancel(); this.sync = null;
    this.rowHeight ||= sourceRowHeight(settings());
    const peek = this.peek, rowHeight = this.rowHeight;
    peek.layout(rowHeight, this.viewSize?.height);
    const height = this.scroll.viewport_size().height || this.owner.previewHeight || 500;
    const top = Math.max(0, peek.first - 1), y = this.scroll.offset().y, boxTop = this.rowTop(top);
    const box = Math.min(height, peek.end * rowHeight + peek.height + rowHeight - boxTop);
    const next = boxTop < y ? boxTop : boxTop + box > y + height ? boxTop + box - height : y;
    this.first = groupStart(this.rowFromY(next));
    this.revealEdge = top;
    this.revealHeight = box;
    this.scroll.scroll_to_item(1);
  }

  placeCaret(row) {
    this.anchor = this.end = this.lineStart(clamp(row, 0, this.lines.length - 1));
    this.owner.edit.state.set_selected_range(this.range());
    this.owner.edit.state.focus();
  }

  rowAt(offset) {
    let lo = 0, hi = this.lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.lineStart(mid) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // Native movement actions swallow key-down, including repeats. Read the
  // native selection while the input has focus, backing off when it rests.
  // A key-up still synchronizes immediately, even between samples.
  watchCaret() {
    const state = this.owner.edit.state;
    state.on("focus", (_e, cx) => {
      this.stopWatching();
      const sample = cx => {
        if (this.closed) return;
        const active = (this.owner.markdown || !this.owner.plain || this.owner.find?.visible) && window()?.active && this.owner.selected();
        if (active && this.owner.markdown) this.owner.markdown.sync(cx);
        else if (active && this.followSelection(false, cx)) this.owner.completion?.observeCaret(cx);
        const delay = !active ? 300 : Date.now() < this.movingUntil ? 16 : 80;
        this.watch = cx.timer.after(delay, sample);
      };
      this.watch = cx.timer.after(80, sample);
    });
    state.on("blur", () => this.stopWatching());
  }

  stopWatching() {
    this.watch?.cancel();
    this.watch = null;
  }

  followSelection(force = false, cx) {
    const { start, end } = this.owner.edit.state.selected_range();
    const prev = this.range();
    if (!force && prev.start === start && prev.end === end) return false;
    const backwards = start !== end && (end === this.anchor || (end === prev.end && start !== prev.start));
    this.anchor = backwards ? end : start;
    this.end = backwards ? start : end;
    const row = this.rowAt(this.end);
    if (cx) this.movingUntil = Date.now() + 250;
    const visible = cx && !this.jump && this.viewSize && this.caretVisible(row);
    if (visible && start === end && prev.start === prev.end && !this.owner.completion?.request) {
      this.moveCaret(row, cx);
    } else {
      if (!visible) this.scrollRow(row);
      cx?.notify();
    }
    return true;
  }

  caretVisible(row) {
    const { x, y } = this.scroll.offset(), top = this.rowTop(row);
    // Layout rounds the scroll offset to physical pixels at fractional zoom.
    if (top < y - 1 || top + this.rowHeight + SCROLL_MARGIN > y + this.viewSize.height + 1) return false;
    const left = this.cellsBefore(row, this.end - this.lineStart(row)) * this.cell;
    return left >= x - 1 && left + this.gutter + SCROLL_MARGIN <= x + this.viewSize.width + 1;
  }

  // Move a retained overlay without rebuilding the syntax rows, gutter
  // and scroll target. Only the first movement needs to mount it.
  moveCaret(row, cx) {
    this.caretPosition = this.position(row);
    if (!this.caretView) {
      const preview = this;
      this.caretView = cx.new(class extends View {
        render() { return preview.drawCaret(preview.caretPosition); }
      });
    } else cx.notify(this.caretView);
    if (!this.caretMounted) cx.notify();
  }

  selectAll(cx) {
    // Keep the visible rows in place instead of following the caret to EOF.
    this.anchor = 0;
    this.end = this.source.length;
    this.owner.edit.state.set_selected_range(this.range());
    cx.notify();
  }

  select(cx) {
    // Let the first click activate an unfocused split. In the active pane
    // keep the host's mouse handler from taking focus back from the editor.
    if (this.owner.selected()) cx.stop_propagation();
    this.owner.edit.state.set_selected_range(this.range());
    this.owner.edit.state.focus();
    this.owner.completion?.observeCaret(cx);
  }

  focusAfterLayout(cx) {
    cx.timer.after(0, () => {
      if (!this.closed && !this.references && !this.owner.rendered && !this.owner.plain && !this.owner.editorMenu && !this.owner.find?.focused && this.owner.selected()) this.owner.edit.state.focus();
    });
  }

  visibleRows() {
    const count = Math.ceil((this.owner.previewHeight || 500) / (this.rowHeight || 20));
    return { start: Math.max(0, this.first-24), end: Math.min(this.lines.length, this.first+count+24) };
  }

  scrollRow(row, center = false) {
    const rowHeight = this.rowHeight || sourceRowHeight(settings());
    const height = this.scroll.viewport_size().height || this.owner.previewHeight || 500;
    const page = Math.max(1, Math.floor(height / rowHeight));
    const top = this.rowFromY(this.scroll.offset().y, rowHeight);
    const nextTop = center
      ? clamp(row - Math.floor(page / 2), 0, Math.max(0, this.lines.length - page))
      : clamp(top, Math.max(0, row - page + 1), row);
    // The native handle reveals a child with the smallest possible movement.
    const edge = center ? (nextTop > top ? nextTop + page - 1 : nextTop) : row;
    // A mouse-up or resize from the previous frame must not replace the
    // destination with the old scroll offset before layout consumes the jump.
    this.sync?.cancel();
    this.sync = null;
    this.jump = center ? { id: ++nextJumpId, top, row } : null;
    this.first = groupStart(nextTop);
    this.revealEdge = edge;
    this.revealHeight = 0;
    this.scroll.scroll_to_item(1);
  }

  syncScroll(cx, manual = false) {
    if (manual) this.jump = null;
    if (this.sync || this.jump || this.closed) return;
    this.sync = cx.timer.after(20, cx => {
      this.sync = null;
      const { x, y } = this.scroll.offset(), row = this.rowFromY(y);
      // A small reversal across a group boundary can use the existing
      // overscan in either direction without rebuilding the screen.
      const first = Math.abs(row - this.first) < ROW_GROUP ? this.first : groupStart(row);
      if (first !== this.first || (this.references && this.references.left !== x)) {
        this.first = first; cx.notify();
      }
    });
  }

  finishJump(jump, cx, attempt = 0) {
    if (this.closed || this.jump !== jump) return;
    const y = this.scroll.offset().y, height = this.scroll.viewport_size().height;
    const target = this.rowTop(jump.row);
    // Herdr can report the new anchor's size one frame before it publishes
    // the new offset. Keep both screens until the target is in view.
    const visible = target >= y - 1 && target + this.rowHeight <= y + height + 1;
    if (!visible && attempt < 3) {
      cx.notify();
      cx.timer.after(16, cx => this.finishJump(jump, cx, attempt + 1));
      return;
    }
    this.jump = null;
    if (visible) this.first = groupStart(this.rowFromY(y));
    // The handle moves after layout. Paint that position immediately even
    // if our prediction was correct and no more input events arrive.
    cx.notify();
  }

  visibleContent(colors,gutter) {
    const target = this.visibleRows(), ranges = [target], rows = [], numbers = [], peek = this.peek;
    // Keep the current screen filled until the native scroll takes effect.
    // A long jump only costs two viewports, never the rows between them.
    if (this.jump) {
      const start = clamp(this.jump.top, 0, this.lines.length);
      const height = this.scroll.viewport_size().height || this.owner.previewHeight || 500;
      const end = Math.min(this.lines.length, start + Math.ceil(height / this.rowHeight) + 1);
      if (end < target.start) ranges.unshift({ start, end });
      else if (start > target.end) ranges.push({ start, end });
      else {
        target.start = Math.min(start, target.start);
        target.end = Math.max(end, target.end);
      }
    }
    let last = 0;
    const padTo = row => {
      const gap = this.rowTop(row) - this.rowTop(last);
      if (gap > 0) rows.push(div().h(gap).flex_none());
    };
    for (const { start, end } of ranges) {
      const batch = !peek && !this.jump && !this.owner.find?.visible;
      const layers = batch && this.colorLayers(start, end, colors);
      for (let i = start; i < end; i++) {
        const row = this.row(i, colors, batch);
        if (!row) continue;
        // Most rows are already drawn by the color layers. A single spacer
        // covers the gap between selections and individually shaped rows.
        padTo(i);
        rows.push(row);
        if (peek && i === peek.end - 1) rows.push(div().id("source-peek-space").h(peek.height).flex_none());
        last = i + 1;
      }
      if (layers) for (const [color, layer] of layers)
        rows.push(div().absolute().left(gutter).top(this.rowTop(layer.first)).line_height(this.rowHeight + "px")
          .text_color(color).child(layer.text));
      numbers.push(...this.gutterColumn(start, end, colors, gutter));
    }
    padTo(this.lines.length);
    return rows.concat(numbers);
  }

  // Line numbers are one text block per color, with each line one row high.
  // An open change peek splits them into the rows above and below it.
  gutterColumn(start, end, colors, gutter) {
    const rh = this.rowHeight, below = this.peek?.end ?? -1, out = [];
    let bar = null, layers = null;
    const column = (lines, color, top) => div().absolute().top(top).left(0).w(gutter).pr(10).text_right()
      .line_height(rh + "px").text_color(color).child(lines.join("\n"));
    const numbers = () => {
      if (!layers) return;
      out.push(column(layers.plain, colors.gutter, layers.top));
      if (layers.added) out.push(column(layers.A, colors.added, layers.top));
      if (layers.modified) out.push(column(layers.M, colors.modified, layers.top));
      layers = null;
    };
    const mark = (i, range) => {
      if (bar && (bar.range !== range || bar.end !== i || i === below)) {
        const added = bar.range.kind === "A";
        out.push(div().absolute().left(0).top(this.rowTop(bar.start)).h((bar.end-bar.start)*rh).w(MARK_WIDTH).pl(1)
          .cursor_pointer().tooltip((added ? "Added line" : "Modified line") + " · Click to show the change")
          .child(div().w(4).h_full().bg(added ? colors.added : colors.modified)));
        bar = null;
      }
      if (range) { bar ??= { range, start: i, end: i }; bar.end = i + 1; }
    };
    for (let i = start; i < end; i++) {
      if (i === below) numbers();
      const range = this.marks?.rangeAt(i), kind = range?.kind, deleted = this.marks?.deleted.get(i), n = String(i+1);
      layers ??= { top: this.rowTop(i), plain: [], A: [], M: [] };
      layers.plain.push(kind ? "\u00a0" : n);
      layers.A.push(kind === "A" ? n : "\u00a0");
      layers.M.push(kind === "M" ? n : "\u00a0");
      if (kind === "A") layers.added = true;
      if (kind === "M") layers.modified = true;
      mark(i, range);
      if (deleted) out.push(div().absolute().left(0).top(this.rowTop(i)).w(MARK_WIDTH).h(rh).cursor_pointer()
        .tooltip("Deleted lines: " + deleted.count + " · Click to show the change")
        .child(div().absolute().left(0).top(deleted.bottom ? rh-3 : 0).w(8).h(3).bg(colors.deleted)));
    }
    mark(end, null);
    numbers();
    return out;
  }

  reveal(pos) {
    this.navigationPress = false;
    const row = clamp(pos.line, 0, this.lines.length - 1);
    this.anchor = this.lineStart(row) + clamp(pos.character, 0, this.lines[row].length);
    this.end = Math.min(this.source.length, this.anchor + (pos.length ?? pos.name?.length ?? 0));
    this.owner.edit.state.set_selected_range(this.range());
    this.scrollRow(row, true);
  }

  range() { return { start: Math.min(this.anchor, this.end), end: Math.max(this.anchor, this.end) }; }

  dismiss(cx) {
    this.delay?.cancel(); this.delay = null;
    this.card?.exit?.cancel();
    this.active = null;
    if (this.card) { this.card = null; cx?.notify(); }
  }

  release() {
    this.closed = true;
    this.stopWatching();
    this.caretView?.release();
    this.clearPeek();
    this.service?.close();
    this.git?.delay?.cancel();
    this.analysisDelay?.cancel();
    this.sync?.cancel();
    this.dismiss();
    this.scroll.release();
  }

  hover(hit, cx) {
    const row = hit?.row, token = hit && this.symbolAt(row, hit.offset);
    const key = token ? row + "/" + token[0] : null;
    if (this.closed || key === (this.hot?.key ?? null)) return;
    this.dismiss();
    this.hot = token ? { key, row, start: token[0], end: token[1] } : null;
    cx.notify();
    if (!token || this.references || !this.owner.languageReady || this.owner.languageError || this.owner.completion?.items) return;
    const active = this.active = this.hot;
    this.delay = cx.timer.after(280, cx => {
      this.delay = null;
      cx.spawn(async cx => {
        const source = this.source, configKey = this.configKey;
        let blocks = this.cache.get(key);
        if (blocks === undefined) {
          try {
            const info = await definition(this.service,
              { line: row, character: active.start }, this.lines[row], true, this.owner.edit.dirty ? source : null);
            blocks = hoverBlocks(info, this.owner.file);
          } catch { blocks = []; }
          if (this.closed || source !== this.source || this.configKey !== configKey) return;
          if (this.cache.size >= 150) this.cache.delete(this.cache.keys().next().value);
          this.cache.set(key, blocks);
        }
        if (this.active === active && blocks.length && !this.owner.plain) {
          this.card = { ...active, blocks };
          cx.notify();
        }
      });
    });
  }

  cardContains(x, y) {
    const card = this.card, box = card?.box;
    if (!box) return false;
    const height = Math.min(card.measuredHeight ?? box.height, box.height);
    // Include the rounding seam between the source row and the popup.
    return x >= box.x && x <= box.x + box.width && (box.above
      ? y >= box.edge - height && y <= box.edge + 2
      : y >= box.edge - 2 && y <= box.edge + height);
  }

  hoverHit(left, top) {
    // Unlike caret placement, hovering below the file must not snap to its last line.
    if (top >= this.rowTop(this.lines.length) || this.inPeek(top)) return null;
    return this.pointAt(left, top, false);
  }

  // Window moves also reach us over native Markdown, scrollbars and other panes.
  trackCard(e, cx) {
    const { card, zoom, viewSize: view } = this;
    const x = e.local_position.x / zoom, y = e.local_position.y / zoom;
    const inside = this.cardContains(x, y);
    let hit = null;
    if (!inside && !e.pressed_button && view && x >= 0 && x < view.width && y >= 0 && y < view.height) {
      const scroll = this.scroll.offset();
      hit = this.hoverHit(x + scroll.x, y + scroll.y);
    }
    if (inside || (hit?.row === card.row && hit.offset >= card.start && hit.offset < card.end)) {
      card.exit?.cancel(); card.exit = null;
      return;
    }
    // Only the strip between the name and the popup needs grace. Crossing
    // more names changes the next target without extending the deadline.
    if (hit?.row === card.row && card.box && x >= card.box.x && x <= card.box.x + card.box.width) {
      card.next = hit;
      card.exit ??= cx.timer.after(HOVER_CROSSING_MS, cx => {
        if (this.card === card) this.hover(card.next, cx);
      });
      return;
    }
    this.hover(hit, cx);
  }

  // Rows have no hit boxes of their own. The content maps the pointer onto
  // the monospace grid: tabs stop where visual() puts them, wide letters take two cells.
  point(e, nearest = true) {
    const z = settings().zoom || 1, p = e.local_position;
    return this.pointAt(p.x / z, p.y / z, nearest);
  }

  pointAt(left, top, nearest) {
    const row = clamp(this.rowFromY(top), 0, this.lines.length - 1);
    const cell = (left - this.gutter) / this.cell, line = this.lines[row];
    if (cell < 0) return { row, offset: nearest ? 0 : -1 };
    let column = 0, x = 0;
    for (let i = 0; i < line.length;) {
      const code = line.codePointAt(i), step = code === 9 ? 4 - column % 4 : 1;
      const width = code > 0x7f && wideLetter.test(String.fromCodePoint(code)) ? 2 : step;
      if (cell < x + (nearest ? width / 2 : width)) return { row, offset: i };
      column += step; x += width; i += code > 0xffff ? 2 : 1;
    }
    return { row, offset: line.length };
  }

  cellsBefore(row, offset) {
    const line = this.lines[row];
    let column = 0, x = 0;
    for (let i = 0; i < offset && i < line.length;) {
      const code = line.codePointAt(i), step = code === 9 ? 4 - column % 4 : 1;
      x += code > 0x7f && wideLetter.test(String.fromCodePoint(code)) ? 2 : step;
      column += step; i += code > 0xffff ? 2 : 1;
    }
    return x;
  }

  symbolAt(row, offset) {
    if (!this.canNavigate || offset < 0) return null;
    for (const token of this.semantic[row] ?? [])
      if (token[0] <= offset && offset < token[1]) return token[3] ? token : null;
    for (const token of this.tokens[row] ?? this.fallback[row] ?? [])
      if (token[3] && token[0] <= offset && offset < token[1]) return token;
    return null;
  }

  pointerDown(e, cx) {
    this.navigationPress = false;
    this.owner.completion?.dismiss(cx);
    const zoom = settings().zoom || 1, x = e.local_position.x / zoom, y = e.local_position.y / zoom;
    if (this.inPeek(y)) return;
    const change = x < MARK_WIDTH ? this.changeAt(this.rowFromY(y)) : -1;
    if (change >= 0) {
      if (this.owner.selected()) cx.stop_propagation();
      this.togglePeek(change, cx);
      return;
    }
    const { row, offset } = this.point(e), line = this.lines[row], base = this.lineStart(row);
    if (e.click_count >= 3) { this.anchor = base; this.end = base + line.length; }
    else if (e.click_count === 2) {
      const under = Math.max(0, this.point(e, false).offset), symbol = this.symbolAt(row, under);
      let from = offset, to = offset;
      if (symbol) [from, to] = symbol;
      else {
        const target = Math.min(under, line.length - 1);
        for (const match of line.matchAll(words)) {
          if (match.index + match[0].length > target) { from = match.index; to = from + match[0].length; break; }
        }
      }
      this.anchor = base + from; this.end = base + to;
    }
    else { if (!e.modifiers.shift) this.anchor = base + offset; this.end = base + offset; }
    this.owner.cancelReferences();
    this.navigationPress = navigationModifier(e);
    this.drag = true; this.select(cx); cx.notify();
  }

  pointerMove(e, cx) {
    if (this.drag && e.pressed_button === "left") {
      const { row, offset } = this.point(e), next = this.lineStart(row) + offset;
      if (next !== this.end) { this.end = next; this.select(cx); this.dismiss(cx); cx.notify(); }
      return;
    }
    if (this.card || this.owner.editorMenu || e.pressed_button) return;
    this.hover(this.hoverHit(e.local_position.x / this.zoom, e.local_position.y / this.zoom), cx);
  }

  pointerUp(e, cx) {
    // A terminal link can switch tabs before release. Require a press in
    // this editor, independent of drag (cleared by the window listener).
    const pressed = this.navigationPress;
    this.navigationPress = false;
    if (!pressed || !navigationModifier(e)) return;
    if (this.inPeek(e.local_position.y / (settings().zoom || 1))) return;
    const { row, offset } = this.point(e, false), symbol = this.symbolAt(row, offset);
    if (!symbol) return;
    this.anchor = this.end = this.lineStart(row) + symbol[0];
    this.select(cx); this.owner.jump(cx, "navigate");
  }

  position(row) {
    const prefix = this.lines[row].slice(0, this.end - this.lineStart(row));
    return { top: this.rowTop(row), prefix: visual(prefix, 0),
      gutter: this.gutter, height: this.rowHeight, color: this.foreground };
  }

  drawCaret({ top, prefix, gutter, height, color }) {
    return h_flex().absolute().top(top + 2).left(gutter).h(height - 4)
      .child(div().flex_none().invisible().child(prefix))
      .child(div().flex_none().w(1.5).h_full().bg(color));
  }

  lex(i) {
    if (this.tokens[i] || this.fallback[i]) return;
    // A jump can land thousands of lines beyond the last painted row.
    if (!this.lexer || i < this.nextLexRow || i - this.nextLexRow > 500) {
      this.nextLexRow = Math.max(0, i - 80);
      if (this.python && this.lines.length <= 5000) this.typeNames ??= typeNamesIn(this.lines);
      this.lexer = initialTokens(this.owner.file, this.lines, this.nextLexRow, this.typeNames);
    }
    while (this.nextLexRow <= i) this.fallback[this.nextLexRow++] = this.lexer.next().value;
  }

  // Colored runs of a row. They depend only on the line and its tokens.
  runs(i, colors) {
    const cached = this.runCache[i];
    if (cached) return cached;
    this.lex(i);
    const analyzed = this.tokens[i], base = analyzed ?? this.fallback[i] ?? [], layer = this.semantic[i];
    const runs = this.lineRuns(this.lines[i], layer?.length ? overlayTokens(base, layer) : base, colors);
    runs.fallback = !analyzed;
    return this.runCache[i] = runs;
  }

  // Runs merged by color, with tabs and spaces as drawn.
  lineRuns(line, tokens, colors) {
    const runs = [];
    let start = 0, column = 0;
    const add = (end, color) => {
      if (end <= start) return;
      const text = visual(line.slice(start, end), column), last = runs[runs.length - 1];
      if (last?.color === color) { last.end = end; last.text += text; }
      else runs.push({ start, end, column, color, text });
      column += text.length; start = end;
    };
    for (const [a, b, kind] of tokens) {
      add(a, colors.foreground);
      add(b, (kind && kind[0] === "#" ? kind : colors[kind]) || colors.foreground);
    }
    add(line.length, colors.foreground);
    return runs;
  }

  parts(i, colors) {
    const runs = this.runs(i, colors), line = this.lines[i], base = this.lineStart(i);
    const selection = this.range();
    const a = clamp(selection.start - base, 0, line.length), b = clamp(selection.end - base, 0, line.length);
    // A fully selected line needs no new text splits or match highlighting.
    if (a === 0 && b > 0 && b === line.length)
      return runs.map(run => this.part(run.text, run.column, run.color, colors.foreground, colors.selection));
    const lit = this.card?.row === i ? this.card : this.hot?.row === i ? this.hot : null;
    const find = this.owner.find;
    const hits = find?.visible && find.matches.length ? find.inLine(base, line.length)
      : this.peek?.first === i ? this.peek.highlight ?? [] : [];
    return this.paintRuns(line, runs, colors, hits, a, b, lit);
  }

  part(text, column, color, fg, bg) {
    let el = div();
    // Shaping each syntax or selection fragment rounds its width up. Round
    // the column boundaries instead, so splitting a run cannot shift the rest.
    // Leave wide glyphs and combining sequences to the native text shaper.
    if (this.cell && !wideLetter.test(text) && !complexGlyph.test(text)) {
      const step = this.cell * this.zoom;
      const width = Math.round((column + text.length) * step) - Math.round(column * step);
      el = el.w(width / this.zoom).flex_none();
    }
    if (color !== fg) el = el.text_color(color);
    if (bg) el = el.bg(bg);
    return el.child(text);
  }

  paintRuns(line, runs, colors, hits, a = 0, b = 0, lit = null) {
    const fg = colors.foreground;
    if (a >= b && !lit && !hits.length) {
      if (runs.length === 1 && runs[0].color === fg) return [runs[0].text];
      return runs.map(run => this.part(run.text, run.column, run.color, fg));
    }
    const cuts = [a, b, lit?.start ?? -1, lit?.end ?? -1, ...hits].filter(n => n > 0 && n < line.length).sort((x, y) => x - y);
    const out = [];
    let cut = 0, boundary = 0;
    for (const run of runs) {
      let from = run.start, column = run.column;
      const piece = to => {
        if (to <= from) return;
        const text = visual(line.slice(from, to), column);
        while (boundary < hits.length && hits[boundary] <= from) boundary++;
        const bg = a < b && from >= a && to <= b ? colors.selection
          : boundary % 2 ? colors.match
          : lit && from >= lit.start && to <= lit.end ? colors.hover : null;
        out.push(this.part(text, column, run.color, fg, bg));
        column += text.length; from = to;
      };
      while (cut < cuts.length && cuts[cut] < run.end) piece(cuts[cut++]);
      piece(run.end);
    }
    return out;
  }

  batchable(i) {
    return this.widths[i] <= 512 && !/[^\t -~\u0400-\u045f]/.test(this.lines[i]);
  }

  // Only format newly exposed or edited groups. Join them into one native
  // text block per color and retain only the current screen's strings.
  colorLayers(start, end, colors) {
    const previous = this.screen?.runs === this.runCache ? this.screen : null;
    if (previous?.layers && previous.start === start && previous.end === end) return previous.layers;
    const groups = new Map(), layers = new Map();
    for (let first = start; first < end; first += ROW_GROUP) {
      const to = Math.min(first + ROW_GROUP, end);
      let group = previous?.groups.get(first);
      if (group?.end !== to) {
        group = { end: to, layers: new Map(), fallback: false };
        for (let i = first; i < to; i++) {
          if (!this.batchable(i)) continue;
          this.addToLayers(i, colors, group.layers);
          if (!this.tokens[i]) group.fallback = true;
        }
      }
      groups.set(first, group);
      for (const [color, part] of group.layers) {
        const layer = layers.get(color);
        if (!layer) layers.set(color, { ...part });
        else {
          layer.text += "\n" + "\u00a0\n".repeat(part.first - layer.last - 1) + part.text;
          layer.last = part.last;
        }
      }
    }
    this.screen = { runs: this.runCache, start, end, layers, groups };
    return layers;
  }

  // Spaces in the other layers keep the glyphs on the same grid.
  addToLayers(i, colors, layers) {
    for (const { color, column, text } of this.runs(i, colors)) {
      if (!text.trim()) continue;
      let layer = layers.get(color);
      if (!layer) {
        layer = { first: i, last: i, column: 0, text: "" };
        layers.set(color, layer);
      }
      if (layer.last !== i) {
        layer.text += "\n" + "\u00a0\n".repeat(i - layer.last - 1);
        layer.last = i;
        layer.column = 0;
      }
      layer.text += "\u00a0".repeat(column - layer.column) + text;
      layer.column = column + text.length;
    }
  }

  row(i, colors, batch) {
    const line = this.lines[i];
    // Bound the padding on long lines. Other scripts, combining marks
    // and wide glyphs keep native shaping and selection within each run.
    if (!batch || !this.batchable(i))
      return h_flex().h(this.rowHeight).flex_none().children(this.parts(i, colors));
    const lit = this.card?.row === i ? this.card : this.hot?.row === i ? this.hot : null;
    if (!lit && this.anchor === this.end) return null;
    const { start, end } = this.range(), base = this.lineStart(i);
    const a = Math.max(0, start - base), b = Math.min(end - base, line.length);
    if (!lit && a >= b) return null;
    const row = div().h(this.rowHeight).flex_none().relative();
    // Selection covers the hover highlight without splitting or reshaping text.
    const highlight = (from, to, color) => {
      const x = n => Math.round((n === line.length ? this.widths[i] : this.cellsBefore(i, n)) * this.cell * this.zoom);
      const left = x(from);
      row.child(div().absolute().top(0).left(left / this.zoom).w((x(to) - left) / this.zoom).h_full().bg(color));
    };
    if (lit) highlight(lit.start, lit.end, colors.hover);
    if (a < b) highlight(a, b, colors.selection);
    return row;
  }

  render(t, editor) {
    this.followSelection();
    const font = settings(), colors = sourceColors(t.background);
    colors.added = t.ansi2; colors.modified = t.ansi4; colors.deleted = t.ansi1;
    if (this.runColors !== t.background) { this.runColors = t.background; this.runCache = []; }
    // The scroll handle keeps its pixel offset across zoom changes. Check
    // the old viewport first so manual scrolling away from the caret sticks.
    const row = this.rowAt(this.end), zoom = font.zoom || 1;
    const keepCaret = this.viewSize && !this.jump && !this.peek &&
      (this.zoom !== zoom || this.size !== font.font_size) && this.caretVisible(row);
    this.size = font.font_size;
    this.zoom = zoom;
    this.rowHeight = sourceRowHeight(font);
    this.cell ||= this.size * 0.6;
    if (keepCaret) this.scrollRow(row);
    if (this.peek?.sync?.() === false) this.clearPeek();
    if (this.references) this.references.left = this.scroll.offset().x;
    this.peek?.layout(this.rowHeight, this.viewSize?.height);
    const gutter = this.gutter = Math.ceil((String(this.lines.length).length+2)*this.size*.66)+8;
    const rows = this.visibleContent(colors, gutter), jump = this.jump;
    this.foreground = colors.foreground;
    const position = this.position(row), last = this.caretPosition;
    // A click, edit, jump or font change may have repositioned the caret
    // outside the keyboard path. Paint that position in the parent directly.
    this.caretMounted = this.anchor === this.end && last?.top === position.top &&
      last.prefix === position.prefix && last.gutter === gutter && last.height === this.rowHeight && last.color === colors.foreground;
    // Only build native elements near the viewport. Text runs carry no handlers;
    // the content element hit-tests the pointer for the whole grid.
    return div().id("semantic-preview").relative().flex_1().min_h(0).overflow_hidden().bg(colors.background)
      .on_size_change((size,cx) => {
        const z = settings().zoom || 1;
        this.viewSize = { width: size.width / z, height: size.height / z };
        if (this.references) { this.revealPeek(); cx.notify(); }
        if (!this.mounted && size.width > 0 && size.height > 0 && this.owner.selected()) {
          this.mounted = true;
          this.focusAfterLayout(cx);
        }
        const h = Math.max(1,Math.round(size.height / z));
        lastPreviewHeight = h;
        // The pane can keep the same size when navigation replaces the preview.
        if (h !== this.owner.previewHeight) { this.owner.previewHeight = h; this.syncScroll(cx); cx.notify(); }
      })
      .on_window_mouse_move((e, cx) => {
        if (this.card) this.trackCard(e, cx);
        if (e.pressed_button === "left") this.syncScroll(cx, true);
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.drag) {
          this.drag = false;
          this.focusAfterLayout(cx);
        }
        this.syncScroll(cx);
      })
      // Let the native editor handle text input, composition, shortcuts and undo.
      // macOS needs a laid-out text area to register its input handler. The
      // opaque semantic rows above it paint the buffer and handle pointer selection.
      .child(div().absolute().inset_0().overflow_hidden()
        .key_context("FileSymbols")
        .on_action("file_select_all", (_e, cx) => this.selectAll(cx))
        .child(editor.size_full()))
      .child(h_flex().id("source-lines").absolute().inset_0().items_start().overflow_scroll()
        .bg(colors.background).font_family(font.font_family).text_size(this.size).track_scroll(this.scroll)
        // Shape the prefix in the code font. The target includes the gutter
        // so returning to the start of a line brings its number back into view.
        .child(div().flex_none().h(0).whitespace_nowrap().invisible().child(position.prefix))
        .child(div().flex_none().mt(this.rowTop(this.revealEdge)).w(gutter + SCROLL_MARGIN)
          .h(this.revealHeight || this.rowHeight + SCROLL_MARGIN)
          .when(Boolean(jump), el => el.id("source-jump-" + jump.id)
            .on_size_change((_size, cx) => this.finishJump(jump, cx))))
        .child(v_flex().id("source-content").absolute().top(0).left(0).min_w_full().pl(gutter).pb(SCROLL_MARGIN)
          .whitespace_nowrap().text_color(colors.foreground).cursor_text()
          .on_hover((over, cx) => { if (!over && !this.card) this.hover(null, cx); })
          .on_mouse_down("left", (e, cx) => this.pointerDown(e, cx))
          .on_mouse_move((e, cx) => this.pointerMove(e, cx))
          .on_mouse_up("left", (e, cx) => this.pointerUp(e, cx))
          .on_scroll_wheel((e, cx) => {
            if (this.card && e.local_position) {
              const scroll = this.scroll.offset();
              if (this.cardContains(e.local_position.x / this.zoom - scroll.x, e.local_position.y / this.zoom - scroll.y)) {
                cx.stop_propagation(); return;
              }
            }
            this.owner.completion?.dismiss(cx); this.dismiss(cx); this.syncScroll(cx, true);
          })
          .child(div().id("source-cell").absolute().top(0).left(0).invisible().child(CELL_SAMPLE)
            .on_size_change((size, cx) => {
              const cell = size.width / this.zoom / CELL_SAMPLE.length;
              if (cell > 0 && cell !== this.cell) { this.cell = cell; cx.notify(); }
            }))
          .child(div().flex_none().h(0).pr(SCROLL_MARGIN).invisible().child(this.widthSample))
          .children(rows)
          .when(this.anchor === this.end, el => el.child(this.caretMounted ? this.caretView : this.drawCaret(position)))
          .when(Boolean(this.peek), el => el.child(this.peek.render(colors, t, font)))))
      .child(Scrollbar.new("source-lines").mode("always").absolute().inset_0())
      .when(Boolean(this.card && !this.owner.completion?.items),el=>el.child(hoverPopup(this, colors, t, font)))
      .when(Boolean(this.owner.completion?.items), el => el.child(this.owner.completion.popup(this)));
  }
}
