// Run the pinned, self-contained Mermaid bundle in Node. Only library code
// is evaluated. Document text is a string passed to the renderer.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { runInNewContext } = require("node:vm");
const { gunzipSync } = require("node:zlib");

const home = path.resolve(__dirname, "../..");
const keyFor = (source, dark) => createHash("sha256").update("13.0.0:1:" + dark + ":" + source).digest("hex");

function input() {
  const [, , file, query] = process.argv;
  if (!file) return JSON.parse(fs.readFileSync(0, "utf8"));
  const { dark, ranges } = JSON.parse(query);
  // Match the editor's UTF-16 offsets. If another program has written the
  // file since it was opened, ask for the exact buffer over stdin instead.
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || info.size > 1024 * 1024) return null;
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const sources = ranges.map(([at, length]) => text.slice(at, at + length));
    if (sources.every((source, i) => keyFor(source, dark) === ranges[i][2])) return { sources, dark };
  } catch { /* The file may have moved while its tab was open. */ }
  return null;
}

function loadMermaid(dark) {
  const bundle = fs.readFileSync(path.join(__dirname, "assets/mermaid/mermaid.min.js.gz"));
  const scope = {};
  runInNewContext(gunzipSync(bundle).toString(), scope, {
    filename: "mermaid.min.js", contextCodeGeneration: { strings: false, wasm: false },
  });
  scope.mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", deterministic: true,
    // Herdr's native SVG loader needs literal colors and font sizes.
    output: { cssVariables: false, dataAst: false },
    theme: dark ? "dark" : "default",
    themeVariables: {
      dropShadow: "none", fontSize: "16px",
      ...(dark && {
        primaryColor: "#26374d", primaryBorderColor: "#89addb", primaryTextColor: "#eef4ff",
        mainBkg: "#26374d", nodeBorder: "#89addb", nodeTextColor: "#eef4ff",
        lineColor: "#afc5e2", edgeLabelBackground: "#303b4c",
        actorBkg: "#26374d", actorBorder: "#89addb", actorTextColor: "#eef4ff",
        signalColor: "#afc5e2", signalTextColor: "#eef4ff",
      }),
    },
  });
  return scope.mermaid;
}

function staticSvg({ svg, width, height }) {
  if (!(width > 0 && height > 0) || Buffer.byteLength(svg) > 8 * 1024 * 1024)
    throw new Error("Invalid or oversized diagram");
  // Preserve local references such as arrowheads. A diagram cannot request
  // a file or a web resource through a link or an image.
  svg = svg.replace(/<[^>]+>/g, tag => {
    if (/^<(?:script|foreignObject|!DOCTYPE|!ENTITY)\b|url\((?!\s*["']?#)/i.test(tag))
      throw new Error("Unsupported external content in diagram");
    return tag.replace(/\s(?:xlink:)?href="(?!#)[^"]*"/gi, "");
  });
  // Bound the native raster surface while keeping the original viewBox.
  const scale = Math.min(1, 4096 / width, 4096 / height);
  const size = ' width="' + Math.ceil(width * scale) + '" height="' + Math.ceil(height * scale) + '"';
  return svg.replace(/^<svg\b[^>]*>/, tag => "<svg" + size + tag.slice(4).replace(/ (?:width|height)="[^"]*"/g, ""));
}

async function render({ sources, dark, review }) {
  if (review != null && !/^review-[a-z0-9_]{8}$/.test(review)) return null;
  const cache = "cache/markdown-editor/" + (review ?? "mermaid") + "/";
  // A review owns a private temporary directory. Never recreate it after
  // the overlay closes, even if the renderer is still working.
  if (review && !fs.lstatSync(path.join(home, cache.slice(0, -1)), { throwIfNoEntry: false })?.isDirectory()) return null;
  let mermaid;
  const results = [];
  for (const source of sources) {
    try {
      const hash = keyFor(source, dark);
      const file = cache + hash + ".svg", dest = path.join(home, file);
      const header = /^<svg width="(\d+)" height="(\d+)"/;
      let size = fs.existsSync(dest) && header.exec(fs.readFileSync(dest, "utf8"));
      if (!size) {
        mermaid ??= loadMermaid(dark);
        const svg = staticSvg(await mermaid.render("diagram", source));
        size = header.exec(svg);
        if (!size) throw new Error("Invalid Mermaid SVG");
        if (!review) fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        const tmp = dest + "." + process.pid;
        fs.writeFileSync(tmp, svg, { mode: 0o600 });
        fs.renameSync(tmp, dest);
      }
      results.push({ path: file, width: Number(size[1]), height: Number(size[2]) });
    } catch (error) {
      results.push({ error: String(error.message || error).split("\n")[0].slice(0, 160) || "Invalid diagram" });
    }
  }
  return results;
}

const request = input();
if (request) render(request).then(results => console.log(JSON.stringify(results)));
else console.log("null");
