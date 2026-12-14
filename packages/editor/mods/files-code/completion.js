import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";
import { canResolve, complete } from "./navigation.js";

const symbols = {
  text: ["symbol-key"], method: ["symbol-method", "purple"], function: ["symbol-method", "purple"],
  constructor: ["symbol-method", "purple"], field: ["symbol-field", "blue"], variable: ["symbol-variable", "blue"],
  class: ["symbol-class", "orange"], interface: ["symbol-interface", "blue"], module: ["symbol-namespace"],
  property: ["symbol-property"], unit: ["symbol-ruler"], value: ["symbol-enum"], enum: ["symbol-enum", "orange"],
  keyword: ["symbol-keyword"], snippet: ["symbol-snippet"], color: ["symbol-color"], file: ["symbol-file"],
  reference: ["go-to-file"], folder: ["folder"], enumMember: ["symbol-enum-member", "blue"],
  constant: ["symbol-constant"], struct: ["symbol-structure"], event: ["symbol-event", "orange"],
  operator: ["symbol-operator"], typeParameter: ["symbol-parameter"],
};
const darkMenu = { background: "#202020", border: "#424242", text: "#CCCCCC", selected: "#16385B",
  hover: "#2A2D2E", purple: "#B180D7", blue: "#75BEFF", orange: "#EE9D28" };
const lightMenu = { background: "#F8F8F8", border: "#C8C8C8", text: "#333333", selected: "#0060C0",
  hover: "#E8E8E8", purple: "#652D90", blue: "#007ACC", orange: "#A45C00" };

const identifier = /[\p{L}\p{M}\p{N}_$]/u;
const menuKeys = ["up", "down", "tab", "enter", "escape"];
let bound = false;

export class CompletionMenu {
  constructor(owner, cx) {
    this.owner = owner;
    this.cache = [];
    this.edit = owner.edit;
    this.enabled = canResolve(owner.file);
    if (!bound) {
      cx.bind_keys(menuKeys.map(key => ({ keystroke: key, action: "file_completion_" + key,
        context: "FileCompletions > Input" })));
      bound = true;
    }
    this.edit.state.on("blur", (_e, cx) => this.dismiss(cx));
  }

  dismiss(cx) {
    this.request = null;
    if (this.items || this.notice) {
      this.items = null; this.notice = "";
      cx?.notify();
    }
  }

  current(request) {
    if (!request || this.request !== request || this.edit.closed || !this.owner.selected() ||
        request.source !== this.owner.source) return false;
    const range = this.edit.state.selected_range();
    return range.start === request.caret && range.end === request.caret;
  }

  changed(previous, cx) {
    this.dismiss(cx);
    const applied = this.applied;
    this.applied = null;
    if (this.owner.source === applied || !this.enabled || Date.now() < this.retryAfter) return;
    const source = this.owner.source, { start, end: caret } = this.edit.state.selected_range();
    if (start !== caret) return;
    // Trigger on a single typed character, including input over a selection.
    const char = Array.from(source.slice(Math.max(0, caret - 2), caret)).pop();
    if (!char || !(identifier.test(char) || char === "." || char === ":" || char === ">")) return;
    const delta = source.length - previous.length;
    if (delta > char.length || previous.slice(0, caret - char.length) !== source.slice(0, caret - char.length) ||
        previous.slice(caret - delta) !== source.slice(caret)) return;
    this.trigger(cx, false);
  }

  remember(request, result, service) {
    if (this.edit.closed || this.owner.rich?.service !== service) return;
    this.cache = this.cache.filter(entry => entry.source !== request.source || entry.caret !== request.caret);
    this.cache.unshift({ ...request, result, service, time: Date.now() });
    this.cache.length = Math.min(this.cache.length, 4);
  }

  showCached(request, cx) {
    const { source, caret, lineStart } = request;
    for (const saved of this.cache) {
      if (saved.service !== this.owner.rich.service || Date.now() - saved.time > 15000 ||
          saved.lineStart !== lineStart || caret < saved.caret) continue;
      const delta = caret - saved.caret;
      if (source.length !== saved.source.length + delta) continue;
      if (delta ? (!/^[\p{L}\p{M}\p{N}_$]+$/u.test(source.slice(saved.caret, caret)) ||
          !source.startsWith(saved.source.slice(0, saved.caret)) ||
          !source.endsWith(saved.source.slice(saved.caret))) : source !== saved.source) continue;
      const items = delta ? saved.result.items.filter(item =>
        item.filterText.toLowerCase().includes(source.slice(lineStart + item.start, caret).toLowerCase())
      ).map(item => ({ ...item, end: item.end + delta })) : saved.result.items;
      request.retrigger = Boolean(delta && saved.result.isIncomplete);
      if (!items.length && request.retrigger) continue;
      this.items = items.length ? items : null;
      this.index = 0;
      this.notice = !items.length && request.manual ? "No completions here" : "";
      cx.notify();
      return !request.retrigger;
    }
    return false;
  }

