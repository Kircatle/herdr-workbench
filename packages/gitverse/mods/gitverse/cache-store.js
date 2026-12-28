import { appHome, checking, exec, writeTextFile } from "herdr";

// An index read gives us opaque file names for exact revisions. A subsequent
// click needs just one helper call, with no index scan or staging on most reads.
const patches = new Map();
const stageName = /^\.review-[a-z0-9_]+$/;

// writeTextFile accepts at most 1 MiB of UTF-8. A UTF-16 code unit takes
// at most three bytes, provided a surrogate pair never crosses the split.
function partsOf(text) {
  const parts = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 340000, text.length);
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

export async function storeCache(action, options) {
  if (checking()) return null;
  const home = appHome(), repo = JSON.stringify([options.slot, options.key]);
  async function run(...args) {
    const result = await exec("python3", ["-I", "-S", "-B", home + "/mods/gitverse/cache_store.py", home, ...args]);
    if (result.code !== 0) throw new Error();
    return result.stdout;
  }

  let stage, chunk, count = "1";
  try {
    const file = action === "patch" && patches.get(repo)?.get(options.version);
    if (file) chunk = await run("cached", file);
    else {
      // Herdr's exec has no stdin. Pass even repository names via a one-use
      // file in the private account directory, never as process arguments.
      const input = JSON.stringify(options);
      if (input.length > 24 * 1024 * 1024) throw new Error();
      const parts = partsOf(input);
      count = String(parts.length);
      const name = (await run("allocate", count)).trim();
      if (!name && action === "prune") return null;
      if (!stageName.test(name)) throw new Error();
      stage = name;
      const base = home + "/git-hosts-private/" + stage;
      for (const [i, part] of parts.entries())
        await writeTextFile(i ? base + "." + i : base, part, "");
      chunk = await run(action, stage, count);
    }
    // exec caps each response at 8 MiB. The helper splits on UTF-8 boundaries.
    let value = "";
    while (chunk.startsWith("+")) {
      const end = chunk.indexOf("\n"), name = chunk.slice(1, end);
      if (end < 0 || !stageName.test(name)) throw new Error();
      stage = name;
      count = "1";
      value += chunk.slice(end + 1);
      chunk = await run("next", stage);
    }
    stage = null;
    if (!chunk.startsWith("=")) throw new Error();
    const result = JSON.parse(value + chunk.slice(1));
    if (result && (action === "index" || action === "save")) {
      const files = new Map(result.patches);
      patches.set(repo, files);
      if (patches.size > 64) patches.delete(patches.keys().next().value);
      result.patches = [...files.keys()];
    } else if (action === "put" && result) {
      patches.get(repo)?.set(options.version, result);
      return true;
    } else if (action === "prune") {
      const known = new Set(options.known.map(row => JSON.stringify([row.slot, row.key])));
      for (const key of patches.keys()) if (!known.has(key)) patches.delete(key);
    }
    return result;
  } catch {
    if (stage) await run("discard", stage, count).catch(() => {});
    if (action === "index" || action === "patch") return null;
    throw new Error("Could not save the local review cache.");
  }
}
