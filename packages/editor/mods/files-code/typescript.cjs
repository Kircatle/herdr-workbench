// Use the TypeScript language service and the project's tsconfig / jsconfig.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const [file, row, col, mode, input] = process.argv.slice(1);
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
function projectSettings() {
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
  }
  return { config, options, files, projectReferences };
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
function query(row, col, mode, text) {
  if (text !== buffer) { buffer = text; version++; }
  if (Date.now() - checked > 2000) { project = projectSettings(); checked = Date.now(); }
  const source = service.getProgram().getSourceFile(file);
  if (mode === "tokens") return null;
  const offset = source.getPositionOfLineAndCharacter(Number(row), Number(col));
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
  } else {
    const [match] = service.getDefinitionAtPosition(file, offset) || [];
    let result = null;
    if (match) {
      const target = service.getProgram().getSourceFile(match.fileName) ||
        ts.createSourceFile(match.fileName, ts.sys.readFile(match.fileName), ts.ScriptTarget.Latest);
      result = { path: match.fileName, ...target.getLineAndCharacterOfPosition(match.textSpan.start),
        length: match.textSpan.length };
    }
    return result;
  }
}

if (row === "--serve") {
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("line", line => {
    try {
      const { row, col, mode, text } = JSON.parse(line);
      console.log(JSON.stringify({ result: query(row, col, mode, text) }));
    } catch (error) { console.log(JSON.stringify({ error: error.message })); }
  });
} else {
  console.log(JSON.stringify(query(row, col, mode, input === "buffer" ? fs.readFileSync(0, "utf8") : undefined)));
}
