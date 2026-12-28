import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

// GPUI's nested scroll areas can both move on one diagonal wheel event.
// Leave Y to the native viewport and move only the code column on X.
export class DiffScroll {
  width = 0;
  content = 0;
  offset = 0;

  get limit() { return this.width ? Math.max(0, this.content - this.width) : 0; }

  measure(key, width, cx) {
    if (this[key] === width) return;
    this[key] = width;
    this.offset = Math.min(this.offset, this.limit);
    this.drag = null;
    cx.notify();
  }

  move(offset, cx) {
    const next = Math.max(0, Math.min(offset, this.limit));
    if (next === this.offset) return;
    this.offset = next;
    cx.notify();
  }

  wheel(e, cx, zoom, now = Date.now()) {
    const { x, y } = e.delta;
    const phase = e.touch_phase;
    if (!this.limit || phase === "ended" || phase === "cancelled") {
      this.gesture = null;
      return;
    }
    let dx = x;
    if (e.modifiers.shift || e.delta_lines) {
      this.gesture = null;
      if (e.modifiers.shift) dx = x || y;
      else if (Math.abs(x) <= 1.5 * Math.abs(y)) return;
    } else {
      // macOS may send only moves. Wait for a few pixels of intent, then
      // ignore sideways noise even in the inertial tail of a vertical swipe.
      if (!this.gesture || phase === "started" || now - this.gesture.at > 200)
        this.gesture = { x: 0, y: 0 };
      const g = this.gesture;
      g.at = now;
      if (!g.axis) {
        g.x += x;
        g.y += Math.abs(y);
        if (Math.max(Math.abs(g.x), g.y) < 6) return;
        g.axis = Math.abs(g.x) > 1.5 * g.y ? "x" : "y";
        dx = g.x;
      }
      // A fresh vertical swipe can interrupt horizontal inertia without
      // sending a new "started" phase. Give it back to the native scroller.
      if (Math.abs(y) >= 6 && Math.abs(y) > 1.5 * Math.abs(x)) g.axis = "y";
      if (g.axis === "y") return;
    }
    cx.stop_propagation();
    this.move(this.offset - dx / zoom, cx);
  }

  viewport(id, code, zoom) {
    return h_flex().id(id).min_w(0).flex_1().overflow_hidden()
      .on_size_change((size, cx) => this.measure("width", size.width / zoom, cx))
      .on_scroll_wheel((e, cx) => this.wheel(e, cx, zoom))
      .child(code.id(id + "-content").relative().left(-this.offset)
        .on_size_change((size, cx) => this.measure("content", size.width / zoom, cx)));
  }

  bar(id, left, zoom, t) {
    const thumb = Math.max(Math.min(36, this.width / 2), this.width * this.width / this.content);
    const scale = this.limit / (this.width - thumb);
    const start = this.offset / scale;
    return div().id(id + "-bar").absolute().bottom(0).left(left).right(0).h(14).cursor_pointer()
      .on_mouse_down("left", (e, cx) => {
        const x = e.local_position.x / zoom;
        if (x < start || x > start + thumb) this.move((x - thumb / 2) * scale, cx);
        this.drag = { x: e.position.x, offset: this.offset };
        cx.stop_propagation();
      })
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.drag = null;
        if (this.drag) this.move(this.drag.offset + (e.position.x - this.drag.x) * scale / zoom, cx);
      })
      .on_window_mouse_up("left", () => { this.drag = null; })
      .child(div().absolute().left(start).top(4).h(6).w(thumb).rounded(3).bg(t.dim));
  }
}
