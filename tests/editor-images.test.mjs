import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { events, functionsFrom, view } from "./mod-view.mjs";

const mod = name => new URL("../packages/editor/mods/files-code/" + name, import.meta.url);
const { isRaster } = functionsFrom(mod("image-preview.js"), {}, ["isRaster"]);
const { editorText } = functionsFrom(mod("edit.js"), {}, ["editorText"]);

function workspace({ raw, draft, on = null, load, cached = async () => "<svg/>" } = {}) {
  const { cx, settle } = events(), reads = [], snapshots = [], calls = [];
  const { ImagePreview, primeImage } = functionsFrom(mod("image-preview.js"), {
    createHash, editorText,
    readTextFile: path => path.startsWith("/profile/") ? cached(path) : Promise.resolve(raw),
    appHome: () => "/profile",
    async exec(cmd, args, options) {
      calls.push({ cmd, args: [...args], on: options.on });
      if (load) return load();
      return { code: 0, stdout: JSON.stringify({ path: "cache/image.png", width: 800, height: 400, bytes: 4096 }) };
    },
    withInput(text, action) { snapshots.push(text); return action("/tmp/payload"); },
  }, ["ImagePreview", "primeImage"]);
  const host = {
    isRaster, ImagePreview, primeImage, settings: () => ({}), shared: () => ({}),
    absolute: (root, file) => root + "/" + file, readDraft: () => draft, diskText: (_, text) => text,
    readTextFile: async (path, { on }) => { reads.push([path, on]); return raw; },
    FileEdit: class {
      constructor(path, on, raw, key, draft) {
        this.path = path;
        this.base = editorText(raw);
        this.dirty = Boolean(draft);
        this.state = { value: () => draft?.value ?? this.base, focus() {} };
      }
      release() {}
    },
    SourcePreview: class {
      constructor(owner, source, target) { this.target = target; }
      watchCaret() {}
      release() {}
      dismiss() {}
      clearPeek() {}
      followSelection() {}
      reveal(target) { this.target = target; }
    },
    CompletionMenu: class { dismiss() {} },
    DocumentGit: class { refresh() {} },
  };
  const files = Object.assign(view(mod("main.js"), host), {
    document: {}, root: "/repo", on, handle: { focus() {} }, refreshLanguageServer() {},
  });
  return { files, cx, settle, reads, snapshots, calls };
}

test("bitmap tabs bypass text reads and stage a literal path on the document's machine", async () => {
  for (const ext of ["png", "JpG", "JPEG", "jfif", "gif", "WEBP"]) assert.ok(isRaster("a." + ext));
  for (const path of ["png", "a.png.txt", "a.JPG/name", "x.svg", "x.svgz"]) assert.ok(!isRaster(path));
  const { files, cx, settle, reads, calls } = workspace({ on: "server" });
  files.show("icons/#1 %20.png", cx);
  await settle();
  assert.deepEqual(reads, []);
  assert.deepEqual(calls, [{ cmd: "python3", on: undefined, args: ["-IBS", "/profile/mods/markdown-editor/media.py",
    "--preview", "/repo/icons/#1 %20.png", "server"] }]);
  assert.equal(files.picture.item.width, 800);
  assert.ok(!files.edit && !files.rich && !files.previewLabel);
  files.openFind(cx);
  assert.equal(files.rendered, files.picture);
});

test("a local press prepares a preview once and source analysis waits for Source", async () => {
  const raw = "\uFEFF<svg>\r\n</svg>";
  const { files, cx, settle, calls, snapshots } = workspace({ raw });
  const spawn = cx.spawn;
  cx.spawn = fn => {
    let done = false;
    spawn(task => fn(task).finally(() => { done = true; }));
    return { is_done: () => done };
  };
  let starts = 0;
  files.refreshLanguageServer = () => starts++;
  const press = (modifiers = {}, dir = false) => files.pressEntry("a.svg", dir, { click_count: 1, modifiers }, cx);
  files.context = { cwd: "/repo", on: "remote" };
  press();
  files.context.on = null;
  press({ shift: true });
  press({}, true);
  await settle();
  assert.equal(calls.length, 0);
  press();
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(-3), ["/repo/a.svg", "", createHash("sha256").update(editorText(raw)).digest("hex")]);
  files.show("a.svg", cx);
  await settle();
  assert.equal(files.picture.item.width, 800);
  assert.equal(calls.length, 1);
  assert.equal(starts, 0);
  assert.deepEqual(snapshots, []);
  files.togglePreview(cx);
  assert.equal(starts, 1);
});

test("SVG cache hits are synchronous, missing cache files and edited buffers are restaged", async () => {
  let exists = true;
  const { files, cx, settle, calls } = workspace({ cached: async () => exists ? "<svg/>" : null });
  const show = (raw = "<svg/>") => files.show("a.svg", cx, null, false, { raw });
  show();
  await settle();
  const item = files.picture.item;
  show();
  assert.equal(files.picture.item, item);
  await settle();
  assert.equal(calls.length, 1);
  exists = false;
  show();
  await settle();
  assert.equal(calls.length, 2);
  show("<svg> </svg>");
  assert.equal(files.picture.item, undefined);
  await settle();
  assert.equal(calls.length, 3);
});

