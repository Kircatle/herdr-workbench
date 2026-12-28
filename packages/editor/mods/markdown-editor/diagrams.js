import { createHash } from "crypto";
import { appHome, readTextFile } from "herdr";

// Keep only metadata, shared by tabs. The key must match mermaid.cjs so a
// page can also open an existing SVG without starting the renderer.
const recent = new Map();
const keyFor = (source, dark) => createHash("sha256").update("13.0.0:1:" + dark + ":" + source).digest("hex");

async function cached(key) {
  const path = "cache/markdown-editor/mermaid/" + key + ".svg";
  try {
    const svg = await readTextFile(appHome() + "/" + path);
    const size = svg && /^<svg width="(\d+)" height="(\d+)"/.exec(svg);
    if (size) return { path, width: Number(size[1]), height: Number(size[2]) };
  } catch { /* Large SVGs and cache misses go through the helper. */ }
}

export class Diagrams {
  constructor(render, file, temporary = false) {
    this.render = render;
    this.file = file;
    this.temporary = temporary;
    this.items = new Map();
  }

  close() {
    this.closed = true;
    this.idle?.cancel();
    this.items.clear();
  }

  update(blocks, editing, dark, cx) {
    if (this.closed || (this.blocks === blocks && this.editing === editing && this.dark === dark)) return;
    this.idle?.cancel();
    if (dark !== this.dark) this.items.clear();
    this.blocks = blocks;
    this.editing = editing;
    this.dark = dark;
    const needed = new Set(), queue = new Map();
    for (const { diagram, start } of blocks) {
      if (!diagram || start !== diagram.start) continue;
      const source = diagram.text;
      needed.add(source);
      if (this.items.has(source) || queue.has(source)) continue;
      if (!source.trim()) this.items.set(source, { error: "Empty diagram" });
      else if (source.length > 50000) this.items.set(source, { error: "Diagram exceeds 50,000 characters" });
      else {
        const key = keyFor(source, dark);
        const item = !this.temporary && recent.get(key);
        if (item) this.items.set(source, item);
        else if (diagram !== editing) queue.set(source, { source, key, at: diagram.at });
      }
    }
    for (const source of this.items.keys()) if (!needed.has(source)) this.items.delete(source);
    this.needed = needed;
    this.queue = [...queue.values()];
    // Prepare the changed diagram during a typing pause. Leaving the code
    // earlier starts the same request immediately, without waiting for a timer.
    if (editing && !this.items.has(editing.text) && !queue.has(editing.text)) {
      this.idle = cx.timer.after(350, cx => {
        if (this.closed || this.editing !== editing || this.items.has(editing.text)) return;
        this.queue.push({ source: editing.text, key: keyFor(editing.text, dark), at: editing.at });
        this.start(cx);
      });
    }
    this.start(cx);
  }

  accept(job, result, dark) {
    if (this.closed || dark !== this.dark || !this.needed.has(job.source)) return;
    if (!this.temporary && result?.path) {
      recent.set(job.key, result);
      if (recent.size > 128) recent.delete(recent.keys().next().value);
    }
    this.items.set(job.source, result || { error: "Mermaid preview unavailable · Check Node.js 20+" });
  }

  start(cx) {
    if (this.busy || !this.queue.length || this.closed) return;
    const batch = this.queue.splice(0, 8), dark = this.dark;
    this.busy = true;
    cx.spawn(async cx => {
      const hits = this.temporary ? batch.map(() => null) : await Promise.all(batch.map(job => cached(job.key)));
      if (this.closed) return;
      const missing = [];
      if (dark === this.dark) {
        batch.forEach((job, i) => {
          if (hits[i]) this.accept(job, hits[i], dark);
          else if (this.needed.has(job.source)) missing.push(job);
        });
        if (hits.some(Boolean)) cx.notify();
      }
      if (missing.length) {
        let results;
        try {
          const sources = missing.map(job => job.source);
          const local = this.file && !this.file.on && !this.file.dirty && this.file.path;
          const ranges = missing.map(({ at, source, key }) => [at, source.length, key]);
          results = await this.render({ sources, dark }, local, ranges);
        } catch { /* Keep the source editable if the helper is unavailable. */ }
        if (this.closed) return;
        missing.forEach((job, i) => this.accept(job, results?.[i], dark));
        if (dark === this.dark) cx.notify();
      }
      this.busy = false;
      this.queue = this.queue.filter(job => !this.items.has(job.source));
      this.start(cx);
    });
  }
}
