// Use the TypeScript language service and the project's tsconfig / jsconfig.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const [file, row, col, mode, input] = process.argv.slice(1);
const buffer = input === "buffer" ? fs.readFileSync(0, "utf8") : undefined;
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
const service = ts.createLanguageService({
  ...ts.sys,
  getCurrentDirectory: () => config ? path.dirname(config) : dir,
  getCompilationSettings: () => options,
  getDefaultLibFileName: opts => ts.getDefaultLibFilePath(opts),
  getScriptFileNames: () => files, getScriptVersion: () => "0",
  getProjectReferences: () => projectReferences,
  getScriptSnapshot: name => {
    const text = buffer !== undefined && path.resolve(name) === path.resolve(file) ? buffer : ts.sys.readFile(name);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
});
const source = service.getProgram().getSourceFile(file);
const offset = source.getPositionOfLineAndCharacter(Number(row), Number(col));
if (mode === "hover") {
  const info = service.getQuickInfoAtPosition(file, offset);
  console.log(JSON.stringify(info ? { signature: ts.displayPartsToString(info.displayParts),
    docs: ts.displayPartsToString(info.documentation), kind: info.kind } : null));
  process.exit(0);
}
const [match] = service.getDefinitionAtPosition(file, offset) || [];
let result = null;
if (match) {
  const target = service.getProgram().getSourceFile(match.fileName) ||
    ts.createSourceFile(match.fileName, ts.sys.readFile(match.fileName), ts.ScriptTarget.Latest);
  result = { path: match.fileName, ...target.getLineAndCharacterOfPosition(match.textSpan.start),
    length: match.textSpan.length };
}
console.log(JSON.stringify(result));
