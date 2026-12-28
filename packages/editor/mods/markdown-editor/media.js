import { appHome, exec } from "herdr";
import { linkTarget } from "./document.js";

// Keep only the location and dimensions of validated copies. GPUI caches
// pixels by content hash, so a changed file will get a different image path.
const recent = new Map();
const isFile = url => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url.trim());

export class Media {
  constructor(path, on, git) {
    this.path = path;
    this.on = on;
    this.git = git;
    this.folder = path?.replace(/[^\\/]*$/, "");
    this.items = new Map();
    this.queue = [];
    this.workers = 0;
  }

  get(url) { return this.items.get(url); }

  needsClick(url) { return !isFile(url) && !this.get(url); }

  close() {
    this.closed = true;
    this.delay?.cancel();
  }

  update(blocks, cx) {
    if (!this.path || this.closed) return;
    // Start on open. Only defer rescans while someone types an image path.
    if (!this.started) {
      this.started = true;
      return this.scan(blocks, cx);
    }
    this.delay?.cancel();
    this.delay = cx.timer.after(150, cx => {
      if (this.scan(blocks, cx)) cx.notify();
    });
  }

  scan(blocks, cx) {
    if (this.closed) return;
    const urls = new Set();
    const collect = run => {
      for (const part of run.runs || []) if (part.url) urls.add(part.url);
    };
    for (const block of blocks) {
      if (block.rows) for (const row of block.rows) row.cells.forEach(collect);
      else collect(block.label || block);
    }
    for (const url of this.items.keys()) if (!urls.has(url)) this.items.delete(url);
    this.queue = this.queue.filter(job => urls.has(job.url));
    let added = false;
    for (const url of urls) {
      // Never request a network resource just because a document contains it.
      if (isFile(url) && !this.get(url)) {
        this.enqueue(url);
        added = true;
      }
    }
    this.start(cx);
    return added;
  }

  enqueue(url) {
    const key = isFile(url) ? JSON.stringify([this.on, this.folder, url, this.git?.revision]) : null;
    // Paint the last copy immediately, then check the source in the background.
    const item = recent.has(key) ? { ...recent.get(key) } : { loading: true };
    this.items.set(url, item);
    this.queue.push({ url, key, item });
  }

  load(url, cx) {
    if (this.closed || this.get(url)?.loading) return;
    this.enqueue(url);
    cx.notify();
    this.start(cx);
  }

  refresh(cx) {
    if (this.closed || this.workers) return;
    for (const url of this.items.keys()) if (isFile(url)) this.enqueue(url);
    this.start(cx);
  }

  imageArgs(batch) {
    const urls = batch.map(job => job.url);
    if (!batch[0].key) return ["--web", this.path, this.on || "", ...urls];
    if (!this.git) return ["--files", this.path, this.on || "", ...urls];
    // Diffs must never read a working copy for an old or missing blob.
    const { root, revision } = this.git;
    const paths = urls.map(url => {
      const path = linkTarget(url, this.path)?.path;
      return path?.startsWith(root + "/") ? path.slice(root.length + 1) : "";
    });
    return ["--git", root, this.on || "", revision, ...paths];
  }

  start(cx) {
    while (!this.closed && this.workers < 2 && this.queue.length) {
      const batch = [this.queue.shift()];
      // Bound both argv and the time until the first group can be painted.
      let length = batch[0].url.length;
      const limit = this.on ? 4 : this.git ? 8 : 12;
      while (batch[0].key && this.queue[0]?.key && batch.length < limit &&
             length + this.queue[0].url.length < 24000) {
        length += this.queue[0].url.length;
        batch.push(this.queue.shift());
      }
      this.workers++;
      cx.spawn(async cx => {
        let results;
        try {
          const args = ["-IBS", appHome() + "/mods/markdown-editor/media.py", ...this.imageArgs(batch)];
          const result = await exec("python3", args, { timeout: 12000 });
          if (result.code === 0) results = JSON.parse(result.stdout);
        } catch { /* Offer Retry for failed reads. */ }
        this.workers--;
        if (this.closed) return;
        let changed = false;
        batch.forEach(({ url, key, item }, i) => {
          if (this.get(url) !== item) return;
          const next = results?.[i];
          if (key) {
            recent.delete(key);
            if (next) recent.set(key, next);
            if (recent.size > 256) recent.delete(recent.keys().next().value);
          }
          this.items.set(url, next || { error: "Image unavailable" });
          if (!next || next.path !== item.path) changed = true;
        });
        if (changed) cx.notify();
        this.start(cx);
      });
    }
  }
}
