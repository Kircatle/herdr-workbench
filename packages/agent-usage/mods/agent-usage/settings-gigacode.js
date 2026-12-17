import { div } from "gpui-kit";
import { h_flex, v_flex, InputState } from "gpui-base";
import { shared, setShared } from "herdr";
import { button, caption, input, row, section, segmented } from "./settings-ui.js";
import { GIGA_DEFAULTS, GIGA_PERIOD, GIGA_RATES, gigaName, gigaRates } from "./gigacode-prices.js";
import { RANGES } from "./reduce.js";

const money = n => "₽" + (Number.isInteger(n * 100) ? n.toFixed(2) : String(n));
const key = name => gigaName(name).toLowerCase();

export default class GigaSettings {
  edit(name, rate, cx) {
    const model = InputState.new({ value: name, placeholder: "Model ID from /stats" });
    const price = InputState.new({ value: rate == null ? "" : money(rate).slice(1), placeholder: "0.00" });
    this.editor = { name, model, price };
    model.on("submit", () => price.focus());
    price.on("submit", (_e, cx) => this.save(cx));
    (name ? price : model).focus();
    cx.notify();
  }

  done(cx) {
    this.editor = null;
    cx.notify();
  }

  // Store overrides only. Resetting a built-in follows future defaults.
  change(name, rate, cx) {
    const saved = Object.entries(shared(GIGA_RATES) ?? {}).filter(([id]) => key(id) !== key(name));
    const standard = GIGA_DEFAULTS.find(([id]) => id === name);
    if (rate != null && rate !== standard?.[1]) saved.push([name, rate]);
    setShared(GIGA_RATES, saved.length ? Object.fromEntries(saved) : null);
    this.done(cx);
  }

  save(cx) {
    const e = this.editor;
    if (!e) return;
    const name = gigaName(e.name || e.model.value());
    const value = e.price.value().trim().replace(/^₽\s*/, "").replace(",", ".");
    if (!name) e.error = "Enter the model ID shown in /stats.";
    else if (!e.name && Object.keys(gigaRates(shared(GIGA_RATES))).some(id => key(id) === key(name))) {
      e.error = "This model already has a price. Choose Edit in its row.";
    } else if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value))) {
      e.error = "Enter a price of zero or more in rubles per million tokens.";
    } else return this.change(name, Number(value), cx);
    cx.notify();
  }

  fields(t, id) {
    const e = this.editor;
    const fields = h_flex().w_full().flex_wrap().items_end().gap(8);
    if (!e.name) fields.child(v_flex().flex_1().min_w(150).gap(3).child(caption(t, "Model ID")).child(input(t, e.model)));
    fields.child(v_flex().w(116).gap(3).child(caption(t, "₽ per million")).child(input(t, e.price)))
      .child(button(t, id + "-save", "Save", cx => this.save(cx), null, true))
      .child(button(t, id + "-cancel", "Cancel", cx => this.done(cx)));
    const block = v_flex().gap(4).child(fields);
    if (e.error) block.child(caption(t, e.error, t.blocked));
    return block;
  }

  render(view, t) {
    const page = v_flex().w_full().gap(18).flex_none()
      .child(h_flex().child(button(t, "back-subscriptions", "Back to subscriptions", cx => {
        this.editor = null;
        view.back(cx);
      })));
    const period = RANGES.find(r => r.id === shared(GIGA_PERIOD))?.id ?? "week";
    const periods = section(t, "GigaCode in the Agent usage sidebar",
      "Choose the period for the sidebar and Simple mode. The dashboard keeps its own period. Calendar weeks start on Monday.");
    const choices = h_flex().flex_wrap().gap(6);
    for (const group of [RANGES.slice(0, 4), RANGES.slice(4)]) {
      choices.child(segmented(t, "giga-period", group.map(r => [r.id, r.label]), period,
        (id, cx) => { setShared(GIGA_PERIOD, id); cx.notify(); }));
    }
    page.child(periods.child(choices));

    const rates = gigaRates(shared(GIGA_RATES));
    const list = section(t, "Model prices",
      "Rubles per million uncached input and output tokens. Changes apply to all recorded usage. Models without a price still count toward token totals.",
      this.editor ? null : button(t, "giga-add", "Add model", cx => this.edit("", null, cx)));
    if (this.editor?.name === "") list.child(this.fields(t, "giga-add").p(12).rounded(8).bg(t.surface));
    const names = new Map(Object.keys(rates).map(name => [key(name), name]));
    for (const id of shared("agent-usage.limits")?.gigaModels ?? []) {
      if (!names.has(key(id))) names.set(key(id), gigaName(id));
    }
    let index = 0;
    for (const name of names.values()) {
      const id = "giga-price-" + index++;
      const rate = Object.hasOwn(rates, name) ? rates[name] : null;
      const standard = GIGA_DEFAULTS.find(([model]) => model === name);
      const detail = standard?.[2] ? "Also matches " + standard[2] : null;
      if (this.editor?.name === name) {
        list.child(row(t, name, detail, this.fields(t, id)));
        continue;
      }
      const actions = h_flex().gap(8).items_center().flex_wrap()
        .child(div().font_family("Geist Mono").text_color(rate == null ? t.muted : t.foreground)
          .child(rate == null ? "No price" : money(rate)));
      if (!this.editor) {
        actions.child(button(t, id, rate == null ? "Set price" : "Edit", cx => this.edit(name, rate, cx)));
        if (rate != null && rate !== standard?.[1]) actions.child(button(t, id + "-remove",
          standard ? "Reset" : "Remove", cx => this.change(name, null, cx)));
      }
      list.child(row(t, name, detail, actions));
    }
    return page.child(list);
  }
}
