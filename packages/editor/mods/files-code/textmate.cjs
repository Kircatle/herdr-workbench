// Use the installed VS Code grammars and token theme. No registry or network lookup.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const [file, limit, appearance, input] = process.argv.slice(2);
const apps = ["/Applications", path.join(os.homedir(), "Applications")].flatMap(dir =>
  ["Visual Studio Code", "Cursor"].map(app => path.join(dir, app + ".app/Contents/Resources/app")));
apps.push("/usr/share/code/resources/app", "/usr/share/cursor/resources/app");
function dependency(name) {
  for (const app of apps) {
    const entry = path.join(app, "node_modules", name, "release/main.js");
    if (fs.existsSync(entry)) return entry;
  }
  throw Error(name + " is unavailable");
}
function languageMatch(lang, filePath, firstLine) {
  const name = path.posix.basename(filePath);
  if (lang.filenames?.some(n => n.toLowerCase() === name)) return Infinity;
  for (const pattern of lang.filenamePatterns || []) {
    if (path.posix.matchesGlob?.(pattern.includes("/") ? filePath : name, pattern.toLowerCase()))
      return 10000 + pattern.length;
  }
  let score = -1;
  for (const ext of lang.extensions || [])
    if (name.endsWith(ext.toLowerCase())) score = Math.max(score, ext.length);
  if (score < 0 && firstLine && lang.firstLine) {
    try { if (new RegExp(lang.firstLine).test(firstLine)) return 0; }
    catch { /* Some first-line expressions use Oniguruma syntax. */ }
  }
  return score;
}
async function highlight() {
  const tm = require(dependency("vscode-textmate"));
  const onigPath = dependency("vscode-oniguruma"), onig = require(onigPath);
  await onig.loadWASM(fs.readFileSync(path.join(path.dirname(onigPath), "onig.wasm")));
  const app = apps.find(a => fs.existsSync(path.join(a, "extensions/theme-defaults/themes/dark_plus.json")));
  const extensions = path.join(app, "extensions");
  const userDir = app.toLowerCase().includes("cursor") ? ".cursor" : ".vscode";
  const scopes = new Map(), matches = [];
  const filePath = file.replace(/\\/g, "/").toLowerCase();
  const source = input === "--buffer" ? fs.readFileSync(0, "utf8") : fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").slice(0, +limit);
  const firstLine = source.slice(0, 512).split("\n", 1)[0];
  for (const root of [extensions, path.join(os.homedir(), userDir, "extensions")]) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root)) {
      const folder = path.join(root, dir);
      const manifestPath = path.join(folder, "package.json");
      if (!fs.existsSync(manifestPath)) continue;
      let contributes;
      try { contributes = JSON.parse(fs.readFileSync(manifestPath, "utf8")).contributes; }
      catch { continue; }
      for (const lang of contributes?.languages || []) {
        const score = languageMatch(lang, filePath, firstLine);
        if (score >= 0) matches.push({ id: lang.id, score });
      }
      for (const grammar of contributes?.grammars || []) {
        if (grammar.path && !scopes.has(grammar.scopeName))
          scopes.set(grammar.scopeName, { ...grammar, file: path.resolve(folder, grammar.path) });
      }
    }
  }
  const grammars = [...scopes.values()];
  let baseScope;
  for (const match of matches.sort((a, b) => b.score - a.score)) {
    baseScope = grammars.find(g => g.language === match.id)?.scopeName;
    if (baseScope) break;
  }
  if (!baseScope) {
    console.log(JSON.stringify({source, rows: []}));
    return;
  }
  const themePath = path.join(extensions, "theme-defaults/themes");
  function rules(name) {
    const t = JSON.parse(fs.readFileSync(path.join(themePath, name), "utf8"));
    return [...(t.include ? rules(t.include) : []), ...(t.tokenColors || [])];
  }
  const registry = new tm.Registry({
    theme: { settings: [
      { settings: { foreground: appearance === "dark" ? "#D4D4D4" : "#333333" } },
      ...rules(appearance === "dark" ? "dark_plus.json" : "light_plus.json")
    ] },
    onigLib: Promise.resolve({ createOnigScanner: pats => new onig.OnigScanner(pats), createOnigString: s => new onig.OnigString(s) }),
    loadGrammar: async scope => {
      const g = scopes.get(scope);
      return g && fs.existsSync(g.file) ? tm.parseRawGrammar(fs.readFileSync(g.file,"utf8"),g.file) : null;
    },
  });
  const grammar = await registry.loadGrammar(baseScope), palette = registry.getColorMap();
  let state = tm.INITIAL, depth = 0;
  const rows = source.split("\n").map(line => {
    const {tokens,ruleStack,stoppedEarly} = grammar.tokenizeLine2(line,state,80);
    // A time-limited row may contain only the default foreground. Leave it
    // to the local lexer instead of caching an incomplete set of colors.
    if (stoppedEarly) return null;
    state = ruleStack;
    const row = [];
    for (let i=0; i<tokens.length; i+=2) {
      const meta=tokens[i+1], end=i+2<tokens.length?tokens[i+2]:line.length;
      const start=tokens[i], style=palette[(meta>>>15)&511], type=(meta>>>8)&3;
      if (end<=start) continue;
      if (type !== 0) { row.push([start,end,style,0]); continue; }
      // TextMate coalesces equally colored identifiers and punctuation. Restore hit targets.
      for (const m of line.slice(start,end).matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*|[(){}\[\]]|[^\p{ID_Start}$_(){}\[\]]+/gu)) {
        const a=start+m.index, word=m[0];
        let color=style;
        if ("(){}[]".includes(word) && word.length===1) {
          const opening="({[".includes(word);
          if (!opening) depth=Math.max(0, depth-1);
          color="bracket"+depth%3;
          if (opening) depth++;
        }
        row.push([a,a+word.length,color,/^[\p{ID_Start}$_]/u.test(word)?1:0]);
      }
    }
    return row;
  });
  console.log(JSON.stringify({source, rows}));
}
highlight().catch(e=>{ console.error(e.message);process.exitCode=1; });
