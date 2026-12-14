// Git paths in porcelain -z are relative to the worktree, even for a tree opened in a subfolder.
export const pathKey = path => /^[A-Za-z]:|^\\\\/.test(path) ? path.replace(/\\/g, "/") : path;

export class GitTree {
  constructor() {
    this.files = new Map();
    this.targetFiles = new Map();
    this.folders = new Set();
    this.deleted = new Map();
  }

  addStatus(output, prefix, mount, limit = Infinity, root = "") {
    for (const entry of output.split("\0")) {
      if (!entry) continue;
      const xy = entry.slice(0, 2), name = entry.slice(3);
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const mark = conflict ? "U" : xy.includes("D") ? "D" : xy === "??" || xy.includes("A") ? "A" : "M";
      // A staged removal followed by a new file of the same name has two records.
      if (root) {
        const target = pathKey(root).replace(/\/$/, "") + "/" + name;
        if (this.targetFiles.has(target)) this.targetFiles.set(target, "M");
        else if (this.targetFiles.size < limit) this.targetFiles.set(target, mark);
      }
      if (!name.startsWith(prefix) || name === prefix) continue;
      const path = (mount ? mount + "/" : "") + name.slice(prefix.length);
      if (this.files.size >= limit && !this.files.has(path)) { this.limited = true; continue; }
      this.files.set(path, this.files.has(path) ? "M" : mark);
    }
  }

  indexFolders() {
    for (const [path, mark] of this.files) {
      let child = path;
      for (;;) {
        const slash = child.lastIndexOf("/"), parent = slash < 0 ? "" : child.slice(0, slash);
        if (mark === "D" || mark === "U") {
          if (!this.deleted.has(parent)) this.deleted.set(parent, new Map());
          const name = child.slice(slash + 1);
          this.deleted.get(parent).set(name, { name, dir: child !== path, ghost: true });
        }
        if (!parent) break;
        this.folders.add(parent);
        child = parent;
      }
    }
  }

  children(path, existing) {
    const missing = this.deleted.get(path);
    if (!missing) return existing;
    const names = new Set(existing.map(entry => entry.name));
    const extra = [...missing.values()].filter(entry => !names.has(entry.name));
    return extra.length ? existing.concat(extra).sort(byName) : existing;
  }
}

export function byName(a, b) {
  return Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name);
}
