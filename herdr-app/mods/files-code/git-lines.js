import { appHome, exec } from "herdr";
import { withInput } from "./input.js";
import { editorText } from "./edit.js";

async function baseline(path, on, previous) {
  // The editor follows working-tree symlinks. Git stores their link text in a separate blob.
  const real = await exec("python3", ["-IBc",
    "import os,sys; sys.stdout.write(os.path.realpath(sys.argv[1]))", path], { on }).catch(() => null);
  if (real?.code === 0 && real.stdout) path = real.stdout;
  const slash = Math.max(path.lastIndexOf("/"), /^[A-Za-z]:|^\\\\/.test(path) ? path.lastIndexOf("\\") : -1);
  const cwd = path.slice(0, slash + 1), name = path.slice(slash + 1);
  const git = args => exec("git", ["--no-optional-locks", ...args], { cwd, on });
  const tree = await git(["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", name]);
  if (tree.code !== 0 && (await git(["rev-parse", "--is-inside-work-tree"])).stdout.trim() !== "true") return null;
  if (!tree.stdout) {
    if ((await git(["check-ignore", "-q", "--", "./" + name])).code !== 1) return null;
    return { id: "new", path, text: "" };
  }
  const id = /^100[0-7]{3} blob ([0-9a-f]+)\t/.exec(tree.stdout)?.[1];
  if (!id) return null;
  if (previous?.id === id && previous.path === path) return previous;
  const blob = await git(["cat-file", "blob", id]);
  return blob.code === 0 && !blob.stdout.includes("\0") ? { id, path, text: editorText(blob.stdout) } : null;
}

// Handle a single changed line or a pure insertion/deletion immediately while typing.
function singleHunk(before, after) {
  let first = 0, oldEnd = before.length, newEnd = after.length;
  while (first < oldEnd && first < newEnd && before[first] === after[first]) first++;
  while (oldEnd > first && newEnd > first && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  const old = oldEnd - first, count = newEnd - first;
  if (old && count && (old !== 1 || count !== 1)) return null;
  return [old, count ? first + 1 : first, count, old ? first + 1 : first];
}

// Hunks are [old count, new start, new count, old start] in Git's numbering.
// `source` and `base` are the two texts they compare.
export class LineMarks {
  constructor(hunks, rows, source, base) {
    this.ranges = [];
    this.deleted = new Map();
    this.hunks = [];
    this.source = source;
    this.base = base;
    for (const [old, start, count, oldStart] of hunks) {
      if (!old && !count) continue;
      const first = count ? start - 1 : start, paired = Math.min(old, count), hunk = this.hunks.length;
      this.hunks.push({ first, count, old, oldFirst: old ? oldStart - 1 : oldStart });
      if (paired) this.ranges.push({ first, end: first + paired, kind: "M", hunk });
      if (count > paired) this.ranges.push({ first: first + paired, end: first + count, kind: "A", hunk });
      if (old > count) {
        const boundary = first + count;
        this.deleted.set(Math.min(boundary, rows - 1), { bottom: boundary >= rows, count: old - count, hunk });
      }
    }
  }

  rangeAt(row) {
    let lo = 0, hi = this.ranges.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.ranges[mid].end <= row) lo = mid + 1;
      else hi = mid;
    }
    const range = this.ranges[lo];
    return range && range.first <= row ? range : null;
  }

  baseLines() {
    if (!this.base?.text) return [];
    return this.base.lines ??= this.base.text.split("\n");
  }
}

// One comparison at a time per open document. An old result cannot paint a newer edit.
export class DocumentGit {
  constructor(rich, path, on) {
    this.rich = rich;
    this.path = path;
    this.on = on;
  }

  refresh(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async cx => {
      try {
        const base = await baseline(this.path, this.on, this.base);
        if (this.rich.closed || (this.base?.id === base?.id && this.base?.path === base?.path)) return;
        this.base = base;
        this.rich.owner.publishBufferMark();
        this.changed(cx);
      } catch {
        if (!this.rich.closed && this.base) {
          this.base = null;
          this.rich.owner.publishBufferMark();
          this.changed(cx);
        }
      } finally { this.reading = false; }
    });
  }

  changed(cx) {
    this.delay?.cancel();
    this.delay = null;
    if (!this.base || this.rich.source === this.base.text) {
      this.rich.marks = null;
      cx.notify();
      return;
    }
    if (!this.base.text) {
      const { source, lines } = this.rich;
      const count = lines.length - Number(source.endsWith("\n"));
      this.rich.marks = new LineMarks([[0, 1, count, 0]], lines.length, source, this.base);
      cx.notify();
      return;
    }
    const { source, lines } = this.rich;
    if (source && source.endsWith("\n") === this.base.text.endsWith("\n")) {
      this.base.lines ??= this.base.text.split("\n");
      const hunk = singleHunk(this.base.lines, lines);
      if (hunk) {
        this.rich.marks = new LineMarks([hunk], lines.length, source, this.base);
        cx.notify();
        return;
      }
    }
    this.delay = cx.timer.after(180, cx => {
      this.delay = null;
      this.compare(cx);
    });
  }

  compare(cx) {
    if (this.comparing || this.rich.closed || !this.base?.text || this.rich.source === this.base.text) return;
    const { base, rich } = this, source = rich.source;
    this.comparing = true;
    cx.spawn(async cx => {
      try {
        const result = await withInput(JSON.stringify([base.text, source]), stage =>
          exec("python3", ["-IB", appHome() + "/mods/files-code/git_hunks.py", stage]));
        if (!rich.closed && source === rich.source && this.base === base && result.code === 0) {
          rich.marks = new LineMarks(JSON.parse(result.stdout), rich.lines.length, source, base);
          cx.notify();
        }
      } catch { /* Editing remains available when the comparison helper is unavailable. */ }
      finally {
        this.comparing = false;
        if (!rich.closed && !this.delay && (rich.source !== source || this.base !== base)) this.compare(cx);
      }
    });
  }
}
