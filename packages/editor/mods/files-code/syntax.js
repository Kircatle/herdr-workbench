// VS Code Dark+ and Light+ token colors mapped onto the editor's semantic scopes.
const dark = {
  keyword: "#569CD6", string: "#CE9178", comment: "#6A9955", function: "#DCDCAA",
  type: "#4EC9B0", number: "#B5CEA8", constant: "#4FC1FF", variable: "#9CDCFE",
  operator: "#D4D4D4", punctuation: "#D4D4D4", boolean: "#569CD6",
  "string.escape": "#D7BA7D", heading: "#569CD6", code: "#CE9178", link: "#3794FF",
};
const light = {
  keyword: "#0000FF", string: "#A31515", comment: "#008000", function: "#795E26",
  type: "#267F99", number: "#098658", constant: "#0070C1", variable: "#001080",
  operator: "#000000", punctuation: "#393A34", boolean: "#0000FF",
  "string.escape": "#EE0000", heading: "#800000", code: "#A31515", link: "#0000FF",
};

export function palette(background) {
  const [r, g, b] = (background.match(/[0-9a-f]{2}/gi) || ["00", "00", "00"]).map(s => parseInt(s, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? light : dark;
}

// Aliases for the grammars bundled with Herdr 0.1.18's Syntect highlighter.
const aliases = {
  pyi: "py", pyw: "py", cjs: "js", mjs: "js", jsx: "js", ts: "js", tsx: "js", cts: "js", mts: "js",
  jsonc: "json", jsonl: "json", ndjson: "json", toml: "ini", lock: "ini", yml: "yaml",
  vue: "html", svelte: "html", htm: "html", svg: "xml", zsh: "sh", bash: "sh",
  zshrc: "sh", bashrc: "sh", zprofile: "sh", env: "sh", makefile: "make", gnumakefile: "make",
  dockerfile: "sh", dockerignore: "txt",
};
export function language(path) {
  const name = path.split(/[\\/]/).pop().toLowerCase();
  if (name.startsWith("dockerfile.")) return "sh";
  if (name.startsWith(".env.")) return "sh";
  const ext = name.split(".").pop();
  return aliases[name] || aliases[ext] || ext;
}

export function sourceColors(background) {
  const p = palette(background);
  const isDark = p === dark;
  return { ...p, module: p.type, control: isDark ? "#C586C0" : "#AF00DB",
    foreground: isDark ? "#D4D4D4" : "#333333", background,
    bracket0: isDark ? "#FFD700" : "#0431FA", bracket1: isDark ? "#DA70D6" : "#319331",
    bracket2: isDark ? "#179FFF" : "#7B3814", hover: isDark ? "#294052" : "#DDEEFF",
    match: isDark ? "#614B24" : "#FFE49A",
    selection: isDark ? "#264F78" : "#ADD6FF", gutter: isDark ? "#858585" : "#6E7681" };
}

// Color the first frame locally. Each match uses UTF-16 offsets, as the file view does.
const pyControl = new Set("from import as if elif else for while try except finally return raise yield break continue with in is and or not pass assert del global nonlocal match case".split(" "));
const pyKeywords = new Set("def class async await lambda True False None".split(" "));
const pyTypes = new Set("int float complex str bytes bytearray memoryview bool list tuple set frozenset dict range object type slice super property classmethod staticmethod enumerate zip map filter reversed".split(" "));
const otherKeywords = new Set("class struct enum interface type trait fn func function let const var static public private protected new this self Self super void int float bool char double long short signed unsigned auto namespace template typename extends implements export default async await true false null nil None package mod mut impl dyn pub val local end then do".split(" "));
const otherControl = new Set("import from as if else elif for while try catch except finally return throw break continue switch case match in of yield defer go use using include".split(" "));
const ident = /^[\p{ID_Start}_$]/u;
const token = /[\p{ID_Start}_$][\p{ID_Continue}$]*|(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z]*|'''|"""|\/\*|\/\/|--|[,#"'`()[\]{}]/gu;
const typeHint = /(?:\bclass\s+|(?:->|:)\s*(?:[\w.]+\[)*)([A-Z][A-Z0-9_]*)(?![\w])|\b([A-Z][A-Z0-9_]*)\s*\(/g;
const allCaps = /[A-Z](?![a-z])/;

// Acronyms can name classes (UUID) as well as values (DEBUG). A declaration,
// constructor call or annotation provides a type hint before Jedi is ready.
export function typeNamesIn(lines, names = new Set()) {
  for (const line of lines) {
    if (!allCaps.test(line)) continue;
    for (const m of line.matchAll(typeHint)) names.add(m[1] || m[2]);
  }
  return names;
}

export function* initialTokens(path, lines, startRow = 0, knownTypes = null) {
  const python = /\.py[wi]?$/i.test(path), lua = /\.lua$/i.test(path);
  const scopes = [{ indent: -1, names: new Map() }];
  const typeNames = knownTypes ?? new Set();
  if (python && !knownTypes) {
    typeNamesIn(lines.length <= 5000 ? lines : lines.slice(startRow, startRow + 500), typeNames);
  }
  let signatureDepth = -1, expectParam = false;
  let terminator = "", blockKind = "", depth = 0;
  for (let row = startRow; row < lines.length; row++) {
    const line = lines[row];
    const spans = [], importFrom = python && /^\s*from\s/.test(line);
    const indent = line.search(/\S/), statement = python && !terminator && !depth && indent >= 0 && line[indent] !== "#";
    if (statement) {
      while (scopes.length > 1 && indent <= scopes[scopes.length-1].indent) scopes.pop();
    }
    let scope = scopes[scopes.length-1];
    let previous = "", pastImport = false, definingFunction = false, m;
    token.lastIndex = 0;
    function endBlock(start) {
      let i = start;
      while ((i = line.indexOf(terminator, i)) >= 0) {
        let slashes = 0;
        for (let n = i - 1; blockKind === "string" && line[n] === "\\" && n >= 0; n--) slashes++;
        if (!(slashes % 2)) {
          const end = i + terminator.length;
          terminator = "";
          return end;
        }
        i++;
      }
      return line.length;
    }
    if (terminator) {
      const end = endBlock(0);
      if (end) spans.push([0, end, blockKind, 0]);
      token.lastIndex = end;
    }
    while ((m = token.exec(line))) {
      const word = m[0], start = m.index;
      let end = token.lastIndex, role, symbol = 0;
      if ((python && word === "#") || (!python && word === "//") || (lua && word === "--")) {
        spans.push([start, line.length, "comment", 0]); break;
      }
      if ((!python && word === "/*") || word === '"' || word === "'" || word === "`"
          || (python && (word === "'''" || word === '"""'))) {
        blockKind = word === "/*" ? "comment" : "string";
        terminator = word === "/*" ? "*/" : word;
        end = endBlock(end);
        if (terminator.length === 1 && terminator !== "`" && !line.endsWith("\\")) terminator = "";
        role = blockKind; token.lastIndex = end;
      } else if ("()[]{}".includes(word)) {
        const open = "([{".includes(word);
        if (!open) {
          if (depth === signatureDepth && word === ")") signatureDepth = -1;
          depth = Math.max(0, depth-1);
        }
        role = "bracket" + depth % 3;
        if (open) depth++;
        if (python && definingFunction && word === "(") {
          signatureDepth = depth; expectParam = true; definingFunction = false;
        }
      } else if (word === ",") {
        if (depth === signatureDepth) expectParam = true;
      } else if (/^\d/.test(word)) {
        role = "number";
      } else if (ident.test(word)) {
        if ((python ? pyControl : otherControl).has(word)) role = "control";
        else if ((python ? pyKeywords : otherKeywords).has(word)) role = "keyword";
        else {
          symbol = 1;
          const next = line.slice(end).match(/^\s*(.)/)?.[1];
          const prefix = line.slice(0,start), member = python && /\.\s*$/.test(prefix);
          const param = python && signatureDepth === depth && expectParam;
          const modulePath = python && importFrom && !pastImport;
          const plainImport = python && /^\s*import\s/.test(line);
          const annotated = python && next === ":" && !prefix.trim();
          const assigned = python && /(?:^|[(,;.])\s*$/.test(prefix) && /^\s*=(?!=)/.test(line.slice(end));
          const uppercase = python && /^[A-Z_][A-Z0-9_]*$/.test(word) && /[A-Z]/.test(word);
          const valueRole = uppercase ? "constant" : "variable";
          let bound;
          if (!member) {
            for (let i = scopes.length - 1; i >= 0 && !bound; i--) bound = scopes[i].names.get(word);
          }
          if (previous === "class" || previous === "interface" || previous === "struct") role = "type";
          else if (["def","function","func","fn"].includes(previous)) role = "function";
          else if (modulePath || plainImport) role = "module";
          else if (param) { role = "variable"; expectParam = false; }
          else if (annotated || assigned) role = valueRole;
          else if (bound) role = bound;
          else if (uppercase) role = typeNames.has(word) ? "type" : "constant";
          else if (/^[A-Z]/.test(word) || (python && !member && pyTypes.has(word))) role = "type";
          else if (next === "(" || (importFrom && pastImport && word.includes("_"))) role = "function";
          else role = "variable";
          if (!member && !modulePath && (param || annotated || (assigned && !depth)
              || role === "function" || plainImport || previous === "class")) scope.names.set(word,role);
          if (python && (previous === "def" || previous === "class")) {
            scope = { indent, names: new Map() };
            scopes.push(scope);
            definingFunction = previous === "def";
          }
        }
        if (word === "import") pastImport = true;
      }
      if (role) spans.push([start,end,role,symbol]);
      previous = word;
    }
    yield spans;
  }
}
