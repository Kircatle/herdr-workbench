import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, TextView, Editor, EditorState, ScrollHandle, Scrollbar } from "gpui-base";
import { checking, settings, nextCommand, run, theme, window } from "herdr";
import { formatEdit } from "./format.js";
import { parseDocument, tableEdit, cellAt, blockAt, wordAt, fragments, linkTarget, headingIndex } from "./document.js";
import { Media } from "./media.js";
import { Diagrams } from "./diagrams.js";

// Herdr loads the layout's mods in one JS runtime. Register the view factory
// only while mounted. File contents and native handles stay in their own tab.
const slot = Symbol.for("herdr.files-code.markdown");
const isDiagram = path => /\.(?:mmd|mermaid)$/i.test(path);

export default class MarkdownEditor extends View {
  init(_props, cx) {
    if (checking()) {
      this.example = new MarkdownView({ state: EditorState.new({ value: "# Markdown\n\n- [ ] Click **text** to edit.\n\n| A | B |\n|-|-|" }) }, cx);
      return;
    }
    const mod = window()?.platform === "macos" ? "cmd" : "ctrl";
    cx.bind_keys([["tab", "next"], ["shift-tab", "prev"], ["enter", "below"], [mod + "-v", "paste"]]
      .map(([keystroke, name]) => ({ keystroke, action: "markdown_" + name, context: "MarkdownCell > Input" })));
    cx.bind_keys([["backspace", "start"], ["delete", "end"]].flatMap(([key, edge]) =>
      [key, "alt-" + key, mod + "-" + key].map(keystroke =>
        ({ keystroke, action: "markdown_boundary", context: "Markdown_" + edge + " > Input" }))));
    cx.bind_keys([["escape", "done"], [mod + "-a", "all"], [mod + "-b", "bold"], [mod + "-i", "italic"]]
      .map(([keystroke, name]) => ({ keystroke, action: "markdown_" + name, context: "MarkdownEdit > Input" })));
    this.provider = globalThis[slot] = {
      supports: path => isDiagram(path) || /\.(?:md|markdown|mdown|mkd|mkdn|mdx)$/i.test(path),
      label: path => isDiagram(path) ? "Diagram" : "Markdown",
      create: (edit, cx, focus, options) => new MarkdownView(edit, cx, focus, options),
      reviewDiagrams: render => new Diagrams(render, null, true),
    };
    cx.spawn(async () => {
      for (;;) if (await nextCommand() === "toggle") run("files-code.markdown");
    });
  }

  close() {
    if (this.provider && globalThis[slot] === this.provider) delete globalThis[slot];
  }

  render() {
    if (!this.example) return div();
    const view = this.example, t = theme();
    return v_flex().size_full().child(view.toolbar(t, view.state.value())).child(view.render(view.state.value(), Editor.new(view.state), t));
  }
}

function button(t, id, label, hint, act) {
  return h_flex().id("markdown-" + id).flex_none().min_w(26).h(23).px(6).items_center().justify_center()
    .text_size(12).text_color(t.muted).rounded(5).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(hint).accessibility_label(hint).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => act(cx)).child(label);
}

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const covers = (range, run) => range && range.start !== range.end && range.start <= run.start && range.end >= run.end;

// Herdr's native lazy lists don't allow handlers in rows. Keep a normal
// scroll area for links, selections and tables, with a spacer at either end.
// Measure visible blocks once laid out. Only unseen blocks need estimates.
class PageWindow {
  constructor() {
    this.first = this.end = 0;
    this.heights = [];
  }

  reset(blocks, width, size, zoom) {
    const resized = width !== this.width || size !== this.size || zoom !== this.zoom;
    if (this.blocks === blocks && !resized) return;
    if (resized) this.heights = [];
    else if (this.blocks.length !== blocks.length) {
      // Keep measurements above an edit, including large images and tables.
      let i = 0;
      while (i < this.blocks.length && i < blocks.length && this.blocks[i].start === blocks[i].start &&
          this.blocks[i].end === blocks[i].end && this.blocks[i].type === blocks[i].type) i++;
      this.heights.length = Math.min(i, this.heights.length);
    }
    this.width = width;
    this.size = size;
    this.zoom = zoom;
    this.blocks = blocks;
    // An ordinary keystroke leaves the indices intact. The visible edited
    // block will report its actual height if it wraps onto another line.
    if (resized || this.tops?.length !== blocks.length + 1) this.dirty = true;
  }

