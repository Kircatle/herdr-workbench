import { div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { settings, theme, window } from "herdr";
import { canResolve, definition } from "./navigation.js";
import { initialTokens, sourceColors, typeNamesIn } from "./syntax.js";

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const isMac = () => window()?.platform === "macos";
const wideLetters = /[\p{Ideographic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\uFF01-\uFF60]/gu;
const wideLetter = new RegExp(wideLetters.source, "u");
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
const widthOf = line => {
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
  constructor(owner, source, pos) {
    this.owner = owner;
    this.canNavigate = canResolve(owner.file);
    this.python = /\.py[wi]?$/i.test(owner.file);
    this.scroll = ScrollHandle.new();
    this.revealEdge = 0;
    this.first = 0;
    this.cache = new Map();
    this.anchor = this.end = 0;
    this.update(source);
    if (pos) this.reveal(pos);
  }

  setTokens(rows, source, semantic) {
    // A bounded analysis can stop in the middle of a line.
    this.tokens = source.length === this.source.length ? rows : rows.slice(0, -1);
    this.semantic = source.length === this.source.length ? semantic : semantic.slice(0, source.split("\n").length - 1);
    this.runCache = [];
  }

  update(source, cx) {
    this.dismiss(cx);
    this.cache.clear();
    this.hot = null;
    const old = this.lines ?? [], lines = source.split("\n");
    const limit = Math.min(old.length, lines.length);
    let same = 0, tail = 0;
    while (same < limit && lines[same] === old[same]) same++;
    while (tail < limit - same && lines[lines.length - 1 - tail] === old[old.length - 1 - tail]) tail++;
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
    this.lexer = null; this.nextLexRow = 0;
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
    this.source = source; this.lines = lines; this.starts = starts; this.widths = widths;
    this.widthSample = visual(lines[widest], 0);
    if (cx) this.followSelection(true);
  }

  lineStart(row) { return this.starts[row]; }

  rowAt(offset) {
    const starts = this.starts;
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  followSelection(force = false) {
    const { start, end } = this.owner.edit.state.selected_range();
    const prev = this.range();
    if (!force && prev.start === start && prev.end === end) return false;
    const backwards = start !== end && (end === this.anchor || (end === prev.end && start !== prev.start));
    this.anchor = backwards ? end : start;
    this.end = backwards ? start : end;
    const row = this.rowAt(this.end);
    this.scrollRow(row);
    return true;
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
      if (!this.closed && !this.owner.plain && this.owner.selected()) this.owner.edit.state.focus();
    });
  }

  visibleRows() {
    const count = Math.ceil((this.owner.previewHeight || 500) / (this.rowHeight || 20));
    return { start: Math.max(0, this.first-24), end: Math.min(this.lines.length, this.first+count+24) };
  }

  scrollRow(row, center = false) {
    const rowHeight = this.rowHeight || Math.ceil(settings().font_size * 1.62);
    const height = this.scroll.viewport_size().height || this.owner.previewHeight || 500;
    const page = Math.max(1, Math.floor(height / rowHeight));
    const top = Math.floor(this.scroll.offset().y / rowHeight);
    const nextTop = center
      ? clamp(row - Math.floor(page / 2), 0, Math.max(0, this.lines.length - page))
      : clamp(top, Math.max(0, row - page + 1), row);
    // The native handle reveals a child with the smallest possible movement.
    const edge = center ? (nextTop > top ? nextTop + page - 1 : nextTop) : row;
    this.first = Math.floor(nextTop / 12) * 12;
    this.revealEdge = edge;
    this.scroll.scroll_to_item(1);
  }

  syncScroll(cx) {
    if (this.sync || this.closed) return;
    this.sync = cx.timer.after(20, cx => {
      this.sync = null;
      const row = Math.floor(this.scroll.offset().y / this.rowHeight);
      const first = Math.floor(row / 12) * 12;
      if (first !== this.first) { this.first = first; cx.notify(); }
    });
  }

  visibleContent(colors,gutter) {
    const {start,end} = this.visibleRows(), rows=[];
    if (start) rows.push(div().id("source-before").h(start*this.rowHeight).flex_none());
    for (let i=start;i<end;i++) rows.push(this.row(i,colors));
    if (end<this.lines.length) rows.push(div().id("source-after").h((this.lines.length-end)*this.rowHeight).flex_none());
    return rows.concat(this.gutterColumn(start, end, colors, gutter));
  }

  // Line numbers are one text block per color, with each line one row high.
  gutterColumn(start, end, colors, gutter) {
    const rh = this.rowHeight, layers = { plain: [], A: [], M: [] }, out = [];
    let bar = null;
    const mark = (i, kind) => {
      if (bar && (bar.kind !== kind || bar.end !== i)) {
        out.push(div().absolute().left(1).top(bar.start*rh).h((bar.end-bar.start)*rh).w(4)
          .bg(bar.kind === "A" ? colors.added : colors.modified).tooltip(bar.kind === "A" ? "Added line" : "Modified line"));
        bar = null;
      }
      if (kind) { bar ??= { kind, start: i, end: i }; bar.end = i + 1; }
    };
    for (let i = start; i < end; i++) {
      const kind = this.marks?.kind(i), deleted = this.marks?.deleted.get(i), n = String(i+1);
      layers.plain.push(kind ? "\u00a0" : n);
      layers.A.push(kind === "A" ? n : "\u00a0");
      layers.M.push(kind === "M" ? n : "\u00a0");
      mark(i, kind);
      if (deleted) out.push(div().absolute().left(0).top(i*rh + (deleted.bottom ? rh-3 : 0)).w(8).h(3).bg(colors.deleted)
        .tooltip("Deleted lines: " + deleted.count));
    }
    mark(end, null);
    const column = (lines, color) => div().absolute().top(start*rh).left(0).w(gutter).pr(10).text_right()
      .line_height(rh + "px").text_color(color).child(lines.join("\n"));
    out.unshift(column(layers.plain, colors.gutter));
    if (this.marks?.ranges.some(r => r.kind === "A" && r.end > start && r.first < end)) out.push(column(layers.A, colors.added));
    if (this.marks?.ranges.some(r => r.kind === "M" && r.end > start && r.first < end)) out.push(column(layers.M, colors.modified));
    return out;
  }

  reveal(pos) {
    const row = clamp(pos.line, 0, this.lines.length - 1);
    this.anchor = this.lineStart(row) + clamp(pos.character, 0, this.lines[row].length);
    this.end = Math.min(this.source.length, this.anchor + (pos.length ?? pos.name?.length ?? 0));
    this.owner.edit.state.set_selected_range(this.range());
    this.scrollRow(row, true);
  }

  range() { return { start: Math.min(this.anchor, this.end), end: Math.max(this.anchor, this.end) }; }

  dismiss(cx) {
    this.delay?.cancel(); this.delay = null;
    this.active = null; this.inCard = false;
    if (this.card) { this.card = null; cx?.notify(); }
  }

  release() { this.closed = true; this.service?.close(); this.git?.delay?.cancel(); this.analysisDelay?.cancel(); this.sync?.cancel(); this.dismiss(); this.scroll.release(); }

  hover(row, token, cx) {
    const key = row + "/" + token[0];
    if (this.closed || !this.owner.languageReady || this.owner.languageError || this.owner.completion?.items || this.active?.key === key) return;
    this.dismiss(cx);
    const active = this.active = { key, row, start: token[0], end: token[1] };
    this.delay = cx.timer.after(280, cx => {
      this.delay = null;
      cx.spawn(async cx => {
        const source = this.source, configKey = this.configKey;
        let info = this.cache.get(key);
        if (info === undefined) {
          try {
            info = await definition(this.service,
              { line: row, character: active.start }, this.lines[row], true, this.owner.edit.dirty ? source : null);
          } catch { info = null; }
          if (this.closed || source !== this.source || this.configKey !== configKey) return;
          if (this.cache.size >= 150) this.cache.delete(this.cache.keys().next().value);
          this.cache.set(key, info);
        }
        if (this.active === active && info?.signature && !this.owner.plain) {
          this.card = { ...active, info }; cx.notify();
        }
      });
    });
  }

  leave(key, cx) {
    if (this.active?.key !== key) return;
    const active = this.active;
    cx.timer.after(95, cx => {
      if (this.active === active && !this.inCard) this.dismiss(cx);
    });
  }

  unhover(cx) {
    const hot = this.hot;
    if (!hot) return;
    this.hot = null;
    this.leave(hot.key, cx);
    cx.notify();
  }

  // Rows have no hit boxes of their own. The content maps the pointer onto
  // the monospace grid: tabs stop where visual() puts them, wide letters take two cells.
  point(e, nearest = true) {
    const z = settings().zoom || 1, p = e.local_position;
    const row = clamp(Math.floor(p.y / z / this.rowHeight), 0, this.lines.length - 1);
    const cell = (p.x / z - this.gutter) / this.cell, line = this.lines[row];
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
    this.owner.completion?.dismiss(cx);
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
    this.drag = true; this.select(cx); cx.notify();
  }

  pointerMove(e, cx) {
    if (this.drag && e.pressed_button === "left") {
      const { row, offset } = this.point(e), next = this.lineStart(row) + offset;
      if (next !== this.end) { this.end = next; this.select(cx); this.dismiss(cx); cx.notify(); }
      return;
    }
    if (e.pressed_button) return;
    const { row, offset } = this.point(e, false), symbol = this.symbolAt(row, offset);
    const key = symbol ? row + "/" + symbol[0] : null;
    if (key === (this.hot?.key ?? null)) return;
    if (this.hot) this.leave(this.hot.key, cx);
    this.hot = symbol ? { key, row, start: symbol[0], end: symbol[1] } : null;
    if (symbol) this.hover(row, symbol, cx);
    cx.notify();
  }

  pointerUp(e, cx) {
    if (!(isMac() ? e.modifiers.platform : e.modifiers.control)) return;
    const { row, offset } = this.point(e, false), symbol = this.symbolAt(row, offset);
    if (!symbol) return;
    this.anchor = this.end = this.lineStart(row) + symbol[0];
    this.select(cx); this.owner.jump(cx);
  }

  caret(colors) {
    return div().relative().w(0).h_full().flex_none()
      .child(div().absolute().left(0).top(2).bottom(2).w(1.5).bg(colors.foreground));
  }

  // Colored runs of a row, merged by color. They depend only on the line and its tokens.
  runs(i, colors) {
    const cached = this.runCache[i];
    if (cached) return cached;
    const line = this.lines[i], analyzed = this.tokens[i], runs = [];
    let start = 0, column = 0;
    const add = (end, color) => {
      if (end <= start) return;
      const text = visual(line.slice(start, end), column), last = runs[runs.length - 1];
      if (last?.color === color) { last.end = end; last.text += text; }
      else runs.push({ start, end, column, color, text });
      column += text.length; start = end;
    };
    const base = analyzed ?? this.fallback[i] ?? [], layer = this.semantic[i];
    for (const [a, b, kind] of layer?.length ? overlayTokens(base, layer) : base) {
      add(a, colors.foreground);
      add(b, (kind && kind[0] === "#" ? kind : colors[kind]) || colors.foreground);
    }
    add(line.length, colors.foreground);
    runs.fallback = !analyzed;
    return this.runCache[i] = runs;
  }

  parts(i, colors) {
    const runs = this.runs(i, colors), line = this.lines[i], base = this.lineStart(i), fg = colors.foreground;
    const selection = this.range();
    const a = clamp(selection.start - base, 0, line.length), b = clamp(selection.end - base, 0, line.length);
    const caret = selection.start === selection.end && this.end >= base && this.end <= base + line.length ? this.end - base : -1;
    const lit = this.card?.row === i ? this.card : this.hot?.row === i ? this.hot : null;
    if (a >= b && caret < 0 && !lit) return runs.map(run => run.color === fg ? run.text : div().text_color(run.color).child(run.text));
    const cuts = [a, b, caret, lit?.start ?? -1, lit?.end ?? -1].filter(n => n > 0 && n < line.length).sort((x, y) => x - y);
    const out = [];
    for (const run of runs) {
      let from = run.start, column = run.column;
      const piece = to => {
        if (to <= from) return;
        if (from === caret) out.push(this.caret(colors));
        const text = visual(line.slice(from, to), column);
        const bg = a < b && from >= a && to <= b ? colors.selection
          : lit && from >= lit.start && to <= lit.end ? colors.hover : null;
        if (!bg && run.color === fg) out.push(text);
        else {
          let el = div();
          if (run.color !== fg) el = el.text_color(run.color);
          if (bg) el = el.bg(bg);
          out.push(el.child(text));
        }
        column += text.length; from = to;
      };
      for (const cut of cuts) if (cut > from && cut < run.end) piece(cut);
      piece(run.end);
    }
    if (caret === line.length) out.push(this.caret(colors));
    return out;
  }

  row(i, colors) {
    if (this.canNavigate && !this.tokens[i] && !this.fallback[i]) {
      // A jump can land thousands of lines beyond the last painted row.
      if (!this.lexer || i < this.nextLexRow || i - this.nextLexRow > 500) {
        this.nextLexRow = Math.max(0, i - 80);
        if (this.python && this.lines.length <= 5000) this.typeNames ??= typeNamesIn(this.lines);
        this.lexer = initialTokens(this.owner.file, this.lines, this.nextLexRow, this.typeNames);
      }
      while (this.nextLexRow <= i) this.fallback[this.nextLexRow++] = this.lexer.next().value;
    }
    return h_flex().h(this.rowHeight).flex_none().children(this.parts(i, colors));
  }

  popup(colors, t) {
    const card = this.card, view = this.viewSize;
    if (!card || !view) return div();
    const scrolled = this.scroll.offset();
    const width = Math.max(120,Math.min(510,view.width-14));
    const x = clamp(this.gutter + this.cellsBefore(card.row, card.start) * this.cell - scrolled.x, 6, view.width-width-6);
    const y = card.row * this.rowHeight - scrolled.y, above = y > 150;
    const height = Math.max(65, Math.min(230, above ? y-8 : (view.height-y)-this.rowHeight-8));
    const signature = card.info.signature.replace(/\s+/g," ").trim();
    const prefix = /^(class|def|module|param|function|interface|type|const|let|var)\s+/.exec(signature);
    const rest = signature.slice(prefix?.[0].length ?? 0), name = /^[\p{L}_$][\p{L}\p{N}_.$]*/u.exec(rest)?.[0] ?? "";
    const role = ["class","module","interface","type"].includes(prefix?.[1]) ? colors.type :
      ["def","function"].includes(prefix?.[1]) ? colors.function : colors.variable;
    // Keep long signatures and docstrings readable within narrow side panels.
    const short = signature.length <= Math.max(25,Math.floor((width-20)/(this.size*.63)));
    const title = short ? h_flex().items_center().child(div().text_color(colors.keyword).child(prefix?.[0]?.replace(/ /g,"\u00a0") ?? ""))
      .child(div().text_color(role).child(name)).child(div().text_color(colors.foreground).child(rest.slice(name.length)))
      : div().text_color(role).child(signature);
    let box = v_flex().id("symbol-documentation").absolute().left(x).w(width).max_h(height).rounded(6)
      .bg(colors.background).border_1().border_color(t.border).shadow_lg().overflow_hidden()
      .on_hover((over,cx)=>{this.inCard=over; if (!over && this.active) this.leave(this.active.key,cx);});
    box = above ? box.bottom(view.height-y+2) : box.top(y+this.rowHeight+2);
    return box.child(v_flex().id("symbol-documentation-scroll").max_h(height-2).overflow_y_scrollbar().p(9).gap(6)
      .child(div().font_family(settings().font_family).text_size(this.size).child(title))
      .when(Boolean(card.info.docs),el=>el.child(div().border_t(1).border_color(t.border).pt(6)
        .text_size(13).text_color(t.foreground).child(card.info.docs))));
  }

  render(t, editor) {
    this.followSelection();
    const font = settings(), colors = sourceColors(t.background);
    colors.added = t.ansi2; colors.modified = t.ansi4; colors.deleted = t.ansi1;
    if (this.runColors !== t.background) { this.runColors = t.background; this.runCache = []; }
    this.size = font.font_size; this.rowHeight=Math.ceil(this.size*1.62);
    this.cell ||= this.size * 0.6;
    const gutter = this.gutter = Math.ceil((String(this.lines.length).length+2)*this.size*.66)+8;
    const rows = this.visibleContent(colors, gutter);
    const row = this.rowAt(this.end);
    const prefix = this.lines[row].slice(0, this.end - this.lineStart(row));
    // Only build native elements near the viewport. Text runs carry no handlers;
    // the content element hit-tests the pointer for the whole grid.
    return div().id("semantic-preview").relative().flex_1().min_h(0).overflow_hidden().bg(colors.background)
      .on_size_change((size,cx) => {
        const z = settings().zoom || 1;
        this.viewSize = { width: size.width / z, height: size.height / z };
        if (!this.mounted && size.width > 0 && size.height > 0 && this.owner.selected()) {
          this.mounted = true;
          this.focusAfterLayout(cx);
        }
        const h = Math.max(1,Math.round(size.height / z));
        // The pane can keep the same size when navigation replaces the preview.
        if (h !== this.owner.previewHeight) { this.owner.previewHeight = h; this.syncScroll(cx); cx.notify(); }
      })
      .on_window_mouse_move((e,cx)=>{ if (e.pressed_button === "left") this.syncScroll(cx); })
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
      .child(div().absolute().inset_0().overflow_hidden().child(editor.size_full()))
      .child(h_flex().id("source-lines").absolute().inset_0().items_start().overflow_scroll()
        .bg(colors.background).font_family(font.font_family).text_size(this.size).track_scroll(this.scroll)
        .on_hover((over, cx) => { if (!over) this.unhover(cx); })
        // Shape the prefix in the code font. The target includes the gutter
        // so returning to the start of a line brings its number back into view.
        .child(div().flex_none().h(0).whitespace_nowrap().invisible().child(visual(prefix, 0)))
        .child(div().flex_none().mt(this.revealEdge * this.rowHeight).w(gutter + 4).h(this.rowHeight))
        .child(v_flex().id("source-content").absolute().top(0).left(0).min_w_full().pl(gutter).pb(12)
          .whitespace_nowrap().text_color(colors.foreground).cursor_text()
          .on_mouse_down("left", (e, cx) => this.pointerDown(e, cx))
          .on_mouse_move((e, cx) => this.pointerMove(e, cx))
          .on_mouse_up("left", (e, cx) => this.pointerUp(e, cx))
          .on_scroll_wheel((_e, cx) => { this.owner.completion?.dismiss(cx); this.dismiss(cx); this.syncScroll(cx); })
          .child(div().id("source-cell").absolute().top(0).left(0).invisible().child("0".repeat(64))
            .on_size_change(size => { if (size.width > 0) this.cell = size.width / (settings().zoom || 1) / 64; }))
          .child(div().flex_none().h(0).pr(12).invisible().child(this.widthSample))
          .children(rows)))
      .child(Scrollbar.new("source-lines").mode("always").absolute().inset_0())
      .when(Boolean(this.card && !this.owner.completion?.items),el=>el.child(this.popup(colors,t)))
      .when(Boolean(this.owner.completion?.items), el => el.child(this.owner.completion.popup(this)));
  }
}
