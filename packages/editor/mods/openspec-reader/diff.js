import { exec } from "herdr";
import { markdownRanges } from "./data.js";

// Resolve the comparison once. Changing the selected document keeps both
// commits pinned until the reviewer presses Compare again.
const COMPARE = String.raw`
set -e
g() { git --no-optional-locks -c core.fsmonitor=false "$@"; }
g rev-parse --show-toplevel >/dev/null 2>&1 || exit 3
head=$(g rev-parse --verify -q 'HEAD^{commit}') || exit 4
g for-each-ref --sort=-committerdate --format='%(refname:short)' refs/heads refs/remotes
printf '\0'
g log -51 --format='%H %s' --no-show-signature "$head" --
printf '\0'
case "$1" in
  HEAD) ref=$head ;;
  HEAD^) ref="$head^" ;;
  *) ref=$1 ;;
esac
base=$(g rev-parse --verify -q --end-of-options "$ref^{commit}") || exit 5
printf '%s\0%s\0' "$base" "$head"
`;

function failure(result) {
  return new Error(result.stderr.trim().split("\n").pop() || `Git exited with code ${result.code}`);
}

export async function compare(root, on, ref) {
  const result = await exec("sh", ["-c", COMPARE, "sh", ref], { cwd: root, on });
  if (result.code === 3) throw new Error("Open this project in a Git repository to view diffs.");
  if (result.code === 4) throw new Error("This repository has no commits yet.");
  if (result.code && result.code !== 5) throw failure(result);
  const [refs, log, base, head] = result.stdout.split("\0");
  const branches = refs.split("\n").filter(Boolean);
  const commits = log.trimEnd().split("\n").slice(1).map(line => {
    const [id, ...title] = line.split(" ");
    return { id, title: title.join(" ") };
  });
  if (result.code === 5) return { branches, commits, error: ref === "HEAD^"
    ? "HEAD has no available parent. Choose another branch or commit."
    : `Could not resolve “${ref}”. Choose a branch or enter a commit SHA.` };
  return { branches, commits, base, head };
}

export async function docPatch(root, on, { base, head }, path) {
  // Full context keeps a table, fenced example or multiline paragraph intact
  // even if Git only changed one line in the middle of it.
  const result = await exec("git", ["--literal-pathspecs", "--no-optional-locks",
    "-c", "diff.suppressBlankEmpty=false", "diff", "--no-renames", "--no-color",
    "--no-ext-diff", "--no-textconv", "--unified=50000", base, head, "--", path], { cwd: root, on });
  if (result.code) throw failure(result);
  return parsePatch(result.stdout);
}

// Give both versions of each unchanged line the same position in the patch.
// This lets us align whole Markdown blocks while retaining their source spans.
function blocks(lines) {
  return markdownRanges(lines.map(l => l.text).join("\n")).map(b => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(b.text);
    const step = /^[-*]\s+\*\*(WHEN|THEN|GIVEN|AND|BUT)\*\*[:,]?\s+/.exec(b.text);
    const task = /^[-*]\s+\[([xX ])\]\s+/.exec(b.text);
    const title = heading?.[2].replace(/^(Requirement|Scenario):\s*/, "");
    return { ...b, at: lines[b.from - 1].at, level: heading?.[1].length,
      kind: step?.[1] ?? (task ? "task" : "text"),
      label: step?.[1] ?? (task ? task[1] === " " ? "○" : "✓" : ""),
      body: title ?? b.text.slice((step ?? task)?.[0].length ?? 0) };
  });
}

// Highlight just the changed words inside paired edits. Offsets in TextView
// refer to the Markdown source, including any emphasis or inline code.
function highlight(a, b) {
  if (a.body.length + b.body.length > 24000) return;
  const words = s => Array.from(s.matchAll(/[\p{L}\p{M}\p{N}_]+|[^\s]/gu));
  const left = words(a.body), right = words(b.body);
  let start = 0, end = 0;
  while (start < Math.min(left.length, right.length) && left[start][0] === right[start][0]) start++;
  while (start + end < Math.min(left.length, right.length) && left.at(-end - 1)[0] === right.at(-end - 1)[0]) end++;
  for (const [block, tokens] of [[a, left], [b, right]]) {
    if (start + end === 0 || start + end >= tokens.length) continue;
    const last = tokens.at(-end - 1);
    block.highlight = [tokens[start].index, last.index + last[0].length];
  }
}