  estimate(block) {
    const h = this.size + 6;
    if (block.rows) return 30 + block.rows.length * (h + 12);
    if (block.diagram) return block.start === block.diagram.start ? 230 : 0;
    if (block.type === "open" || block.type === "close") return block.lang ? 24 : 9;
    if (block.runs) return 180;
    const lines = Math.max(1, Math.ceil(block.text.length * this.size * .52 / this.width));
    return lines * h + (block.type === "code" ? 3 : block.task ? 6 : /^#/.test(block.text) ? 12 : 0);
  }

  measure(i, height) {
    if (this.heights[i] === height) return;
    this.heights[i] = height;
    this.dirty = true;
  }

  offsets() {
    if (this.dirty) {
      const tops = this.tops = [0];
      for (let i = 0; i < this.blocks.length; i++)
        tops.push(tops[i] + (this.heights[i] ??= this.estimate(this.blocks[i])));
      this.dirty = false;
    }
    return this.tops;
  }

  // Rebuild only when scrolling into the reserve. A programmatic reveal
  // must mount its destination before GPUI consumes scroll_to_item.
  move(y, height, target) {
    const count = this.blocks.length, tops = this.offsets();
    const margin = Math.max(450, height * .65);
    if (target != null) {
      if (target >= this.first && target < this.end) return false;
      y = tops[Math.min(target, count)] - height / 2;
    } else if ((this.first === 0 || y >= tops[this.first] + margin / 2) &&
               (this.end === count || y + height <= tops[this.end] - margin / 2)) return false;
    const at = offset => {
      let lo = 0, hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tops[mid] < offset) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const first = Math.max(0, at(y - margin) - 1);
    const end = Math.max(first + 1, at(y + height + margin));
    if (first === this.first && end === this.end) return false;
    this.first = first;
    this.end = end;
    return true;
  }
}

export class MarkdownView {
  constructor(edit, cx, focus, options = {}) {
    const { state, path, on } = edit;
    this.fileEdit = edit;
    this.focus = focus;
    this.options = options;
    this.state = state;
    this.size = 16;
    this.width = 760;
    this.height = 900;
    this.zoom = settings().zoom || 1;
    this.scroll = ScrollHandle.new();
    this.viewport = new PageWindow();
    this.columns = ScrollHandle.new();
    this.media = new Media(path, on);
    this.standalone = isDiagram(path);
    this.diagrams = new Diagrams(options.renderMermaid, edit);
    this.update(state.value(), cx);
  }

  update(source, cx) {
    if (this.closed || source === this.source) return;
    this.source = source;
    this.press = this.firstClick = null;
    this.keepTask = false;
    this.blocks = parseDocument(source, this.options.fencedTokens, this.standalone);
    this.viewport.reset(this.blocks, this.width, this.size, this.zoom);
    this.viewport.move(this.scroll.offset().y, this.height);
    // Start during file loading so cached diagrams are ready for first paint.
    if (!this.active) this.diagrams.update(this.blocks, null, settings().dark, cx);
    this.media.update(this.blocks, cx);
    if (this.active) this.reveal();
  }

  release() {
    this.closed = true;
    this.edgeTimer?.cancel();
    this.scrollTimer?.cancel();
    this.flashTimer?.cancel();
    this.media.close();
    this.diagrams.close();
    this.scroll.release();
    this.columns.release();
  }

  finish(cx) {
    if (this.closed || !this.active) return;
    this.active = false;
    this.diagrams.update(this.blocks, null, settings().dark, cx);
    this.press = this.firstClick = this.highlight = null;
    this.edgeTimer?.cancel();
    const { start, end } = this.state.selected_range();
    const caret = end === this.anchor ? start : end;
    if (start !== end) this.state.set_selected_range({ start: caret, end: caret });
    this.state.blur();
    this.focus?.focus();
    // A clipped input in an inactive window may never receive native blur.
    this.fileEdit.focusLost?.(cx);
    cx.notify();
  }

  select(start, end, cx) {
    if (this.closed) return;
    this.active = true;
    this.anchor = start;
    this.keepTask = false;
    this.range = { start: Math.min(start, end), end: Math.max(start, end) };
    this.state.set_selected_range(this.range);
    this.state.focus();
    cx.notify();
  }

  selectAll(cx) {
    if (!this.closed) this.select(0, this.state.value().length, cx);
  }