  // If the caret rests at the end of a receiver, ask for its members during the pause.
  // A real keystroke can reuse the pending request or its completed result.
  observeCaret(cx) {
    const service = this.owner.rich?.service;
    if (!service || !this.owner.selected() || this.edit.closed) return;
    const source = this.owner.source, { start, end } = this.edit.state.selected_range();
    if (this.observed?.source === source && this.observed.caret === end && this.observed.start === start &&
        this.observed.service === service) return;
    this.warmTimer?.cancel();
    const observed = this.observed = { source, caret: end, start, service };
    if (start !== end || source.length > 250000 || !end ||
        !/[\p{L}\p{N}_$)\]]/u.test(source[end - 1]) || /[\p{L}\p{M}\p{N}_$.]/u.test(source[end] ?? "")) return;
    this.warmTimer = cx.timer.after(100, cx => {
      if (this.edit.closed || this.observed !== observed ||
          this.owner.rich?.service !== service || !this.owner.selected()) return;
      if (this.busy || this.prime) { this.observed = null; return; }
      const rich = this.owner.rich, row = rich.rowAt(end), lineStart = rich.lineStart(row);
      const request = { source: source.slice(0, end) + "." + source.slice(end), caret: end + 1, lineStart,
        pos: { line: row, character: end + 1 - lineStart } };
      if (this.cache.some(entry => entry.service === service && entry.caret === request.caret &&
          entry.source === request.source && Date.now() - entry.time < 15000)) return;
      const pending = this.prime = { ...request, service };
      pending.promise = complete(service, request.pos, request.source, { character: ".", predictedDot: end });
      cx.spawn(async () => {
        try { this.remember(request, await pending.promise, service); } catch { /* Regular input can retry. */ }
        finally { if (this.prime === pending) this.prime = null; }
      });
    });
  }

  trigger(cx, manual = true) {
    this.dismiss(cx);
    if (!this.enabled || this.edit.closed || !this.owner.selected()) return;
    const range = this.edit.state.selected_range();
    if (range.start !== range.end) return;
    const rich = this.owner.rich, row = rich.rowAt(range.start);
    const request = this.request = { source: this.owner.source, caret: range.start,
      lineStart: rich.lineStart(row), pos: { line: row, character: range.start - rich.lineStart(row) }, manual };
    rich.dismiss(cx);
    if (manual) { this.notice = "Finding completions…"; cx.notify(); }
    this.run(cx);
  }

  run(cx) {
    const request = this.request;
    if (!this.owner.languageReady || !this.current(request) || request.started) return;
    if (this.showCached(request, cx)) { request.started = true; return; }
    if (this.busy) return;
    request.started = true;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        if (this.owner.languageError) throw new Error(this.owner.languageError);
        const service = this.owner.rich.service, pending = this.prime;
        const result = pending?.service === service && pending.source === request.source && pending.caret === request.caret
          ? await pending.promise : await complete(service, request.pos, request.source, {
            character: request.manual ? null : request.source[request.caret - 1], retrigger: request.retrigger,
          });
        this.remember(request, result, service);
        if (!this.current(request)) return;
        const selected = this.index > 0 && this.items?.[this.index]?.label;
        const items = result.items;
        request.incomplete = result.isIncomplete;
        this.items = items.length ? items : null;
        this.index = selected ? Math.max(0, items.findIndex(item => item.label === selected)) : 0;
        this.notice = !items.length && request.manual ? "No completions here" : "";
        this.retryAfter = 0;
      } catch (error) {
        if (this.current(request)) {
          this.retryAfter = Date.now() + 10000;
          this.notice = request.manual ? String(error).replace(/^Error: /, "") : "";
        }
      } finally {
        this.busy = false;
        if (!this.edit.closed) {
          if (this.request === request && !this.items && !this.notice) this.request = null;
          else if (this.request !== request) this.run(cx);
          cx.notify();
        }
      }
    });
  }

  bindMenu(el) {
    el = el.key_context("FileCompletions");
    for (const key of menuKeys) {
      el = el.on_action("file_completion_" + key, (_event, cx) => this.key({ key, keystroke: key }, cx));
    }
    return el;
  }

  accept(index, cx) {
    const request = this.request, item = this.items?.[index];
    if (!item || !this.current(request)) { this.dismiss(cx); return; }
    this.dismiss(cx);
    const start = request.lineStart + item.start, end = request.lineStart + item.end;
    this.applied = request.source.slice(0, start) + item.text + request.source.slice(end);
    this.edit.state.set_selected_range({ start, end });
    this.edit.state.replace(item.text);
    this.edit.state.focus();
    cx.notify();
  }

  key(e, cx) {
    if (e.keystroke === "ctrl-space" && this.enabled) {
      this.trigger(cx);
    } else if (e.keystroke === "escape" && this.request) {
      this.dismiss(cx);
    } else if (this.items && this.current(this.request)) {
      if (e.keystroke === "up" || e.keystroke === "down") {
        this.index = (this.index + (e.key === "up" ? -1 : 1) + this.items.length) % this.items.length;
        cx.notify();
      } else if (e.keystroke === "tab" || e.keystroke === "enter") {
        this.accept(this.index, cx);
      } else return false;
    } else return false;
    cx.stop_propagation();
    return true;
  }

  // Native text view has no caret geometry. Anchor its menu inside the editor.
  popup(rich = null) {
    const items = this.items, font = settings(), colors = font.dark ? darkMenu : lightMenu;
    const rowHeight = rich?.rowHeight || Math.ceil(font.font_size * 1.62);
    const iconSize = Math.min(rowHeight, Math.round(font.font_size * 1.15));
    let count = 12, width = Math.round(font.font_size * 32), x = 4, top = 4;
    if (!rich && this.nativeSize) {
      width = Math.min(width, Math.max(1, this.nativeSize.width - 8));
      count = Math.max(1, Math.min(count, Math.floor((this.nativeSize.height - 8) / rowHeight)));
    }
    if (rich?.viewSize) {
      const { width: w, height: h } = rich.viewSize, { line } = this.request.pos;
      const scroll = rich.scroll.offset(), y = rich.rowTop(line) - scroll.y;
      width = Math.min(width, Math.max(1, w - 8));
      x = Math.max(2, Math.min(w - width - 2, rich.gutter + rich.cellsBefore(line, items[0].start) * rich.cell - scroll.x));
      const below = h - y - rich.rowHeight, above = y > below && below < Math.min(count, items.length) * rowHeight + 6;
      count = Math.max(1, Math.min(count, Math.floor(((above ? y : below) - 8) / rowHeight)));
      top = above ? Math.max(0, y - Math.min(count, items.length) * rowHeight - 5) : y + rich.rowHeight + 1;
    }
    const first = Math.max(0, Math.min(this.index - Math.floor(count / 2), items.length - count));
    return v_flex().id("file-completions").absolute().top(top).left(x).w(width).max_w_full().p(1)
      .bg(colors.background).border_1().border_color(colors.border).rounded(4).shadow_lg().overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        const dy = e.delta?.y;
        if (dy) { this.index = Math.max(0, Math.min(items.length - 1, this.index + (dy < 0 ? 1 : -1))); cx.notify(); }
        cx.stop_propagation();
      })
      .children(items.slice(first, first + count).map((item, offset) => {
        const i = first + offset;
        const selected = i === this.index, [icon, tint] = symbols[item.kind] ?? symbols.text;
        return h_flex().id("completion-" + i).h(rowHeight).px(3).gap(4).items_center().cursor_pointer()
          .accessibility_label(item.label + ", " + (item.kind || "text"))
          .when(selected, el => el.bg(colors.selected)).when(!selected, el => el.hover(s => s.bg(colors.hover)))
          .when(Boolean(item.detail), el => el.tooltip(item.detail))
          .child(svg("mods/files-code/assets/codicons/" + icon + ".svg").size(iconSize).flex_none()
            .text_color(selected ? "#FFFFFF" : colors[tint] ?? colors.text))
          .child(div().flex_1().min_w(0).truncate().font_family(font.font_family).text_size(font.font_size)
            .text_color(selected ? "#FFFFFF" : colors.text).child(item.label))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.accept(i, cx); });
      }));
  }
}
