import { appHome, exec } from "herdr";
import { webUrl } from "./hosts.js";

// Opening a large discussion should not start an unbounded number of jobs.
const automatic = 8;

// Use the Markdown editor's image validator and offline Mermaid renderer.
// Never interpret a PR author's paths as local or remote filesystem paths.
export function imageTarget(url, repo) {
  if (!url || /[\x00-\x1f\x7f\\]/.test(url)) return;
  if (/^data:image\/(?:png|gif|jpe?g|webp|svg\+xml);base64,/i.test(url))
    return url.length <= 64000 ? { data: url } : null;
  if (url.length > 8192) return;
  if (url.startsWith("//")) url = "https:" + url;
  if (url.startsWith("/")) {
    const origin = /^https?:\/\/[^/]+/i.exec(repo.profile.site)?.[0];
    if (!origin) return;
    url = (repo.profile.kind === "gitlab" && url.startsWith("/uploads/") ? webUrl(repo) : origin) + url;
  }
  const host = /^https?:\/\/([^/?#\s@]+)(?:[/?#]|$)/i.exec(url);
  if (host) return { url, host: host[1] };
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return;
  let path;
  try { path = decodeURIComponent(url.split(/[?#]/, 1)[0]).replace(/^(?:\.\/)+/, ""); }
  catch { return; }
  if (/[\x00-\x1f\x7f\\]|^[a-z]:/i.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) return;
  return { path };
}

async function previewHelper(...args) {
  try {
    const helper = appHome() + "/mods/markdown-editor/media.py";
    const result = await exec("python3", ["-IBS", helper, ...args], { timeout: 15000 });
    if (result.code === 0 && !result.truncated) return JSON.parse(result.stdout);
  } catch { /* Keep failed images local to the individual placeholder. */ }
}

export class ReviewMedia {
  constructor({ repo, pr, context }) {
    this.repo = repo;
    this.pr = pr;
    this.context = context;
    this.images = new Map();
    this.enabled = new Set();
    this.queue = [];
    this.workers = 0;
  }

  async folder() {
    if (this.closed) return;
    const name = await (this.opening ??= previewHelper("--open-review"));
    if (!this.closed && /^review-[a-z0-9_]{8}$/.test(name)) return name;
    if (!this.closed) this.opening = null;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.diagrams?.close();
    this.queue.length = 0;
    this.images.clear();
    const name = await this.opening;
    if (name) await previewHelper("--close-review", name);
  }

  update(blocks, dark, cx) {
    if (this.closed) return;
    if (this.dark === dark && this.blocks?.length === blocks.length &&
        blocks.every((block, i) => this.blocks[i] === block)) return;
    this.blocks = blocks;
    this.dark = dark;
    const diagrams = blocks.filter(b => b.diagram);
    if (diagrams.length && !this.diagrams) {
      const render = globalThis[Symbol.for("herdr.files-code.reviews")]?.renderMermaid;
      if (render) this.diagrams = globalThis[Symbol.for("herdr.files-code.markdown")]?.reviewDiagrams?.(async payload => {
        const review = await this.folder();
        if (review) return render({ ...payload, review });
      });
    }
    const sources = new Set(diagrams.map(b => b.source));
    for (const source of this.enabled) if (!sources.has(source)) this.enabled.delete(source);
    for (const source of sources) if (this.enabled.size < automatic) this.enabled.add(source);
    this.diagrams?.update(diagrams.filter(b => this.enabled.has(b.source)), null, dark, cx);
    const urls = new Set(blocks.filter(b => b.image).map(b => b.url));
    for (const url of this.images.keys()) if (!urls.has(url)) this.images.delete(url);
    this.queue = this.queue.filter(job => urls.has(job.url));
    let local = 0;
    for (const url of urls) {
      if (this.images.has(url)) {
        const { target } = this.images.get(url);
        if (target && !target.url) local++;
        continue;
      }
      const target = imageTarget(url, this.repo);
      const item = { url, target };
      this.images.set(url, item);
      if (!target) item.error = url ? "Unsupported image address" : "No image address provided";
      else if (target.path && (!this.repo.remote || !this.context?.cwd || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(this.pr.head?.sha))) {
        item.target = null;
        item.error = "No matching checkout for this image";
      } else if (!target.url && local++ < automatic) this.enqueue(item);
    }
    this.start(cx);
  }

  renderDiagram(source, cx) {
    if (this.closed) return;
    this.enabled.add(source);
    this.diagrams.update(this.blocks.filter(b => b.diagram && this.enabled.has(b.source)), null, this.dark, cx);
  }

  enqueue(item) {
    item.loading = true;
    item.error = null;
    this.queue.push(item);
  }

  load(item, cx) {
    if (this.closed || !item.target || item.loading || this.images.get(item.url) !== item) return;
    this.enqueue(item);
    this.start(cx);
  }

  start(cx) {
    while (!this.closed && this.workers < 2 && this.queue.length) {
      const batch = [this.queue.shift()], { target } = batch[0];
      // Web images run only on an explicit click, without account credentials.
      let args;
      if (target.url) args = ["--web", "", "", target.url];
      else if (target.data) args = ["--data", target.data];
      else {
        while (batch.length < 8 && this.queue[0]?.target.path) batch.push(this.queue.shift());
        args = ["--git", this.context.cwd, this.context.on || "", this.pr.head.sha, ...batch.map(x => x.target.path)];
      }
      this.workers++;
      cx.spawn(async cx => {
        const folder = await this.folder();
        const results = folder && await previewHelper("--review", folder, ...args);
        this.workers--;
        if (this.closed) return;
        batch.forEach((item, i) => {
          if (this.images.get(item.url) !== item) return;
          item.loading = false;
          const result = results?.[i];
          if (result?.path && result.width > 0 && result.height > 0) item.picture = result;
          else item.error = "Image unavailable";
        });
        this.start(cx);
        cx.notify();
      });
    }
  }
}
