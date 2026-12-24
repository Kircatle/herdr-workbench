import { appHome, exec } from "herdr";

// Keep only the location and dimensions of validated copies. GPUI caches
// pixels by content hash, so a changed file will get a different image path.
const recent = new Map();
const isFile = url => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url.trim());

export class Media {
  constructor(path, on) {
    this.path = path;
    this.on = on;
    this.folder = path?.replace(/[^\\/]*$/, "");
    this.items = new Map();
    this.queue = [];
    this.workers = 0;
  }

  get(url) { return this.items.get(url); }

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
    const key = isFile(url) ? JSON.stringify([this.on, this.folder, url]) : null;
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

  start(cx) {
    while (!this.closed && this.workers < 2 && this.queue.length) {
      const batch = [this.queue.shift()];
      // Bound both argv and the time until the first group can be painted.
      let length = batch[0].url.length;
      const limit = this.on ? 4 : 12;
      while (batch[0].key && this.queue[0]?.key && batch.length < limit &&
             length + this.queue[0].url.length < 24000) {
        length += this.queue[0].url.length;
        batch.push(this.queue.shift());
      }
      this.workers++;
      cx.spawn(async cx => {
        let results;
        try {
          const args = ["-IBS", appHome() + "/mods/markdown-editor/media.py",
            batch[0].key ? "--files" : "--web", this.path, this.on || "", ...batch.map(job => job.url)];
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
