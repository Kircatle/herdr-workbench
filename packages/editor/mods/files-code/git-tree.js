// Git paths in porcelain -z are relative to the worktree, even for a tree opened in a subfolder.
export const pathKey = path => /^[A-Za-z]:|^\\\\/.test(path) ? path.replace(/\\/g, "/") : path;

// Pick the same color for a mixed folder regardless of Git's path order.
const priority = { "●": 1, M: 2, A: 3, U: 4, D: 5, "!": 6 };
export function strongerMark(a, b) {
  return (priority[b] ?? 0) > (priority[a] ?? 0) ? b : a;
}

export class GitTree {
  constructor() {
    this.files = new Map();
    this.targetFiles = new Map();
    this.folders = new Map();
    this.ignored = new Set();
    this.deleted = new Map();
    this.checkouts = new Map();
    this.changes = new Map();
  }

  addStatus(output, prefix, mount, limit = Infinity, root = "") {
    const base = mount ? mount + "/" : "";
    if (root) this.checkouts.set(mount, { root, prefix });
    for (const entry of output.split("\0")) {
      if (!entry) continue;
      const xy = entry.slice(0, 2), name = entry.slice(3);
      const path = name.startsWith(prefix) && name !== prefix ? base + name.slice(prefix.length).replace(/\/$/, "") : null;
      if (xy === "!!") {
        // --ignored=matching can return a single directory for an entire subtree.
        if (name.endsWith("/") && prefix.startsWith(name)) this.ignored.add(mount);
        else if (path && this.ignored.size < limit) this.ignored.add(path);
        continue;
      }
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const mark = conflict ? "!" : xy.includes("D") ? "D" : xy === "??" ? "U" : xy.includes("A") ? "A" : "M";
      // A staged removal followed by a new file of the same name has two records.
      if (root) {
        const target = pathKey(root).replace(/\/$/, "") + "/" + name;
        if (this.targetFiles.has(target)) this.targetFiles.set(target, "M");
        else if (this.targetFiles.size < limit) this.targetFiles.set(target, mark);
      }
      if (!path) continue;
      if (this.files.size >= limit && !this.files.has(path)) { this.limited = true; continue; }
      this.files.set(path, this.files.has(path) ? "M" : mark);
      // Use the working comparison first, including a file recreated after git rm.
      const kind = conflict ? "conflicts" : xy[1] !== " " ? "working" : "staged";
      if (kind !== "staged" || this.changes.get(path)?.kind !== "working")
        this.changes.set(path, { kind, status: conflict ? "!" : xy === "??" ? "U" : xy[kind === "working" ? 1 : 0] });
    }
  }

  // Resolve the nearest expanded checkout, even inside an ignored parent.
  target(path) {
    let ignored = false, parent = path;
    const change = this.changes.get(path);
    for (;;) {
      const checkout = this.checkouts.get(parent);
      if (checkout) {
        const file = checkout.prefix + path.slice(parent ? parent.length + 1 : 0);
        const history = !ignored && (parent !== "" || !this.ignored.has("")) && !["A", "U"].includes(this.files.get(path));
        return { root: checkout.root, file, change, history };
      }
      if (!parent) return null;
      ignored ||= this.ignored.has(parent);
      parent = parent.slice(0, Math.max(0, parent.lastIndexOf("/")));
    }
  }

  indexFolders() {
    for (const [path, mark] of this.files) {
      let child = path;
      for (;;) {
        const slash = child.lastIndexOf("/"), parent = slash < 0 ? "" : child.slice(0, slash);
        if (mark === "D" || mark === "!") {
          if (!this.deleted.has(parent)) this.deleted.set(parent, new Map());
          const name = child.slice(slash + 1);
          this.deleted.get(parent).set(name, { name, dir: child !== path, ghost: true });
        }
        if (!parent) break;
        this.folders.set(parent, strongerMark(this.folders.get(parent), mark));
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
