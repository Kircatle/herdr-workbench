import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { functionsFrom } from "./mod-view.mjs";

const folder = new URL("../packages/editor/mods/markdown-editor/", import.meta.url);
const asset = "assets/mermaid/mermaid.min.js.gz";

test("the offline Mermaid bundle matches the recorded upstream file", () => {
  const data = gunzipSync(readFileSync(new URL(asset, folder)));
  const hash = createHash("sha256").update(data).digest("hex");
  const notice = readFileSync(new URL("assets/mermaid/NOTICE.txt", folder), "utf8");
  assert.ok(notice.includes("SHA-256 " + hash));
});

test("Mermaid renders SVG offline without child processes and caches each theme separately", t => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "herdr-mermaid-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const mod = join(home, "mods/markdown-editor");
  mkdirSync(join(mod, "assets/mermaid"), { recursive: true });
  for (const file of ["mermaid.cjs", asset]) copyFileSync(new URL(file, folder), join(mod, file));
  // Only the test profile is accessible. No permission to launch a browser.
  const permission = ["--permission", "--experimental-permission"].find(flag => process.allowedNodeEnvironmentFlags.has(flag));
  const args = permission ? [permission, "--allow-fs-read=" + home, "--allow-fs-write=" + home] : [];
  args.push(join(mod, "mermaid.cjs"));
  const request = payload => JSON.parse(execFileSync(process.execPath, args, {
    env: { ...process.env, PATH: "" }, input: JSON.stringify(payload), encoding: "utf8", timeout: 10000,
  }));
  const render = (dark, ...sources) => request({ dark, sources });
  const flow = "flowchart LR\n A[Начало] --> B[Конец]\n click A \"https://example.org\"";
  const [first, invalid, last, pie] = render(true, flow, "flowchart TD\n A --> [",
    "sequenceDiagram\n A->>B: Hello", 'pie\n "OK" : 1\n "Error" : 2');
  assert.match(invalid.error, /line 2/i);
  const svg = result => readFileSync(join(home, result.path), "utf8");
  for (const result of [first, last, pie]) {
    assert.ok(result.path, result.error);
    assert.match(result.path, /\.svg$/);
    assert.ok(svg(result).startsWith('<svg width="' + result.width + '" height="' + result.height + '"'));
    assert.doesNotMatch(svg(result), /<script|<foreignObject|var\(--|href="https?:/i);
    assert.ok(result.width > 100 && result.height > 50);
  }
  assert.match(svg(first), /Начало/);
  assert.match(svg(last), /Hello/);
  const mtime = () => statSync(join(home, first.path)).mtimeMs;
  const before = mtime();
  assert.deepEqual(render(true, flow), [first]);
  assert.equal(mtime(), before);
  const [light] = render(false, flow);
  assert.ok(light.path && light.path !== first.path);
  assert.notEqual(svg(first), svg(light));

  const preview = { dark: true, sources: [flow], review: "review-1234abcd" };
  const temp = join(home, "cache/markdown-editor", preview.review);
  mkdirSync(temp, { mode: 0o700 });
  const [picture] = request(preview);
  assert.ok(picture.path.startsWith("cache/markdown-editor/" + preview.review + "/"));
  assert.match(svg(picture), /Начало/);
  rmSync(temp, { recursive: true });
  assert.equal(request(preview), null);
  assert.equal(request({ ...preview, review: "../mermaid" }), null);

  // A saved file may have a BOM and CRLF even though editor offsets never do.
  const prefix = "# 🗺️\n~~~mermaid\n", source = "flowchart LR\n A --> B\n";
  const doc = join(home, "notes.md");
  const { keyFor } = functionsFrom(new URL("diagrams.js", folder), { createHash }, ["keyFor"]);
  const ranges = [[prefix.length, source.length, keyFor(source, true)]];
  const local = () => JSON.parse(execFileSync(process.execPath, [...args, doc, JSON.stringify({ dark: true, ranges })],
    { env: { ...process.env, PATH: "" }, encoding: "utf8", timeout: 10000 }));
  writeFileSync(doc, "\uFEFF" + (prefix + source + "~~~").replaceAll("\n", "\r\n"));
  const [result] = local();
  assert.ok(result.path.endsWith(ranges[0][2] + ".svg"));
  writeFileSync(doc, prefix + source.replace("B", "C") + "~~~");
  assert.equal(local(), null);
});

test("a file changed since opening falls back to the editor snapshot without exposing text in argv", async () => {
  const payload = { dark: false, sources: ["graph LR\nPrivate --> Text"] };
  const calls = [];
  const { renderMermaid } = functionsFrom(new URL("../files-code/navigation.js", folder), {
    appHome: () => "/profile",
    exec: async (command, args) => { calls.push(args); return { code: 0, stdout: "null" }; },
    withInput: (input, send) => { assert.deepEqual(JSON.parse(input), payload); return send("private-file"); },
    helperCall: async args => { calls.push(args); return '[{"path":"buffer.svg"}]'; },
  }, ["renderMermaid"]);
  const result = await renderMermaid(payload, "/doc.mmd", [[0, 25, "hash"]]);
  assert.equal(result[0].path, "buffer.svg");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes("/doc.mmd"));
  assert.ok(calls[1].includes("private-file"));
  assert.ok(!JSON.stringify(calls).includes("Private"));
});
