import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, TextView } from "gpui-base";
import { settings } from "herdr";
import { compare, docPatch, blockComment } from "./diff.js";

const reason = error => String(error.message ?? error).slice(0, 300);

export class DiffView {
  constructor(reader) {
    this.reader = reader;
    this.root = reader.data.root;
    this.on = reader.machine;
    this.base = InputState.new({ placeholder: "Branch or commit SHA", value: reader.diffBase ?? "HEAD^" });
    this.base.on("submit", (_event, cx) => this.refresh(cx));
  }

  close() {
    this.request = this.loading = null;
    this.base.release();
  }

  refresh(cx, ref = this.base.value().trim()) {
    if (!ref) { this.base.focus(); return; }
    this.base.set_value(ref);
    this.base.blur();
    this.reader.handle?.focus();
    this.reader.diffBase = ref;
    const request = this.request = {};
    this.loading = this.patch = this.comparison = this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await compare(this.root, this.on, ref);
        if (this.request !== request) return;
        this.branches = result.branches;
        this.commits = result.commits;
        if (result.error) this.error = result.error;
        else {
          this.comparison = result;
          this.select(cx);
        }
      } catch (e) {
        if (this.request === request) this.error = reason(e);
      } finally {
        if (this.request === request) { this.request = null; cx.notify(); }
      }
    });
  }

  select(cx) {
    const doc = this.reader.currentDoc(), comparison = this.comparison;
    const path = doc?.path.slice(this.root.length + 1);
    if (path === this.path && (this.patch || this.loading)) return;
    this.path = path;
    this.loading = this.patch = this.patchError = null;
    this.page = 0;
    if (!path || !comparison) return;
    const loading = this.loading = {};
    cx.spawn(async cx => {
      try {
        const patch = await docPatch(this.root, this.on, comparison, path);
        if (this.loading === loading) this.patch = patch;
      } catch (e) {
        if (this.loading === loading) this.patchError = reason(e);
      } finally {
        if (this.loading === loading) { this.loading = null; cx.notify(); }
      }
    });
  }

  picker(t, kind, label, icon, options) {
    const id = "os-diff-" + kind;
    return this.reader.dropdown(t, {
      id, open: this.menu === kind,
      onOpen: value => { this.menu = value ? kind : null; },
      options: this.menu !== kind ? [] : options.map(({ key, label, date }) => ({ key, label, date,
        chosen: key === this.reader.diffBase, pick: cx => this.refresh(cx, key) })),
      trigger: h_flex().id(id + "-trigger").h(28).flex_none().gap(5).px(7).rounded(5)
        .items_center().cursor_pointer().hover(s => s.bg(t.hover)).text_color(t.muted).text_size(12)
        .child(svg("mods/workspace-chrome/" + icon + ".svg").size(14))
        .child(label).child(svg("mods/workspace-chrome/chevron-down.svg").size(11)),
    });
  }

  controls(t) {
    return h_flex().flex_none().flex_wrap().gap(6).items_center()
      .when(Boolean(this.branches?.length), el => el.child(this.picker(t, "branches", "Branches", "git-branch",
        this.branches.map(name => ({ key: name, label: name })))))
      .when(Boolean(this.commits?.length), el => el.child(this.picker(t, "commits", "Commits", "clock",
        this.commits.map(c => ({ key: c.id, label: c.title || c.id, date: c.id.slice(0, 8) })))))
      .child(Input.new(this.base).flex_1().min_w(135).h(30).px(9).rounded(6).border_1().border_color(t.input)
        .text_size(12.5).text_color(t.foreground))
      .child(div().text_size(12).text_color(t.muted).child("→  HEAD"))
      .child(this.reader.button(t, "os-diff-compare", "Compare", true, cx => this.refresh(cx)));
  }

  block(t, b, key, dark) {
    const { reader: r, comparison, path } = this;
    const add = b.sign === "+", remove = b.sign === "-";
    const color = add ? t.ansi2 : t.ansi1;
    const bg = dark ? (add ? "#56c77919" : "#f851491c") : (add ? "#e7f7ed" : "#ffefee");
    const marker = dark ? (add ? "#56c77965" : "#f8514965") : (add ? "#abebbb" : "#ffbfb9");
    const md = TextView.markdown(key + "-text", b.body).raw_html(false).scrollable(false).selectable(true)
      .text_size(b.level <= 3 ? 16 : 14).text_color(t.foreground).w_full();
    if (b.highlight) md.highlight_range(b.highlight[0], b.highlight[1], marker);
    const ask = () => {
      if (r.asking || r.diff !== this || this.comparison !== comparison || this.path !== path) return;
      r.compose(blockComment(path, comparison, b));
    };
    return r.hoverable(h_flex().id(key).items_start().w_full().gap(8).px(8).py(6).rounded(5), key)
      .when(Boolean(b.sign), el => el.bg(bg).border_l_2().border_color(color))
      .child(div().w(12).flex_none().text_size(14).font_semibold().text_color(color)
        .child(remove ? "−" : b.sign ?? ""))
      .when(Boolean(b.label), el => el.child(div().flex_none().pt(2).w(b.label.length > 1 ? 48 : 14)
        .font_medium().text_size(b.label.length > 1 ? 11.5 : 14)
        .text_color(b.label === "WHEN" ? t.accent : b.label === "THEN" || b.label === "✓" ? t.ansi2 : t.muted)
        .child(b.label)))
      .child(div().flex_1().min_w(0).when(Boolean(b.level), el => el.font_semibold()).child(md))
      .child(r.askIcon(t, key, ask));
  }

  card(t, group, id, dark) {
    const block = (b, key) => this.block(t, b, id + "-" + key, dark);
    return v_flex().w_full().gap(6).p(10).rounded(9).border_1().border_color(t.border).bg(t.raised)
      .when(Boolean(group.title), el => el.child(block(group.title, "title")))
      .children(group.sections.map((section, i) => v_flex().gap(3)
        .when(Boolean(section.title), el => el.p(6).rounded(7).bg(t.background)
          .child(block(section.title, "scenario-" + i)))
        .children(section.blocks.map((b, n) => block(b, i + "-" + n)))));
  }

  render(t) {
    const r = this.reader, c = this.comparison, patch = this.patch;
    const top = v_flex().flex_1().min_h(0).min_w(0).gap(10).child(this.controls(t));
    if (!patch) return top.child(r.note(t, this.error || this.patchError || "Comparing this document…"));
    const from = c.base.startsWith(r.diffBase) ? c.base.slice(0, 8) : r.diffBase + " · " + c.base.slice(0, 8);
    const id = "os-review-" + c.base + c.head + this.path;
    const dark = settings().dark;
    const size = 20, start = this.page * size, count = patch.cards.length;
    return top.child(h_flex().flex_none().gap(8).items_center().text_color(t.muted).text_size(12)
      .child(div().flex_1().min_w(0).truncate().tooltip(c.base + " → " + c.head)
        .child(`${from}  →  HEAD · ${c.head.slice(0, 8)}`))
      .when(count > 0, el => el
        .child(div().id("os-diff-plus").tooltip("Added blocks").text_color(t.ansi2).child("+" + patch.plus))
        .child(div().id("os-diff-minus").tooltip("Removed blocks").text_color(t.ansi1).child("−" + patch.minus)))
      .when(count > size, el => el
        .child(r.button(t, "os-prev-page", "‹", false, () => this.page--, !this.page))
        .child(`${this.page + 1} / ${Math.ceil(count / size)}`)
        .child(r.button(t, "os-next-page", "›", false, () => this.page++, start + size >= count))))
      .child(!count ? r.note(t, patch.note)
        : v_flex().id(id + "-page-" + this.page).flex_1().min_h(0).items_center().overflow_y_scrollbar().pr(6)
          .child(v_flex().w_full().max_w(r.readWidth).gap(10).pb(10)
            .children(patch.cards.slice(start, start + size).map((g, i) => this.card(t, g, id + "-" + (start + i), dark)))));
  }
}
