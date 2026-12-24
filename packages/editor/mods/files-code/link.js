import { exec, focused, layout, readTextFile, run, setShared, shared } from "herdr";
import { pathKey } from "./git-tree.js";
import { isRaster } from "./image-preview.js";

// Herdr may enable the handler on another personal layout without the
// always-visible copy that opens files, even when the Files panel is closed.
function hasBridge(node) {
  return !node.hidden && ((node.content?.mod === "files-code" && node.content.props?.searchBridge)
    || node.children?.some(hasBridge));
}

// Code citations can include both ends of a range, with optional columns.
// The editor places the caret at the first point.
const hashLocation = /#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i;
const colonLocation = /:(\d+)(?::(\d+))?(?:[-–]\d+(?::\d+)?)?$/;

function destination({ kind, url, raw, path, line, column }, source) {
  let root = source.cwd, on = source.machine ?? null;
  let anchor;
  const uri = kind === "url" || /^file:/i.test(raw);
  if (uri) {
    // Only take file opens. Leave chat, extension and remote connection
    // links to their applications, even when they also contain a path.
    const match = kind === "url"
      ? /^(?:cursor|vscode|vscode-insiders|windsurf):\/\/file(\/(?!\/)[^?#]*)(?:\?[^#]*)?(#.*)?$/i.exec(url)
      : /^file:(?:\/\/(?:localhost)?)?(\/(?!\/)[^?#]*)(?:\?[^#]*)?(#.*)?$/i.exec(raw);
    if (!match) return;
    try { raw = decodeURIComponent(match[1]); } catch { return; }
    if (/^\/[a-z]:\//i.test(raw) && /^[a-z]:[\\/]/i.test(root)) raw = raw.slice(1);
    anchor = hashLocation.exec(match[2]);
  }
  // In remote stand-ins, verified local links still belong to this computer.
  if (!path && !on && root) {
    const folders = shared("remote.folders") ?? {};
    const local = Object.keys(folders).find(dir => root === dir || root.startsWith(dir + "/"));
    if (local) {
      on = folders[local].machine;
      root = folders[local].root + root.slice(local.length);
    }
  }
  // Herdr may take the final ":1" of ":42:8-46:1" as the line.
  // Read the whole range unless the suffix belongs to a verified filename.
  const suffix = hashLocation.exec(raw) ?? colonLocation.exec(raw);
  if (suffix && !path?.endsWith(suffix[0])) {
    raw = raw.slice(0, suffix.index);
    anchor ??= suffix;
  } else if (!path && !on && !uri) return;
  if (anchor) {
    line = Number(anchor[1]);
    column = Number(anchor[2] || 1);
  }
  path ??= raw;
  if (!path || path.startsWith("~/") || path.includes("\0")) return;
  path = pathKey(path);
  root = root && pathKey(root);
  if (!/^(\/|[a-z]:\/)/i.test(path)) {
    if (!root) return;
    path = root.replace(/\/$/, "") + "/" + path;
  }
  path = path.replace(/\/(?:\.\/)+/g, "/");
  root ||= path.slice(0, path.lastIndexOf("/")) || "/";
  const prefix = root.replace(/\/$/, "") + "/";
  const file = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  const target = { line: (line || 1) - 1, character: (column || 1) - 1 };
  if (isRaster(path) || (!line && /\.svg$/i.test(path))) target.image = true;
  return { path, doc: { root, file, on }, target };
}

export async function handleLink({ link, source }) {
  const space = source.space ?? focused()?.space;
  if (!space || !hasBridge(layout())) return "pass";
  const dest = destination(link, source);
  if (!dest) return "pass";
  const { path, doc, target } = dest;
  // Check image paths without reading binary data as UTF-8. A folder or a
  // missing file still belongs to the next handler.
  try {
    if (target.image) {
      const check = await exec("python3", ["-IBSc", "import os,sys; sys.exit(not os.path.isfile(sys.argv[1]))", path], { on: doc.on });
      if (check.code !== 0) return "pass";
    } else {
      const text = await readTextFile(path, { on: doc.on });
      if (text == null || text.includes("\0")) return "pass";
    }
  } catch { return "pass"; }

  // Reuse the search navigation command so existing drafts and pinned tabs
  // behave identically. Never put the file contents in persisted shared state.
  const current = focused();
  if (current?.space !== space || (source.tab && source.tab !== current.tab)) return "handled";
  setShared("project-search.result", { space, at: Date.now(), doc, target });
  run("files-code.search-result");
  return "handled";
}
