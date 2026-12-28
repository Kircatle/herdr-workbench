// Use the TypeScript language service and the project's tsconfig / jsconfig.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const [file, row, col, mode, input, types] = process.argv.slice(1);
const editorTypes = row === "--serve" ? col : types;
let buffer, version = 0;
const packages = [
  ...["/Applications", path.join(os.homedir(), "Applications")].map(dir =>
    path.join(dir, "Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript")),
  "/usr/share/code/resources/app/extensions/node_modules/typescript",
  path.resolve(path.dirname(process.execPath), "../lib/node_modules/typescript"),
];
const library = packages.find(p => fs.existsSync(path.join(p, "lib/typescript.js")));
if (!library) {
  console.error("TypeScript definitions require a TypeScript installation or VS Code.");
  process.exit(1);
}
const ts = require(library);
const dir = path.dirname(file);
const javascript = /\.(?:[cm]?js|jsx)$/i.test(file);

// Without a config the current file only pulls in its dependencies. Include
// possible importers for references, keeping loose-folder scans bounded.
function addProjectFiles(root, files) {
  if (root === path.parse(root).root || root === os.homedir() || path.relative(root, dir).startsWith("..")) root = dir;
  if (root === path.parse(root).root || root === os.homedir()) return true;
  const folders = [root];
  let bytes = 0, entries = 0;
  for (const folder of folders) {
    let children;
    try { children = fs.readdirSync(folder, { withFileTypes: true }); } catch { continue; }
    for (const child of children) {
      if (++entries > 20000) return true;
      if (child.name.startsWith(".")) continue;
      const name = path.join(folder, child.name);
      if (child.isDirectory() && !["node_modules", "build", "dist", "target", "vendor"].includes(child.name)) {
        folders.push(name);
      } else if (child.isFile() && name !== file && /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(name)) {
        try { bytes += fs.statSync(name).size; } catch { continue; }
        if (files.length >= 1000 || bytes > 16 * 1024 * 1024) return true;
        files.push(name);
      }
    }
  }
  return false;
}

