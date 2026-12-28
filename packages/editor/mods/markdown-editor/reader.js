import { div, image } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { settings } from "herdr";
import { parseDocument, fragments, linkTarget } from "./document.js";
import { Media } from "./media.js";
import { Diagrams } from "./diagrams.js";

export function tableGrid(table, width, size, t, drawCell) {
  const cellWidth = Math.max(112, Math.floor((width - 2) / table.width));
  const grid = v_flex().flex_none().w(cellWidth * table.width).border_1().border_color(t.border).rounded(6);
  table.rows.forEach((row, r) => {
    const line = h_flex().flex_none().items_stretch()
      .when(!r, el => el.bg(t.hover).font_semibold())
      .when(r > 0, el => el.border_t(1).border_color(t.border));
    row.cells.forEach((cell, c) => {
      const area = v_flex().flex_none().w(cellWidth).justify_center().px(9).py(5).min_h(size + 18)
        .when(c > 0, el => el.border_l(1).border_color(t.border));
      line.child(drawCell(area, cell, cellWidth - 18));
    });
    grid.child(line);
  });
  return { grid, cellWidth };
}

// The editable page needs one target per line. A reader can keep paragraphs
// selectable as a unit and show a single toolbar per fenced example.
function sections(text, blocks) {
  const parts = [];
  for (let i = 0; i < blocks.length;) {
    const first = blocks[i++];
    if (first.type === "open") {
      const start = i;
      while (blocks[i]?.type === "code") i++;
      const rows = blocks.slice(start, i);
      if (blocks[i]?.type === "close") i++;
      parts.push({ ...first, rows, source: rows.map(row => row.text).join("\n") });
    } else if (first.type || first.task || first.runs) parts.push(first);
    else {
      while (i < blocks.length && !blocks[i].type && !blocks[i].task && !blocks[i].runs) i++;
      const end = blocks[i - 1].end;
      const value = text.slice(first.start, end);
      if (value.trim()) parts.push({ start: first.start, end, text: value });
    }
  }
  return parts;
}

function button(id, label, t, act) {
  return div().id(id).flex_none().rounded(4).px(6).py(3).text_color(t.accent)
    .text_size(12).cursor_pointer().hover(s => s.bg(t.hover))
    .on_mouse_down("left", (_, cx) => cx.stop_propagation())
    .on_click((_, cx) => { cx.stop_propagation(); act(cx); cx.notify(); }).child(label);
}

function measured(id, block, draw) {
  const zoom = settings().zoom || 1;
  return v_flex().id(id).w_full().min_w(0).flex_none()
    .on_size_change(({ width }, cx) => {
      const available = Math.max(1, Math.floor(width / zoom));
      if (block.widthPx !== available) { block.widthPx = available; cx.notify(); }
    }).child(draw(block.widthPx || 280));
}

function snippet(id, block, style, colors) {
  const { size, range, marker } = style;
  const height = size + 7;
  const body = v_flex().flex_none().min_w_full().text_size(size - 1).font_family(settings().font_family)
    .line_height(height + "px").whitespace_nowrap().text_color(colors.foreground);
  // A pasted log or minified output must not create unbounded native spans.
  let budget = 2400;
  for (const row of block.rows) {
    if (budget <= 0) {
      body.child(div().flex_none().child(block.source.slice(row.start - block.rows[0].start).replace(/\t/g, "    ")));
      break;
    }
    const pieces = fragments(row, 0, row.text.length, range);
    const line = h_flex().h(height).flex_none().items_center();
    if (pieces.length > 96) line.child(row.text.replace(/\t/g, "    "));
    else for (const piece of pieces) {
      line.child(div().flex_none().text_color(colors[piece.kind] ?? colors.foreground)
        .when(piece.selected, el => el.bg(marker))
        .child(row.text.slice(piece.start, piece.end).replace(/\t/g, "    ")));
    }
    budget -= pieces.length + 1;
    body.child(line);
  }
  return h_flex().id(id + "-code").w_full().flex_none().overflow_x_scrollbar().pb(8).child(body);
}

// One instance per document and revision. The host owns the document scroll,
// outline and comments. Only the fragments drawn this frame need media.
export class MarkdownReader {
  constructor(file, tools, openLink) {
    this.file = file;
    this.tools = tools;
    this.openLink = openLink;
    this.media = new Media(file.path, file.on, file.git);
    // Fragment offsets are local to a card. Render the exact displayed text.
    this.diagrams = new Diagrams(tools.renderMermaid);
    this.parts = new Map();
    this.used = new Set();
    this.blocks = [];
  }

  close() {
    this.closed = true;
    this.media.close();
    this.diagrams.close();
  }

  refreshImages(cx) {
    this.media.refresh(cx);
  }

  flush(cx) {
    for (const id of this.parts.keys()) if (!this.used.has(id)) {
      this.parts.delete(id);
      this.changed = true;
    }
    this.used.clear();
    const dark = settings().dark;
    if (!this.changed && this.diagrams.dark === dark) return;
    if (this.changed) {
      this.changed = false;
      this.blocks = [...this.parts.values()].flatMap(part => part.media);
      this.media.scan(this.blocks, cx);
    }
    this.diagrams.update(this.blocks, null, dark, cx);
    // Warm cache hits and validation errors can be synchronous, after drawing.
    if (this.media.items.size || this.diagrams.items.size)
      cx.timer.after(0, cx => { if (!this.closed) cx.notify(); });
  }