  scrollBlock(index) {
    this.scrollTimer?.cancel();
    this.scrollTimer = null;
    this.viewport.move(0, this.height, index);
    const first = this.viewport.first;
    this.scroll.scroll_to_item(index - first + Number(first > 0));
  }

  syncScroll(cx) {
    if (this.closed || this.scrollTimer || (!this.viewport.first && this.viewport.end === this.blocks.length)) return;
    this.scrollTimer = cx.timer.after(12, cx => {
      this.scrollTimer = null;
      if (!this.closed && this.viewport.move(this.scroll.offset().y, this.height)) cx.notify();
    });
  }

  reveal() {
    const { start, end } = this.state.selected_range();
    const index = blockAt(this.blocks, end === this.anchor ? start : end);
    // Revealing the entire grid would jump back to its header on each
    // keystroke in a table taller than the viewport.
    if (this.blocks[index].type !== "table" || index < this.viewport.first || index >= this.viewport.end)
      this.scrollBlock(index);
  }

  goTo({ anchor, offset }, cx) {
    this.finish(cx);
    const index = offset != null ? blockAt(this.blocks, offset) : headingIndex(this.blocks, anchor);
    if (index < 0) return "Heading not found · #" + anchor;
    this.scrollBlock(index);
    this.flashTimer?.cancel();
    this.flash = anchor ? this.blocks[index] : null;
    if (this.flash) this.flashTimer = cx.timer.after(1400, cx => { this.flash = null; cx.notify(); });
  }

  sync(cx) {
    if (!this.active || this.closed || this.press) return;
    const { start, end } = this.state.selected_range();
    if (start === this.range?.start && end === this.range?.end) return;
    if (this.anchor !== start && this.anchor !== end) this.anchor = start;
    this.keepTask = false;
    this.reveal();
    cx.notify();
  }

  edit(change, cx) {
    if (this.closed || !change || this.source !== this.state.value()) return;
    const { from, to, text, start, end } = change;
    this.state.set_selected_range({ start: from, end: to });
    this.state.replace(text);
    this.select(start, end, cx);
    this.update(this.state.value(), cx);
  }

  format(action, cx) {
    if (!this.active || this.closed || this.blocks[blockAt(this.blocks, this.state.selected_range().start)].diagram) return;
    this.edit(formatEdit(this.source, this.state.selected_range(), action), cx);
  }

  toggleTask(block, cx) {
    if (this.closed || !this.blocks.includes(block) || this.state.value() !== this.source) return;
    const { at, checked } = block.task;
    this.edit({ from: at, to: at + 1, text: checked ? " " : "x", start: block.end, end: block.end }, cx);
    // Keep the checkbox visible and native undo available after the click.
    this.keepTask = true;
  }

  append(cx) {
    if (this.closed) return;
    const value = this.state.value(), at = value.length;
    const text = !value || value.endsWith("\n\n") ? "" : value.endsWith("\n") ? "\n" : "\n\n";
    if (text) this.edit({ from: at, to: at, text, start: at + text.length, end: at + text.length }, cx);
    else this.select(at, at, cx);
    this.reveal();
  }

  extendTable(table, action, col, cx) {
    const index = this.blocks.indexOf(table);
    this.edit(tableEdit(table, action, col), cx);
    // Reveal the bottom edge of a tall table, or its new header cell.
    this.scrollBlock(index + Number(action === "row"));
    this.columns.scroll_to_item(1);
  }

  tableAction(table, action, cx) {
    if (this.closed || !this.blocks.includes(table) || this.state.value() !== this.source) return;
    if (action === "select") return this.select(table.start, table.end, cx);
    if (action === "row" || action === "column") return this.extendTable(table, action, 0, cx);
    const { start, end } = this.state.selected_range();
    const at = cellAt(table, start);
    if (!at || end > at.cell.right) return;
    if (action === "paste" || action === "pipe") {
      const data = action === "paste" ? cx.read_from_clipboard() : "|";
      if (!data) return;
      const text = data.replace(/\r?\n/g, " ").replace(/\\?\|/g, "\\|");
      return this.edit({ from: start, to: end, text, start: start + text.length, end: start + text.length }, cx);
    }
    const n = at.row * table.width + at.col + (action === "below" ? table.width : action === "prev" ? -1 : 1);
    if (n < 0) return;
    const target = table.rows[Math.floor(n / table.width)]?.cells[n % table.width];
    if (!target) return this.extendTable(table, "row", n % table.width, cx);
    this.select(target.start, target.end, cx);
    this.columns.scroll_to_item(1);
  }