function projectSettings(referencesRoot) {
  let config;
  for (let parent = dir; ; parent = path.dirname(parent)) {
    config = ["tsconfig.json", "jsconfig.json"].map(n => path.join(parent, n)).find(ts.sys.fileExists);
    if (config || parent === path.dirname(parent)) break;
  }
  let options = { allowJs: true, module: ts.ModuleKind.NodeNext, resolveJsonModule: true,
    jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest };
  let files = [file];
  let projectReferences;
  if (config) {
    const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
      ...ts.sys, onUnRecoverableConfigFileDiagnostic() {},
    });
    if (parsed) {
      options = { ...parsed.options, allowJs: true };
      files = [...new Set([...parsed.fileNames, file])];
      projectReferences = parsed.projectReferences;
    }
  } else if (javascript) {
    // Inferred JS projects often use extensionless imports even in ESM packages.
    options.module = ts.ModuleKind.Preserve ?? ts.ModuleKind.ESNext;
    options.moduleResolution = ts.ModuleResolutionKind.Bundler ?? ts.ModuleResolutionKind.NodeJs;
  }
  // A mod checkout may not have been opened by Herdr yet. Use the editor's
  // generated declarations only when the mod has no copy of its own.
  const root = config ? path.dirname(config) : dir;
  const main = path.join(root, "main.js");
  const mod = javascript && ts.sys.fileExists(path.join(root, "mod.json")) && ts.sys.fileExists(main);
  const truncated = !config && referencesRoot ? addProjectFiles(mod ? root : referencesRoot, files) : false;
  if (mod) {
    const local = path.join(root, "gpui-kit.d.ts");
    const types = ts.sys.fileExists(local) ? local : editorTypes;
    if (types && ts.sys.fileExists(types) && !files.includes(types)) files.push(types);
    if (!config && !files.includes(main)) files.push(main);
  }
  return { config, options, files, projectReferences, truncated };
}
let project = projectSettings(), checked = Date.now();
const service = ts.createLanguageService({
  ...ts.sys,
  getCurrentDirectory: () => project.config ? path.dirname(project.config) : dir,
  getCompilationSettings: () => project.options,
  getDefaultLibFileName: opts => ts.getDefaultLibFilePath(opts),
  getScriptFileNames: () => project.files,
  getScriptVersion: name => path.resolve(name) === path.resolve(file) ? String(version) : String(ts.sys.getModifiedTime(name)?.getTime()),
  getProjectReferences: () => project.projectReferences,
  getScriptSnapshot: name => {
    const text = buffer !== undefined && path.resolve(name) === path.resolve(file) ? buffer : ts.sys.readFile(name);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
});

// JavaScript often passes a view or context through an untyped parameter.
// Search actual members in the current program only when TS has lost the
// receiver's type. A method call must not land on a same-named data field.
function memberDefinitions(program, source, offset) {
  const token = ts.getTouchingPropertyName(source, offset);
  const access = token.parent;
  if (!ts.isIdentifier(token) || !ts.isPropertyAccessExpression(access) || access.name !== token) return null;
  const checker = program.getTypeChecker();
  if (!(checker.getTypeAtLocation(access.expression).flags & ts.TypeFlags.Any)) return null;
  if (ts.isIdentifier(access.expression) && !checker.getSymbolAtLocation(access.expression)) return null;
  const call = ts.isCallExpression(access.parent) && access.parent.expression === access;
  const items = [];
  // Exclude dependencies and TypeScript's standard libraries, but keep local .d.ts files.
  for (const item of service.getNavigateToItems(token.text, undefined, undefined, false, true)) {
    if (item.name !== token.text || !["method", "property", "getter", "setter"].includes(item.kind)) continue;
    const target = program.getSourceFile(item.fileName);
    const name = ts.getTokenAtPosition(target, item.textSpan.start).parent.name;
    if (!name || !ts.isIdentifier(name) || name.text !== token.text) continue;
    if (call && item.kind !== "method" && !checker.getTypeAtLocation(name).getCallSignatures().length) continue;
    items.push({ path: item.fileName, ...target.getLineAndCharacterOfPosition(name.getStart(target)),
      length: name.getWidth(target) });
  }
  if (items.length > 1) return { definitions: true, items };
  return items[0] ?? null;
}

function query(row, col, mode, text, root) {
  if (text !== buffer) { buffer = text; version++; }
  if (mode === "references" || Date.now() - checked > 2000) { project = projectSettings(root); checked = Date.now(); }
  const program = service.getProgram();
  const source = program.getSourceFile(file);
  if (mode === "tokens") return null;
  const offset = source.getPositionOfLineAndCharacter(Number(row), Number(col));
  if (mode === "references") {
    const items = [];
    for (const { fileName, textSpan } of service.getReferencesAtPosition(file, offset) ?? []) {
      const target = program.getSourceFile(fileName);
      if (target) items.push({ path: fileName, ...target.getLineAndCharacterOfPosition(textSpan.start), length: textSpan.length });
    }
    return { items, truncated: project.truncated };
  }
  if (mode === "hover") {
    const info = service.getQuickInfoAtPosition(file, offset);
    return info ? { signature: ts.displayPartsToString(info.displayParts),
      docs: ts.displayPartsToString(info.documentation), kind: info.kind } : null;
  }
  if (mode === "completion") {
    const kinds = { "local class": "class", "local function": "function", call: "function",
      construct: "constructor", index: "property", getter: "property", setter: "property", accessor: "property",
      "JSX attribute": "property", "enum member": "enumMember", "type parameter": "typeParameter",
      type: "typeParameter", "primitive type": "keyword", const: "constant", let: "variable",
      var: "variable", "local var": "variable", using: "variable", "await using": "variable", parameter: "variable",
      script: "file", directory: "folder", "external module name": "module", alias: "reference", string: "value" };
    const info = service.getCompletionsAtPosition(file, offset, {
      includeCompletionsForModuleExports: false, includeCompletionsWithInsertText: true,
      includeCompletionsWithSnippetText: false,
    });
    const items = (info?.entries ?? []).filter(entry => !entry.hasAction && !entry.isSnippet).map(entry => {
      const item = { label: entry.name, kind: kinds[entry.kind] ?? entry.kind, sortText: entry.sortText,
        insertText: entry.insertText ?? entry.name, filterText: entry.filterText };
      const span = entry.replacementSpan ?? info.optionalReplacementSpan;
      if (span) item.textEdit = { newText: item.insertText, range: {
        start: source.getLineAndCharacterOfPosition(span.start),
        end: source.getLineAndCharacterOfPosition(span.start + span.length),
      } };
      return item;
    });
    return items;
  }
  const [match] = service.getDefinitionAtPosition(file, offset) || [];
  if (!match) return javascript ? memberDefinitions(program, source, offset) : null;
  let target = program.getSourceFile(match.fileName);
  if (!target) {
    const contents = ts.sys.readFile(match.fileName);
    if (contents === undefined) return null;
    target = ts.createSourceFile(match.fileName, contents, ts.ScriptTarget.Latest);
  }
  return { path: match.fileName, ...target.getLineAndCharacterOfPosition(match.textSpan.start),
    length: match.textSpan.length };
}

if (row === "--serve") {
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("line", line => {
    try {
      const { row, col, mode, text, root } = JSON.parse(line);
      console.log(JSON.stringify({ result: query(row, col, mode, text, root) }));
    } catch (error) { console.log(JSON.stringify({ error: error.message })); }
  });
} else {
  console.log(JSON.stringify(query(row, col, mode, input === "buffer" ? fs.readFileSync(0, "utf8") : undefined)));
}