test("a disk race falls back to the SVG text already in the editor", async () => {
  const raw = "<svg/>";
  let n = 0;
  const { files, cx, settle, snapshots } = workspace({ raw, load: () =>
    ({ code: 0, stdout: n++ ? '{"path":"cache/a.svg"}' : '{"changed":true}' }) });
  files.show("a.svg", cx);
  await settle();
  assert.deepEqual(snapshots, [raw]);
  assert.equal(files.picture.item.path, "cache/a.svg");
});

test("bitmaps show the last result while refreshing and never reuse another machine's path", async () => {
  let n = 0;
  const { files, cx, settle } = workspace({ load: () =>
    ({ code: 0, stdout: JSON.stringify({ path: "cache/" + ++n + ".png" }) }) });
  const show = () => files.show("a.png", cx, null, false, { imageOnly: true });
  show();
  await settle();
  show();
  assert.equal(files.picture.item.path, "cache/1.png");
  await settle();
  assert.equal(files.picture.item.path, "cache/2.png");
  files.on = "remote";
  show();
  assert.equal(files.picture.item, undefined);
  await settle();
  assert.equal(files.picture.item.path, "cache/3.png");
});

test("SVG previews render drafts and unsaved edits locally, retaining the buffer and display options", async () => {
  const raw = "<svg/>", value = '<svg viewBox="0 0 4 3"/>';
  const { files, cx, settle, snapshots, calls } = workspace({ raw, on: "dev", draft: { raw, value } });
  files.show("Map.SVG", cx);
  await settle();
  const state = files.edit.state;
  assert.equal(files.previewLabel, "Source");
  assert.deepEqual(snapshots, [value]);
  assert.deepEqual(calls[0].args.slice(-2), ["/tmp/payload", ""]);
  files.picture.zoomTo(2, cx);
  files.picture.light = true;
  files.togglePreview(cx);
  assert.equal(files.previewLabel, "Preview");
  files.source = value.replace("4 3", "8 6");
  files.togglePreview(cx);
  await settle();
  assert.equal(files.edit.state, state);
  assert.equal(files.picture.zoom, 2);
  assert.equal(files.picture.light, true);
  assert.deepEqual(snapshots, [value, files.source]);
  const target = { line: 1, character: 2 };
  files.reveal(target, cx);
  assert.ok(!files.picture);
  assert.equal(files.rich.target, target);
  assert.equal(files.edit.state, state);
});

test("SVG jumps open source, links open the picture and disk refreshes preserve the mode", async () => {
  const { files, cx, settle } = workspace({ raw: "<svg/>" });
  const pos = { line: 0, character: 0 };
  files.show("a.svg", cx, pos);
  await settle();
  assert.ok(!files.picture);
  files.show("a.svg", cx, pos, false, { raw: "<svg> </svg>" });
  assert.ok(!files.picture);
  files.reveal({ ...pos, markdown: { anchor: "" } }, cx);
  assert.ok(files.picture);
  files.show("a.svg", cx, pos, false, { raw: "<svg/>" });
  assert.ok(files.picture);
  files.show("b.svg", cx, { ...pos, image: true });
  await settle();
  assert.ok(files.picture);
});

test("large SVGs can be viewed without a text buffer and unrelated binaries keep the text error", async () => {
  const { files, cx, settle } = workspace({ raw: null });
  files.show("large.svg", cx, null, false, { raw: null, error: "Too large" });
  await settle();
  assert.ok(files.picture && !files.edit);
  assert.equal(files.previewLabel, null);
  files.show("app.bin", cx, null, false, { raw: "x\0" });
  assert.ok(!files.picture);
  assert.match(files.fileError, /Binary file/);
});

test("fit keeps the aspect ratio, enlarges only vectors and follows pane resizes", async () => {
  const { files, cx, settle } = workspace();
  files.show("chart.png", cx);
  await settle();
  const picture = files.picture;
  picture.width = 440;
  picture.height = 540;
  assert.equal(picture.scale(), 0.5);
  picture.width = 1640;
  assert.equal(picture.scale(), 1);
  picture.item.path = "cache/chart.svg";
  assert.equal(picture.scale(), 1.25);
  picture.zoomTo(1, cx);
  assert.equal(picture.scale(), 1);
  picture.zoomTo(null, cx);
  assert.equal(picture.scale(), 1.25);
});

test("a failed read offers a retry and an obsolete response cannot replace the new document", async () => {
  let done;
  const { files, cx, settle } = workspace({ load: () => {
    if (!done) { done = true; throw new Error("offline"); }
    return new Promise(resolve => { done = resolve; });
  } });
  files.show("old.jpg", cx);
  await settle();
  assert.ok(files.picture.item.error);
  files.picture.load(cx);
  files.show("new.txt", cx, null, false, { raw: "next" });
  done({ code: 0, stdout: '{"path":"cache/old.jpg"}' });
  await settle();
  assert.equal(files.source, "next");
  assert.ok(!files.picture);
});