  // The pointer can cross blocks, including table cells. Wait for release
  // before changing line geometry or transferring focus to the editor.
  pointer(el, run, hit, native = false) {
    return el.id("md-hit-" + run.start).cursor_text()
      .on_mouse_down("left", (e, cx) => {
        if (this.closed || this.source !== this.state.value()) return;
        const pos = hit(e);
        const extend = e.modifiers.shift && this.active;
        this.press = { run, pos, anchor: extend ? this.anchor : pos, count: e.click_count, extend, native,
          href: run.href, editLink: e.modifiers.alt || e.modifiers.shift, x: e.position.x, y: e.position.y };
        if (!native) cx.stop_propagation();
      })
      .on_mouse_move((e, cx) => {
        const p = this.press;
        if (!p || e.pressed_button !== "left" || Math.abs(e.position.x - p.x) + Math.abs(e.position.y - p.y) < 3) return;
        const pos = hit(e);
        if (p.tail === pos && p.target === run) return;
        const local = p.native && !p.extend && run === p.run;
        const crossed = p.target && p.target !== run;
        p.tail = pos;
        p.target = run;
        if (!local || crossed) cx.notify();
      });
  }

  dragEdge(e, cx) {
    const p = this.press;
    if (!p || !e.local_position || e.pressed_button !== "left") return;
    const y = e.local_position.y, margin = 16 * this.zoom;
    const direction = y < margin ? -1 : y > e.bounds.height - margin ? 1 : 0;
    if (p.direction === direction) return;
    this.edgeTimer?.cancel();
    p.direction = direction;
    if (!direction) return;
    const advance = cx => {
      if (this.closed || this.press !== p || p.waiting) return;
      const index = blockAt(this.blocks, p.tail ?? p.pos) + direction;
      const block = this.blocks[index];
      if (!block) return;
      p.tail = direction < 0 ? block.start : block.end;
      p.target = block;
      this.scrollBlock(index);
      cx.notify();
      this.edgeTimer = cx.timer.after(75, advance);
    };
    this.edgeTimer = cx.timer.after(120, advance);
  }

  releasePointer(cx) {
    const p = this.press;
    // TextView reports a link just after window mouse-up. Its precise
    // selection offsets for a drag can take another frame to arrive.
    const click = p?.count === 1 && p.tail == null && !p.editLink;
    if (p?.native && !p.waiting && (click || (p.target === p.run && !p.extend && !p.exact))) {
      p.waiting = true;
      cx.timer.after(click ? 0 : 24, cx => { if (this.press === p) this.releasePointer(cx); });
      return;
    }
    this.press = null;
    if (!p || this.closed || this.source !== this.state.value()) return;
    if (p.exact && p.target === p.run && !p.extend) {
      const { start, end } = p.exact;
      return p.tail < p.pos ? this.select(end, start, cx) : this.select(start, end, cx);
    }
    if (p.tail != null || p.extend) return this.select(p.anchor, p.tail ?? p.pos, cx);
    if (click && p.href) {
      this.firstClick = null;
      const target = linkTarget(p.href, this.fileEdit.path);
      if (target?.url) return cx.open_url(target.url);
      return this.options.openLink?.(target, p.pos, cx);
    }
    // The first press exposes the markup and can move the word beneath
    // the pointer. Use its original position for the rest of this click.
    if (p.count === 1) this.firstClick = p;
    else if (this.firstClick && this.firstClick.run.start === p.run.start) p.pos = this.firstClick.pos;
    if (p.count >= 3) return this.select(p.run.start, p.run.end, cx);
    if (p.count === 2) {
      const { start, end } = wordAt(p.run, p.pos);
      return this.select(start, end, cx);
    }
    this.select(p.pos, p.pos, cx);
  }