  link(href, cx) {
    if (this.closed) return;
    const target = linkTarget(href, this.file.path);
    if (target?.url) cx.open_url(target.url);
    else this.openLink(target);
  }

  prose(id, run, { t, size, color, range, marker }) {
    const view = TextView.markdown(id, run.text).raw_html(false).selectable(true).scrollable(false)
      .on_link_click((href, cx) => this.link(href, cx)).w_full().text_size(size).text_color(color ?? t.foreground);
    if (range && range.start < run.end && range.end > run.start)
      view.highlight_range(Math.max(0, range.start - run.start), Math.min(run.end, range.end) - run.start, marker);
    return view;
  }

  picture(id, run, width, t) {
    const item = this.media.get(run.url);
    const frame = v_flex().w_full().flex_none().items_center().gap(4).py(4).text_color(t.muted).text_size(12);
    if (item?.path) {
      const scale = Math.min(1, width / item.width, 480 / item.height);
      const img = image(item.path).w(Math.max(1, item.width * scale)).h(Math.max(1, item.height * scale));
      frame.child(div().id(id + "-img").child(img).when(!!run.href, el => el.cursor_pointer()
        .tooltip(run.href).on_click((_, cx) => this.link(run.href, cx))));
    } else if (item?.loading || (!item && !this.media.needsClick(run.url))) frame.child("Loading…");
    else frame.child(button(id + "-load", item?.error ? "Retry image" : "Load image", t,
      cx => this.media.load(run.url, cx)).tooltip(run.url));
    if (item?.error || run.alt) frame.child(div().max_w(width).truncate().tooltip(run.url).child(item?.error || run.alt));
    return frame;
  }

  content(id, run, style, width) {
    if (!run.runs) return this.prose(id, run, style);
    return v_flex().w_full().gap(3).children(run.runs.map(part => {
      const key = id + "-" + part.start;
      if (!part.url) return this.prose(key, part, style);
      const draw = available => this.picture(key, part, available, style.t);
      return width ? draw(width) : measured(key, part, draw);
    }));
  }

  fence(id, block, style) {
    const { t } = style, diagram = block.diagram;
    const item = diagram && this.diagrams.items.get(diagram.text);
    const code = !diagram || block.showSource || item?.error;
    const header = h_flex().flex_none().items_center().gap(4).py(4).text_color(t.muted).text_size(12)
      .child(div().flex_1().min_w(0).truncate().child(diagram ? "Mermaid" : block.lang || "Code"))
      .when(!!diagram && !item && !code, row => row.child("Rendering…"))
      .when(!code && !!item?.path && item.width > block.widthPx, row =>
        row.child(button(id + "-size", block.expanded ? "Fit" : "1:1", t, () => { block.expanded = !block.expanded; })))
      .when(!!diagram && !item?.error, row => row.child(button(id + "-source", code ? "Diagram" : "Source", t,
        () => { block.showSource = !block.showSource; })))
      .child(button(id + "-copy", "Copy", t, cx => cx.write_to_clipboard(block.source)));
    const frame = v_flex().w_full().flex_none().bg(t.background).rounded(6).px(10).border_1().border_color(t.border)
      .child(header).when(!!item?.error, el => el.child(div().text_color(t.ansi1).text_size(12).pb(4).child(item.error)));
    if (code) return frame.child(snippet(id, block, style, this.tools.sourceColors(t.background)));
    if (!item?.path) return frame;
    return frame.child(measured(id + "-frame", block, available => {
      const width = block.expanded ? item.width : Math.min(available, item.width);
      return h_flex().id(id + "-pan").w_full().flex_none().pb(8)
        .when(width > available, el => el.overflow_x_scrollbar())
        .when(width <= available, el => el.justify_center())
        .child(image(item.path).flex_none().w(width).h(width * item.height / item.width));
    }));
  }

  render(id, text, style) {
    this.used.add(id);
    let part = this.parts.get(id);
    if (part?.text !== text) {
      const blocks = parseDocument(text, this.tools.fencedTokens);
      const media = blocks.filter(b => b.runs || b.label?.runs || b.rows || b.diagram?.start === b.start);
      part = { text, media, sections: sections(text, blocks) };
      this.parts.set(id, part);
      this.changed = true;
    }
    const { t, size } = style;
    const draw = block => {
      const key = id + "-" + block.start;
      if (block.type === "open") return this.fence(key, block, style);
      if (block.type === "table") return measured(key, block, width => {
        const { grid } = tableGrid(block, width, size, t, (area, cell, available) =>
          area.child(this.content(key + "-" + cell.start, cell, style, available)));
        return h_flex().id(key + "-table").w_full().overflow_x_scrollbar().child(grid);
      });
      if (block.task) return h_flex().w_full().gap(8).items_start()
        .child(h_flex().size(16).mt(3).flex_none().items_center().justify_center().rounded(4).border_1()
          .border_color(block.task.checked ? t.ansi2 : t.muted)
          .when(block.task.checked, el => el.text_color(t.ansi2).child("✓")))
        .child(div().flex_1().min_w(0).child(this.content(key, block.label, style)));
      return this.content(key, block, style);
    };
    if (part.sections.length === 1) return draw(part.sections[0]);
    return v_flex().w_full().gap(7).children(part.sections.map(draw));
  }
}
