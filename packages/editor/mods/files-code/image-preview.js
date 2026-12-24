import { div, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { appHome, exec, readTextFile, settings } from "herdr";
import { createHash } from "crypto";
import { editorText } from "./edit.js";
import { withInput } from "./input.js";

export const isRaster = path => /\.(?:png|jpe?g|jfif|gif|webp)$/i.test(path);
const darkBackground = "#454851", lightBackground = "#ffffff";
let nextId = 0;
let lastViewport;

// GPUI owns the pixels. Keep just the validated path and dimensions across
// preview tab replacements. A buffer is identified by its exact contents.
const recent = new Map();
const digestOf = text => createHash("sha256").update(text).digest("hex");
const imageKey = (path, on, digest) => digest ?? JSON.stringify([on || null, path]);
let pressed;

async function load(path, on, digest) {
  const args = ["-IBS", appHome() + "/mods/markdown-editor/media.py", "--preview", path, on || ""];
  if (digest) args.push(digest);
  const result = await exec("python3", args, { timeout: 12000 });
  if (result.code !== 0) throw new Error("Image unavailable");
  return JSON.parse(result.stdout);
}

// Use the interval between mouse down and click for a cold local read.
// A drag or a long press must not leave a reusable file snapshot behind.
export function primeImage(path, cx) {
  const job = pressed = { path, digest: null, until: Date.now() + 500 };
  job.task = cx.spawn(async () => {
    try {
      if (!isRaster(path)) {
        const raw = await readTextFile(path);
        if (raw == null || raw.includes("\0")) return;
        job.digest = digestOf(editorText(raw));
      }
      if (pressed !== job || recent.has(imageKey(path, null, job.digest))) return;
      job.item = await load(path, null, job.digest);
    } catch { /* A real open still has its ordinary read and error handling. */ }
  });
}

async function prepare(view, cx) {
  const job = pressed;
  if (job && !view.on && job.path === view.path && (view.fromDisk || view.source == null)) {
    pressed = null;
    // The tree and the tab have independent task lifetimes. Never wait on a
    // promise belonging to a tree that may have been closed or reloaded.
    while (!job.task.is_done() && Date.now() < job.until && !view.closed) await cx.sleep(5);
    if (job.item?.path && job.digest === view.digest && Date.now() < job.until) return job.item;
  }
  if (view.closed) return;
  if (view.source == null) return load(view.path, view.on);
  // Skip staging and cleaning a temporary file on a normal local open.
  // If the disk changed since the editor read it, render its snapshot.
  if (view.fromDisk) {
    const item = await load(view.path, null, view.digest);
    if (!item.changed || view.closed) return item;
  }
  return withInput(view.source, file => load(file, null));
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
    this.fromDisk = source != null && !on && options?.fromDisk;
    this.digest = source == null ? null : digestOf(source);
    this.key = imageKey(path, on, this.digest);
    this.item = recent.get(this.key);
    // A replacement usually occupies the same pane. Correct the estimate
    // after layout if this copy actually opened in a different split.
    this.width = lastViewport?.width;
    this.height = lastViewport?.height;
    this.zoom = options?.zoom;
    this.light = options?.light;
    this.load(cx);
  }

  release() { this.closed = true; }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      const previous = this.item;
      try {
        // An exact SVG hit needs no helper. For path hits, show the previous
        // image immediately while we recheck the original on its machine.
        if (this.digest && previous?.path) {
          // The profile may live outside the home readable by fs/promises.
          const cached = await readTextFile(appHome() + "/" + previous.path).catch(() => null);
          if (cached || this.closed) return;
        }
        this.item = await prepare(this, cx);
      } catch {
        this.item = { error: "Cannot load image · Check Python 3 and the project connection" };
      } finally {
        this.loading = false;
      }
      if (this.closed) return;
      recent.delete(this.key);
      if (this.item.path) recent.set(this.key, this.item);
      if (recent.size > 128) recent.delete(recent.keys().next().value);
      if (this.digest || !this.item.path || this.item.path !== previous?.path || this.item.bytes !== previous?.bytes) cx.notify();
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
        const width = size.width / z, height = size.height / z;
        if (!width || !height || (width === this.width && height === this.height)) return;
        lastViewport = { width, height };
        this.width = width;
        this.height = height;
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