  toolbar(t, source) {
    const range = this.state.selected_range();
    const selected = this.active && range.start !== range.end && !this.blocks[blockAt(this.blocks, range.start)].diagram
      && !source.slice(range.start, range.end).includes("\n");
    const task = selected && formatEdit(source, range, "task");
    return h_flex().flex_1().min_w(0).items_center().gap(2).overflow_hidden()
      .when(selected, bar => bar
        .child(button(t, "bold", "B", "Bold", cx => this.format("**", cx)).font_bold())
        .child(button(t, "italic", "I", "Italic", cx => this.format("*", cx)).italic())
        .child(button(t, "code", "</>", "Inline code", cx => this.format("`", cx)))
        .child(div().h(14).w(1).mx(4).bg(t.border))
        .when(!!formatEdit(source, range, "#"), row => row
          .child(button(t, "title", "H1", "Heading 1", cx => this.format("#", cx)))
          .child(button(t, "heading", "H2", "Heading 2", cx => this.format("##", cx))))
        .when(!!task, row => row
          .child(button(t, "task", task.text === "x" ? "Check" : "Uncheck", "Toggle task", cx => this.format("task", cx)))))
      .child(div().flex_1().min_w(0))
      .child(button(t, "all", "Select all", "Select the whole document", cx => this.selectAll(cx)))
      .when(this.active, bar => bar.child(button(t, "done", "Done  Esc", "Return to reading (Esc)", cx => this.finish(cx))
        .text_color(t.accent)))
      .when(!this.active && !this.standalone, bar => bar
        .child(button(t, "smaller", "A−", "Smaller text", cx => { this.size = Math.max(12, this.size - 2); cx.notify(); }))
        .child(button(t, "larger", "A+", "Larger text", cx => { this.size = Math.min(26, this.size + 2); cx.notify(); })));
  }

  raw(run, width, t, editing) {
    const cell = this.cell || this.size * .6;
    const cols = Math.max(1, Math.floor((width - 5) / cell));
    const lines = [""];
    for (const ch of run.text) {
      if (lines[lines.length - 1].length >= cols) lines.push("");
      lines[lines.length - 1] += ch;
    }
    let offset = run.start;
    const range = this.highlight, height = this.size + 9;
    const body = v_flex().w_full().font_family(settings().font_family).text_size(this.size)
      .line_height(height + "px").whitespace_nowrap();
    for (let i = 0; i < lines.length; i++) {
      const part = lines[i], start = offset, end = start + part.length;
      const a = range ? clamp(range.start, start, end) - start : 0;
      const caret = editing && range && range.start === range.end && range.start >= start &&
        (range.start < end || (end === run.end && range.start === end));
      const pieces = fragments(run, start - run.start, end - run.start, range);
      body.child(h_flex().h(height).items_center().relative().flex_none()
        .children(pieces.map(piece => {
          const color = this.colors?.[piece.kind];
          const text = run.text.slice(piece.start, piece.end);
          const el = div().flex_none().when(!!color, el => el.text_color(color))
            .when(piece.selected, el => el.bg(t.selection));
          if (run.tokens && this.cell && /^[ -~]+$/.test(text)) {
            const left = piece.start - (start - run.start), step = cell * this.zoom;
            el.w((Math.round((left + text.length) * step) - Math.round(left * step)) / this.zoom);
          }
          return el.child(text);
        }))
        .when(!!caret, el => el.child(h_flex().absolute().left(0).top(3)
          .child(div().invisible().flex_none().child(part.slice(0, a)))
          .child(div().h(height - 6).w(2).bg(t.accent)))));
      offset = end;
    }
    return this.pointer(body, run, e => {
      const row = clamp(Math.floor(e.local_position.y / this.zoom / height), 0, lines.length - 1);
      let pos = clamp(Math.round(e.local_position.x / this.zoom / cell), 0, lines[row].length);
      if (/[\uDC00-\uDFFF]/.test(lines[row][pos])) pos++;
      return run.start + lines.slice(0, row).join("").length + pos;
    });
  }

