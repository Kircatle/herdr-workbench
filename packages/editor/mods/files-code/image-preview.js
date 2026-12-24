import { div, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { appHome, exec, settings } from "herdr";
import { withInput } from "./input.js";

export const isRaster = path => /\.(?:png|jpe?g|jfif|gif|webp)$/i.test(path);
const darkBackground = "#454851", lightBackground = "#ffffff";
let nextId = 0;

async function load(path, on) {
  const args = ["-IBS", appHome() + "/mods/markdown-editor/media.py", "--preview", path, on || ""];
  const result = await exec("python3", args, { timeout: 12000 });
  if (result.code !== 0) throw new Error("Image unavailable");
  return JSON.parse(result.stdout);
}

function button(t, id, label, hint, click, active = false) {
  return h_flex().id("picture-" + id).h(24).min_w(24).px(5).flex_none().rounded(4)
    .items_center().justify_center().text_size(12).cursor_pointer()
    .text_color(active ? t.accent : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .accessibility_label(hint).tooltip(hint).on_click((_e, cx) => click(cx)).child(label);
}

function describe({ path, width, height, bytes }) {
  const format = path.split(".").pop().toUpperCase();
  const size = bytes < 1024 ? bytes + " B" : bytes < 1048576
    ? Math.ceil(bytes / 1024) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
  return format + "   " + Number(width.toFixed(2)) + " × " + Number(height.toFixed(2)) + "   ·   " + size;
}

export class ImagePreview {
  constructor(path, on, source, cx, options) {
    this.id = "picture-" + ++nextId;
    this.path = path;
    this.on = on;
    this.source = source;
    this.zoom = options?.zoom;
    this.light = options?.light;
    this.load(cx);
  }

  release() { this.closed = true; }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        // Use the editor snapshot even for an SSH tab. No second download,
        // and a draft or an unsaved edit renders exactly as it appears in Source.
        this.item = this.source == null ? await load(this.path, this.on)
          : await withInput(this.source, file => load(file, null));
      } catch {
        this.item = { error: "Cannot load image · Check Python 3 and the project connection" };
      }
      this.loading = false;
      if (!this.closed) cx.notify();
    });
  }

  scale() {
    if (this.zoom) return this.zoom;
    const { width, height, path } = this.item;
    // Small bitmaps keep their natural size. Vector icons can fill the pane.
    const limit = path.endsWith(".svg") ? Infinity : 1;
    return Math.min(limit, Math.max(1, this.width - 40) / width, Math.max(1, this.height - 40) / height);
  }

  zoomTo(scale, cx) {
    this.zoom = scale == null ? null : Math.max(0.01, Math.min(scale,
      Math.max(16, 4096 / Math.max(this.item.width, this.item.height))));
    cx.notify();
  }

  toolbar(t) {
    const bar = h_flex().flex_1().min_w(0).gap(4).items_center();
    if (!this.item?.path || !this.width) return bar;
    const scale = this.scale(), label = describe(this.item);
    const light = this.light ?? !settings().dark;
    return bar.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).tooltip(label).child(label))
      .child(button(t, "minus", "−", "Zoom out", cx => this.zoomTo(scale / 1.25, cx)))
      .child(button(t, "actual", Math.round(scale * 100) + "%", "Actual size (100%)", cx => this.zoomTo(1, cx)))
      .child(button(t, "plus", "+", "Zoom in", cx => this.zoomTo(scale * 1.25, cx)))
      .child(button(t, "fit", "Fit", "Fit to window", cx => this.zoomTo(null, cx), !this.zoom))
      .child(button(t, "background", div().size(14).rounded(3).border_1().border_color(t.input)
        .bg(light ? darkBackground : lightBackground), light ? "Use a dark background" : "Use a light background",
        cx => { this.light = !light; cx.notify(); }))
      .when(this.source == null, row => row.child(button(t, "reload", "↻", "Reload image", cx => this.load(cx))));
  }

  render(t) {
    const frame = v_flex().id(this.id).flex_1().min_h(0).relative().overflow_hidden()
      .on_size_change((size, cx) => {
        const z = settings().zoom || 1;
        this.width = size.width / z;
        this.height = size.height / z;
        cx.notify();
      });
    if (!this.item?.path) {
      return frame.items_center().justify_center().gap(8).text_color(t.muted)
        .child(this.loading ? "Loading image…" : this.item.error)
        .when(!this.loading, el => el.child(button(t, "retry", "Retry", "Retry preview", cx => {
          this.load(cx);
          cx.notify();
        }, true)));
    }
    if (!this.width || !this.height) return frame;
    const scale = this.scale();
    const w = Math.max(1, this.item.width * scale), h = Math.max(1, this.item.height * scale);
    return frame
      .child(div().id("picture-scroll").size_full().overflow_scroll()
        .on_pinch((e, cx) => {
          cx.stop_propagation();
          if (e.delta) this.zoomTo(this.scale() * (1 + e.delta), cx);
        })
        .child(h_flex().flex_none().w(Math.max(w + 32, this.width)).h(Math.max(h + 32, this.height))
          .items_center().justify_center()
          .child(div().w(w).h(h).flex_none().bg((this.light ?? !settings().dark) ? lightBackground : darkBackground)
            .child(image(this.item.path).w(w).h(h)))))
      .child(Scrollbar.new("picture-scroll").absolute().inset_0());
  }
}