function align(left, right) {
  const result = [];
  let i = 0, j = 0;
  const flush = (a, b) => {
    const old = left.slice(i, a), fresh = right.slice(j, b);
    i = a;
    j = b;
    for (const block of old) block.sign = "-";
    for (const block of fresh) block.sign = "+";
    // Pair edits in the same paragraph or list even when a new scenario
    // follows immediately. Never interleave two different sections.
    let n = 0;
    while (n < old.length && n < fresh.length) {
      const x = old[n], y = fresh[n];
      if (x.level || y.level || x.kind !== y.kind) break;
      highlight(x, y);
      result.push(x, y);
      n++;
    }
    for (let k = n; k < old.length; k++) result.push(old[k]);
    for (let k = n; k < fresh.length; k++) result.push(fresh[k]);
  };
  const positions = new Map(right.map((b, n) => [b.at, n]));
  for (const [n, block] of left.entries()) {
    const index = positions.get(block.at);
    if (index === undefined || right[index].text !== block.text) continue;
    flush(n, index);
    result.push(right[index]);
    i++; j++;
  }
  flush(left.length, right.length);
  return result;
}

// Keep a requirement's title and the steps in each changed scenario. Skip
// unaffected requirements, scenarios and unrelated paragraphs in long docs.
function cards(items) {
  const groups = [];
  let group, section;
  for (const block of items) {
    if (!group || block.level <= 3) {
      group = { title: block.level ? block : null, sections: [] };
      groups.push(group);
      section = null;
      if (block.level) continue;
    }
    if (!section || block.level === 4) {
      section = { title: block.level === 4 ? block : null, blocks: [] };
      group.sections.push(section);
      if (section.title) continue;
    }
    section.blocks.push(block);
  }
  for (const g of groups) {
    g.sections = g.sections.filter(s => s.title?.sign || s.blocks.some(b => b.sign));
    for (const s of g.sections) if (!s.title) s.blocks = s.blocks.filter(b => b.sign);
  }
  return groups.filter(g => g.title?.sign || g.sections.length);
}

export function parsePatch(text) {
  if (text.length > 2_000_000) throw new Error("This document exceeds the review size limit.");
  const left = [], right = [];
  let body = false;
  for (const [at, line] of text.split("\n").entries()) {
    if (line.startsWith("@@ ")) {
      if (body || !/^@@ -[01](?:,\d+)? \+[01](?:,\d+)? @@/.test(line))
        throw new Error("This document is too long for a complete comparison.");
      body = true;
      continue;
    }
    if (!body || !line || line.startsWith("\\")) continue;
    const row = { at, text: line.slice(1).replace(/\r$/, "") };
    if (line[0] !== "+") left.push(row);
    if (line[0] !== "-") right.push(row);
    if (left.length > 50000 || right.length > 50000 || line.length > 12001)
      throw new Error("This document exceeds 50,000 lines or 12,000 characters on one line.");
  }
  const items = align(blocks(left), blocks(right));
  const plus = items.filter(b => b.sign === "+").length;
  const minus = items.filter(b => b.sign === "-").length;
  const note = !text ? "No changes to this document between these commits."
    : text.includes("Binary files ") ? "This document is binary."
    : "No visible text changes. Only formatting or file metadata changed.";
  return { cards: cards(items), plus, minus, note };
}

export function blockComment(path, { base, head }, block) {
  const removed = block.sign === "-";
  const revision = removed ? base : head;
  const lines = block.from === block.to ? block.from : block.from + "-" + block.to;
  return { ref: `${path}:${lines} (${removed ? "removed from " : ""}${revision.slice(0, 8)})`, quote: block.text };
}