  prose(run, t) {
    const { text, start, end } = run;
    const range = this.highlight;
    const el = div().w_full().min_h(this.size + 6);
    if (text.trim()) {
      const view = TextView.markdown("md-text-" + start, text).raw_html(false).selectable(true).scrollable(false)
        .on_link_click(url => {
          const p = this.press;
          if (p?.run === run) p.href = url;
        })
        .on_selection_change((selection, cx) => {
          const p = this.press, r = selection?.range;
          if (!p || p.run !== run || !r || r.start < 0 || r.end > text.length) return;
          p.exact = { start: start + r.start, end: start + r.end };
          if (p.waiting && p.tail != null) this.releasePointer(cx);
        });
      if (range && range.start < end && range.end > start && !covers(range, run))
        view.highlight_range(Math.max(0, range.start - start), Math.min(end, range.end) - start, t.selection);
      el.child(view);
    }
    return this.pointer(el, run, e => {
      const prefix = /^ {0,3}(?:#{1,6}|>|[-+*]|\d+[.)])\s+/.exec(text)?.[0] || "";
      const size = this.size * (prefix.startsWith("# ") ? 2 : prefix.startsWith("## ") ? 1.5 : 1);
      const x = e.local_position.x / this.zoom, y = e.local_position.y / this.zoom;
      const columns = Math.max(1, Math.floor(e.bounds.width / this.zoom / (size * .52)));
      const at = Math.floor(y / (size * 1.6)) * columns + Math.round(x / (size * .52));
      let i = prefix.length, n = 0;
      while (i < text.length) {
        const mark = /^(?:\]\([^)]*\)|\[(?=[^\]]+\]\()|\*{1,3}|`+|~~)/.exec(text.slice(i));
        if (mark) i += mark[0].length;
        else if (n++ >= at) break;
        else i += text.codePointAt(i) > 65535 ? 2 : 1;
      }
      return start + i;
    }, !!text.trim());
  }

  picture(run, width, t) {
    const media = this.media.get(run.url);
    const frame = v_flex().items_center().py(6).rounded(6);
    if (media?.path) {
      const scale = Math.min(1, width / media.width, 480 / media.height);
      frame.child(image(media.path).w(Math.max(1, media.width * scale)).h(Math.max(1, media.height * scale)));
    } else if (!media?.loading) {
      frame.child(button(t, "load-" + run.start, media ? "Retry image" : "Load image", run.url,
        cx => this.media.load(run.url, cx)));
    }
    const label = media?.loading ? "Loading…" : media?.error || run.alt;
    if (label) frame.child(div().text_size(12).text_color(t.muted).mt(4).child(label));
    const target = this.pointer(frame, run, () => run.start);
    if (!run.href) return target.w_full();
    return h_flex().w_full().justify_center().child(target.max_w(width).cursor_pointer().tooltip(run.href));
  }

  content(run, width, t) {
    if (!run.runs) return this.prose(run, t);
    return v_flex().w_full().children(run.runs.map(part =>
      part.url ? this.picture(part, width, t) : this.prose(part, t)));
  }

  table(table, t, current) {
    const selected = covers(this.highlight, table);
    const cellWidth = Math.max(112, Math.floor((this.width - 2) / table.width));
    const grid = v_flex().flex_none().w(cellWidth * table.width).border_1().border_color(t.border).rounded(6);
    table.rows.forEach((row, r) => {
      const line = h_flex().flex_none().items_stretch()
        .when(!r, el => el.bg(t.hover).font_semibold())
        .when(r > 0, el => el.border_t(1).border_color(t.border));
      row.cells.forEach((cell, c) => {
        const active = current?.cell === cell;
        const area = v_flex().flex_none().w(cellWidth).justify_center().px(9).py(5).min_h(this.size + 18)
          .when(c > 0, el => el.border_l(1).border_color(t.border))
          .when(selected || covers(this.highlight, cell), el => el.bg(t.selection))
          .when(active, el => el.bg(t.hover).border_b(2).border_color(t.accent))
          .child(active ? this.raw(cell, cellWidth - 18, t, true) : this.content(cell, cellWidth - 18, t));
        line.child(area.id("md-area-" + cell.start).cursor_text()
          .on_mouse_down("left", (e, cx) => {
            if (!this.press) this.select(cell.start, cell.end, cx);
            cx.stop_propagation();
          }));
      });
      grid.child(line);
    });
    const id = "table-" + table.start;
    return v_flex().w_full().gap(3)
      .child(h_flex().items_center().gap(2).h(25)
        .child(button(t, id + "-select", "Select table", "Select the entire Markdown table", cx => this.tableAction(table, "select", cx)))
        .child(div().flex_1())
        .child(button(t, id + "-row", "+ Row", "Add row", cx => this.tableAction(table, "row", cx)))
        .child(button(t, id + "-column", "+ Column", "Add column", cx => this.tableAction(table, "column", cx))))
      .child(h_flex().id(id).w_full().relative().overflow_x_scrollbar().child(grid)
        .when(!!current, el => el.track_scroll(this.columns)
          .child(div().absolute().left(current.col * cellWidth).w(cellWidth).h(1))));
  }

  diagram(block, t) {
    const d = block.diagram, media = this.diagrams.items.get(d.text);
    const id = "diagram-" + d.start;
    const expand = this.expanded === d.start;
    const wide = media?.width > this.width;
    const frame = v_flex().w_full().flex_none().gap(4).pb(8)
      .when(covers(this.highlight, d), el => el.bg(t.selection))
      .child(h_flex().items_center().gap(3).h(25)
        .child(div().text_size(12).text_color(t.muted).child("Mermaid"))
        .when(!media, row => row.child(div().text_size(12).text_color(t.muted).child(" · Rendering…")))
        .child(div().flex_1())
        .when(wide, row => row.child(button(t, id + "-size", expand ? "Fit" : "1:1", "Toggle original size",
          cx => { this.expanded = expand ? null : d.start; cx.notify(); })))
        .child(button(t, id + "-edit", "Edit", "Edit diagram source", cx => {
          if (!this.standalone && !d.text) {
            this.edit({ from: d.at, to: d.at, text: "\n", start: d.at, end: d.at }, cx);
          } else this.select(d.at, d.at, cx);
        })));
    if (media?.error) return frame.pb(0).child(div().text_size(13).text_color(t.ansi1).child(media.error))
      .when(this.standalone, el => el.child(this.raw(block, this.width - 24, t, false).px(12).bg(t.hover)));
    if (!media) return frame;
    const width = expand ? media.width : Math.min(media.width, this.width);
    const picture = image(media.path).w(width).h(width * media.height / media.width).flex_none();
    const view = this.pointer(v_flex().w(width).flex_none().child(picture), block, () => d.at);
    return frame.child(h_flex().id(id).w_full()
      .when(wide && expand, row => row.overflow_x_scrollbar())
      .when(!wide || !expand, row => row.justify_center()).child(view));
  }

  block(block, t, active, current, editing) {
    if (block.diagram && block.diagram !== editing) {
      if (block.start === block.diagram.start) return this.diagram(block, t).max_w(this.width);
      // Keep one scroll target per line as the preview opens and closes.
      if (!this.diagrams.items.get(block.diagram.text)?.error) return div().h(0).flex_none();
    }
    const wrap = v_flex().w_full().max_w(this.width).flex_none()
      .when(this.flash === block || (covers(this.highlight, block) && block.type !== "table"), el => el.bg(t.selection));
    if (block.type === "table") return wrap.child(this.table(block, t, current));
    if (block.type === "code") return wrap.px(12).bg(t.hover)
      .child(this.raw(block, this.width - 24, t, active));
    if (active && !(block.task && this.keepTask)) return wrap.bg(t.hover).rounded(4).child(this.raw(block, this.width, t, true));
    if (block.type) {
      const cap = div().w_full().h(block.lang ? 24 : 9).px(12).text_size(12).text_color(t.muted).child(block.lang || "");
      return wrap.bg(t.hover).child(this.pointer(cap, block, () => block.end));
    }
    if (block.task) {
      const { checked, at } = block.task;
      const box = h_flex().id("md-check-" + at).size(17).flex_none().rounded(4).border_1()
        .border_color(checked ? t.accent : t.muted).items_center().justify_center().cursor_pointer()
        .accessibility_label(checked ? "Uncheck task" : "Check task")
        .when(checked, el => el.bg(t.accent).text_color(t.background).text_size(13).child("✓"))
        .on_click((_e, cx) => this.toggleTask(block, cx));
      return wrap.child(h_flex().gap(9).items_start().py(2).child(div().pt(3).child(box))
        .child(div().flex_1().min_w(0).when(checked, el => el.text_color(t.muted))
          .child(this.content(block.label, this.width - 26, t))));
    }
    return wrap.child(this.content(block, this.width, t));
  }

  visibleBlocks(t, active, cell, editing) {
    const page = this.viewport;
    page.reset(this.blocks, this.width, this.size, this.zoom);
    const { first, end } = page, tops = page.offsets(), rows = [];
    const spacer = height => div().h(height).flex_none();
    if (first) rows.push(spacer(tops[first]));
    const partial = first > 0 || end < this.blocks.length;
    for (let i = first; i < end; i++) {
      const item = this.blocks[i];
      let block = this.block(item, t, active === item, cell, editing);
      if (partial) block.id("md-block-" + i).on_size_change((size, cx) => {
        if (this.closed || this.blocks[i] !== item) return;
        page.measure(i, size.height / this.zoom);
        this.syncScroll(cx);
      });
      if (this.flash === item) {
        // Reveal a little of the section along with the heading.
        const space = Math.min(240, (this.scroll.viewport_size().height || 400) / 2);
        block = v_flex().w_full().max_w(760).flex_none().pb(space).mb(-space).child(block);
      }
      rows.push(block);
    }
    if (end < this.blocks.length) rows.push(spacer(tops[this.blocks.length] - tops[end]));
    return rows;
  }

  render(source, editor, t, cx) {
    const { start, end } = this.range = this.state.selected_range();
    const p = this.press;
    this.highlight = p?.tail != null ? { start: Math.min(p.anchor, p.tail), end: Math.max(p.anchor, p.tail) }
      : this.active ? this.range : null;
    const block = this.active && this.blocks[blockAt(this.blocks, start)];
    const active = block && end <= block.end ? block : null;
    const editing = block?.diagram && end <= block.diagram.end ? block.diagram : null;
    this.diagrams.update(this.blocks, editing, settings().dark, cx);
    const current = active?.type === "table" && cellAt(active, start);
    const cell = current && end <= current.cell.right ? current : null;
    this.zoom = settings().zoom || 1;
    this.colors = this.options.sourceColors?.(t.background);
    const input = div().absolute().top(0).left(0).w(1).h(1).overflow_hidden()
      .on_action("markdown_done", (_e, cx) => { cx.stop_propagation(); this.finish(cx); })
      .on_action("markdown_all", (_e, cx) => this.selectAll(cx))
      .on_action("markdown_bold", (_e, cx) => this.format("**", cx))
      .on_action("markdown_italic", (_e, cx) => this.format("*", cx));
    const host = div().w(this.width).h(120);
    const contexts = ["MarkdownEdit"];
    if (cell) {
      contexts.push("MarkdownCell");
      for (const action of ["next", "prev", "below", "paste"])
        host.on_action("markdown_" + action, (_e, cx) => this.tableAction(active, action, cx));
      host.on_key_down((e, cx) => {
        if (e.key_char === "|" && !e.modifiers.platform && !e.modifiers.control) {
          cx.stop_propagation();
          this.tableAction(active, "pipe", cx);
        }
      });
      // Native deletion still handles composed characters and undo within
      // a cell. Consume deletion at an edge before it can remove a pipe.
      if (start === end && start <= cell.cell.start) contexts.push("Markdown_start");
      if (start === end && end >= cell.cell.end) contexts.push("Markdown_end");
      host.on_action("markdown_boundary", (_e, cx) => cx.stop_propagation());
    }
    host.key_context(contexts.join(" ")).child(editor.size_full());
    // Only a clipped input surface is needed for native composition, keyboard
    // editing and undo. The page owns all visible hit targets and scrolling.
    return div().id("markdown-page").relative().flex_1().min_h(0).overflow_hidden()
      .on_size_change((size, cx) => {
        const width = clamp(Math.floor(size.width / this.zoom - 48), 60, this.standalone ? 1624 : 760);
        this.height = size.height / this.zoom;
        if (width !== this.width) { this.width = width; cx.notify(); }
        this.syncScroll(cx);
      })
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button === "left") this.syncScroll(cx);
        this.dragEdge(e, cx);
      })
      .on_window_mouse_up("left", (_e, cx) => { this.releasePointer(cx); this.syncScroll(cx); })
      .child(input.child(host))
      .child(v_flex().id("markdown-scroll").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll)
        .on_scroll_wheel((_e, cx) => this.syncScroll(cx))
        .on_mouse_down("left", (_e, cx) => { if (!this.press) this.finish(cx); })
        .items_center().bg(t.background).text_size(this.size).px(24).py(22)
        .children(this.visibleBlocks(t, active, cell, editing))
        .when(!this.standalone, page => page.child(h_flex().w_full().max_w(760).flex_none().mt(12)
          .child(button(t, "append", source ? "+ Paragraph" : "Start writing…",
            "Add a paragraph at the end", cx => this.append(cx))))))
      .child(div().id("markdown-cell").absolute().top(0).left(0).invisible().whitespace_nowrap()
        .font_family(settings().font_family).text_size(this.size).child("0".repeat(64))
        .on_size_change((size, cx) => {
          const cell = size.width / this.zoom / 64;
          if (cell > 0 && this.cell !== cell) { this.cell = cell; cx.notify(); }
        }))
      .child(Scrollbar.vertical("markdown-scroll").mode("always").absolute().inset_0());
  }
}
