// Asking the agent about a piece of a document: where the piece is in its file, which
// agent gets the question, and the message it gets. Sent with `hc send`: pasted into
// the agent's input and submitted (Herdr waits for a person to pause typing there).

import { agents, hc, panes } from "herdr";

const WORD = /[\p{L}\p{N}]+/gu;

// The lines of `text` a quote comes from, 1-based: { from, to }, or null.
// The quote is what the reader drew (no markdown marks, wrapped anywhere), so it's
// matched word by word, ignoring punctuation, case and spacing.
export function locate(text, quote) {
  const want = (quote ?? "").toLowerCase().match(WORD) ?? [];
  if (!text || !want.length) return null;
  const words = [];
  text.split("\n").forEach((line, i) => {
    for (const w of line.toLowerCase().match(WORD) ?? []) words.push({ w, line: i + 1 });
  });
  outer: for (let i = 0; i + want.length <= words.length; i++) {
    for (let j = 0; j < want.length; j++) if (words[i + j].w !== want[j]) continue outer;
    return { from: words[i].line, to: words[i + want.length - 1].line };
  }
  return null;
}

// `openspec/changes/x/design.md:12-18`, relative to the repo.
export function reference(path, root, lines) {
  const rel = root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  if (!lines) return rel;
  return lines.from === lines.to ? `${rel}:${lines.from}` : `${rel}:${lines.from}-${lines.to}`;
}

export function message({ ref, quote, question }) {
  const quoted = quote ? `\n\n${quote.trim().split("\n").map((l) => `> ${l}`).join("\n")}` : "";
  return `About ${ref}:${quoted}\n\n${question.trim()}`;
}

// A review: every comment, numbered, as one message.
export function batch(items) {
  if (items.length === 1) return message(items[0]);
  return `${items.length} comments on the OpenSpec documents:\n\n${items.map((c, i) => `${i + 1}. ${message(c)}`).join("\n\n")}`;
}

export const agentName = (a) => `${a.program?.name ?? a.address}${a.tab_name ? ` · ${a.tab_name}` : ""}`;

// The agents a question can go to, best first: the one used last, then agents working
// in this repo (the active tab's first, the focused one first), then the rest of the space.
export function candidates({ root, machine, space, tab, last }) {
  const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
  const local = (a) => (a.address.includes("/") ? a.address.split("/")[0] : null) === machine;
  const inRepo = (a) => local(a) && Boolean(root) && ((c) => c === root || c?.startsWith(`${root}/`))(cwd.get(a.pane));
  const score = (a) => (a.address === last ? 16 : 0) + (inRepo(a) ? 8 : 0) + (a.tab === tab ? 4 : 0)
    + (a.space === space ? 2 : 0) + (a.focused ? 1 : 0);
  return agents()
    .filter((a) => a.address === last || inRepo(a) || a.space === space)
    .sort((a, b) => score(b) - score(a));
}

export async function send(agent, text) {
  const r = await hc(["send", agent.address, text]).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || `hc send exit ${r.code}`);
}
