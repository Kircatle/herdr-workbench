"""Look up symbols and completions on the machine that owns the file."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from threading import Timer
from urllib.parse import urlsplit
from urllib.request import url2pathname


def project_root(path, fallback, markers):
    for directory in path.parents:
        if any((directory / marker).exists() for marker in markers):
            return directory
    return fallback


def utf16_size(text):
    return len(text.encode("utf-16-le")) // 2


def changed_range(old, new):
    first = len(os.path.commonprefix((old, new)))
    a, b = len(old), len(new)
    while a > first and b > first and old[a - 1] == new[b - 1]:
        a -= 1
        b -= 1

    def position(index):
        line_start = old.rfind("\n", 0, index) + 1
        return {"line": old.count("\n", 0, index), "character": utf16_size(old[line_start:index])}

    return {"range": {"start": position(first), "end": position(a)}, "text": new[first:b]}


def jedi_bundles():
    return (Path.home() / ".vscode/extensions").glob("ms-python.python-*/python_files/lib/jedilsp")


def python_script(path, root, text, options=None):
    # The official VS Code Python extension ships Jedi, including its dependencies.
    try:
        import jedi
    except ImportError:
        bundles = sorted(jedi_bundles(), key=lambda p: p.stat().st_mtime, reverse=True)
        if not bundles:
            raise ValueError("Install Jedi or the VS Code Python extension for Python language tools.")
        sys.path.insert(0, str(bundles[0]))
        import jedi
    options = options or {}
    root = (Path(options["pythonProject"]) if options.get("pythonProject") else
            project_root(path, root, ("pyproject.toml", "setup.py", "setup.cfg", ".git")))
    env = python_interpreter(root, options)
    project = jedi.Project(str(root), environment_path=str(env) if env.is_file() else None,
                           added_sys_path=[str(root), str(root / "src")])
    return jedi.Script(code=text, path=str(path), project=project)


def python_symbol(path, root, line, character, text, mode, options=None):
    script = python_script(path, root, text, options)
    source_line = text.split("\n")[line]
    column = len(source_line.encode("utf-16-le")[:2 * character].decode("utf-16-le"))
    if mode == "references":
        matches = script.get_references(line + 1, column, scope="project")
        return {"items": [
            {"path": str(m.module_path), "line": m.line - 1,
             "character": utf16_size(m.get_line_code()[:m.column]), "length": utf16_size(m.name)}
            for m in matches if m.module_path and m.line and m.column is not None
        ]}
    if mode == "completion":
        items = []
        for match in script.complete(line + 1, column):
            start = column - match.get_completion_prefix_length()
            items.append({"label": match.name, "kind": python_completion_kind(match),
                          "start": utf16_size(source_line[:start])})
        return items
    matches = script.goto(line + 1, column, follow_imports=True, follow_builtin_imports=True)
    if mode == "hover":
        if not matches:
            matches = script.infer(line + 1, column)
        if matches:
            match = matches[0]
            title = match.description
            if match.type in ("class", "function"):
                signatures = match.get_signatures()
                if signatures:
                    title = ("class " if match.type == "class" else "def ") + signatures[0].to_string()
            return {"signature": title.strip(), "kind": match.type,
                    "docs": match.docstring(raw=True).strip(), "origin": match.full_name or ""}
        return None
    for match in matches:
        if match.module_path and match.line and match.column is not None:
            # Jedi columns count Unicode code points. Herdr uses UTF-16.
            declaration = match.get_line_code()
            return {"path": str(match.module_path), "line": match.line - 1,
                    "character": utf16_size(declaration[:match.column]), "name": match.name}


# Jedi reports custom descriptors such as cached_property as functions.
def python_completion_kind(match):
    kind = match.type
    if kind in ("function", "statement"):
        parent = match.parent()
        if parent and parent.type == "class":
            if kind == "statement":
                return "field"
            for line in reversed(match.get_line_code(before=6).splitlines()[:-1]):
                if not line.lstrip().startswith("@"):
                    break
                if re.search(r"(?:^@|\.)(?:\w*_)?(?:classproperty|property)\b", line.strip()):
                    return "property"
            return "method"
    return {"statement": "variable", "instance": "variable", "param": "variable",
            "path": "file"}.get(kind, kind)


LSP_KINDS = ("text", "text", "method", "function", "constructor", "field", "variable",
             "class", "interface", "module", "property", "unit", "value", "enum", "keyword",
             "snippet", "color", "file", "reference", "folder", "enumMember", "constant",
             "struct", "event", "operator", "typeParameter")


# File extensions with built-in language server commands and project markers.
SERVERS = {
    "go": ("go", ["gopls"], ["go.work", "go.mod"]),
    "rs": ("rust", ["rust-analyzer"], ["Cargo.toml"]),
    "swift": ("swift", ["sourcekit-lsp"], ["Package.swift"]),
    "c": ("c", ["clangd", "--completion-parse=always"], ["compile_commands.json", "compile_flags.txt", "CMakeLists.txt"]),
    "cpp": ("cpp", ["clangd", "--completion-parse=always"], ["compile_commands.json", "compile_flags.txt", "CMakeLists.txt"]),
    "lua": ("lua", ["lua-language-server"], [".luarc.json"]),
}
for suffix in ("cc", "cxx", "hpp", "hh", "hxx", "h"):
    SERVERS[suffix] = SERVERS["cpp"]


def executable(name):
    found = shutil.which(name)
    if found:
        return found
    home = Path.home()
    folders = [home / ".local/bin", home / ".local/share/nvim/mason/bin", home / ".cargo/bin",
               Path("/opt/homebrew/bin"), Path("/usr/local/bin")]
    folders.extend(sorted((home / ".nvm/versions/node").glob("v*/bin"),
                          key=lambda p: p.stat().st_mtime, reverse=True))
    return shutil.which(name, path=os.pathsep.join(map(str, folders)))


PYTHON_SERVERS = (("BasedPyright", ["basedpyright-langserver", "--stdio"]),
                  ("Pyright", ["pyright-langserver", "--stdio"]),
                  ("ty", ["ty", "server"]))
PYTHON_MARKERS = ("pyproject.toml", "pyrightconfig.json", "ty.toml")
TS_SERVER = ["typescript-language-server", "--stdio"]
TS_MARKERS = ("tsconfig.json", "jsconfig.json", "package.json")
JS_LANGUAGES = {"js": "javascript", "cjs": "javascript", "mjs": "javascript", "jsx": "javascriptreact",
                "ts": "typescript", "cts": "typescript", "mts": "typescript", "tsx": "typescriptreact"}


def language_spec(ext):
    if ext in ("py", "pyi", "pyw"):
        return "python", PYTHON_MARKERS
    if ext in JS_LANGUAGES:
        return JS_LANGUAGES[ext], TS_MARKERS
    language, _, markers = SERVERS.get(ext, (ext, None, ()))
    return language, markers


def has_typescript():
    node = executable("node")
    if not node:
        return False
    vscode = Path("Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript")
    folders = [Path("/Applications") / vscode, Path.home() / "Applications" / vscode,
               Path("/usr/share/code/resources/app/extensions/node_modules/typescript"),
               Path(node).resolve().parent.parent / "lib/node_modules/typescript"]
    return any((folder / "lib/typescript.js").is_file() for folder in folders)


def server_options(root, file, commands):
    ext = file.suffix.lower().lstrip(".")
    language, markers = language_spec(ext)
    options = []

    def add_command(label, argv):
        options.append({"id": argv[0], "label": label, "available": bool(executable(argv[0])),
                        "server": {"languageId": language, "command": argv}})

    if language == "python":
        for label, argv in PYTHON_SERVERS:
            add_command(label, argv)
        options.append({"id": "builtin:jedi", "label": "Jedi", "available": bool(importlib.util.find_spec("jedi")) or
                        any((p / "jedi/__init__.py").is_file() for p in jedi_bundles()), "server": {"builtin": "jedi"}})
        automatic = next((o["id"] for o in options if o["available"]), None)
        add_command("Python LSP Server", ["pylsp"])
        add_command("Jedi Language Server", ["jedi-language-server"])
    elif ext in JS_LANGUAGES:
        add_command("TypeScript Language Server", TS_SERVER)
        options.append({"id": "builtin:typescript", "label": "TypeScript", "available": has_typescript(),
                        "server": {"builtin": "typescript"}})
        automatic = next((o["id"] for o in options if o["available"]), None)
    elif ext in SERVERS:
        _, argv, _ = SERVERS[ext]
        add_command(argv[0], argv)
        automatic = argv[0] if options[0]["available"] else None
    else:
        automatic = None
    return {"root": str(project_root(file, root, (*markers, ".git")).resolve()), "language": language,
            "options": options, "automatic": automatic, "installed": {name: bool(executable(name)) for name in commands}}


def rpc_send(proc, payload):
    body = json.dumps(dict(jsonrpc="2.0", **payload)).encode()
    proc.stdin.write(f"Content-Length: {len(body)}\r\n\r\n".encode() + body)
    proc.stdin.flush()


class AnalysisPending(ValueError):
    """The server is still updating its view of the project."""


def rpc_response(session, request_id):
    proc = session.proc
    while True:
        length = None
        while True:
            header = proc.stdout.readline()
            if not header:
                raise ValueError("The language server exited before responding.")
            if header in (b"\n", b"\r\n"):
                break
            key, _, value = header.partition(b":")
            if key.lower() == b"content-length":
                length = int(value.strip())
        if not length or length > 32 * 1024 * 1024:
            raise ValueError("Invalid language server response.")
        msg = json.loads(proc.stdout.read(length))
        if "method" in msg:
            if msg["method"] == "experimental/serverStatus" and session.language == "rust":
                session.rust_loading = msg["params"].get("quiescent") is False
            if "id" in msg:
                result = None
                if msg["method"] == "workspace/configuration":
                    result = []
                    for query in msg["params"]["items"]:
                        section = session.settings
                        for part in (query.get("section") or "").split("."):
                            if part:
                                section = section.get(part) if isinstance(section, dict) else None
                        result.append(section)
                rpc_send(proc, {"id": msg["id"], "result": result})
        elif msg.get("id") == request_id:
            if msg.get("error"):
                if request_id != 1 and msg["error"].get("code") == -32801:  # LSP ContentModified
                    raise AnalysisPending(msg["error"]["message"])
                raise ValueError(msg["error"]["message"])
            return msg.get("result")


def file_path(uri):
    target = urlsplit(uri)
    if target.scheme == "file":
        host = "//" + target.netloc if target.netloc and target.netloc != "localhost" else ""
        return url2pathname(host + target.path)


def reference_items(result, path, text, documents):
    """Resolve snippets on the project machine, once per file, preferring open buffers."""
    buffers = {file_path(uri): source for uri, source in documents.items()}
    buffers[str(path)] = text
    # Servers can return the canonical path for an open file under a symlink.
    aliases = {os.path.realpath(name): name for name in buffers}
    by_file = {}
    for item in result["items"]:
        target = item["path"]
        name = aliases.get(target, target)
        by_file.setdefault(name, {})[item["line"], item["character"]] = item["length"]

    items = []
    budget = 768 * 1024  # Also returned via hc exec and JSON stdout in remote projects.
    for name in sorted(by_file, key=lambda name: (name != str(path), name)):
        source = buffers.get(name)
        if source is None:
            target = Path(name)
            try:
                if target.is_file() and target.stat().st_size <= 4 * 1024 * 1024:
                    source = target.read_text(encoding="utf-8-sig")
            except (OSError, UnicodeError):
                pass  # Keep the location even when the file has moved or cannot be read.
        lines = source.split("\n") if source else []
        for (row, col), length in sorted(by_file[name].items()):
            line = lines[row].rstrip("\r") if 0 <= row < len(lines) else ""
            item = {"path": name, "line": row, "character": col, "length": length,
                    "sourceLine": line if len(line) <= 4096 else ""}
            budget -= len(json.dumps(item)) + 2
            if len(items) >= 2000 or budget < 0:
                return {"items": items, "truncated": True}
            items.append(item)
    return {"items": items, "truncated": result.get("truncated", False)}


# The color names match the dark and light editor token palettes.
SEMANTIC_ROLES = {
    "namespace": "module", "module": "module", "type": "type", "class": "type",
    "enum": "type", "interface": "type", "struct": "type", "typeParameter": "type",
    "parameter": "variable", "variable": "variable", "property": "variable", "member": "variable",
    "enumMember": "constant", "event": "function", "function": "function", "method": "function",
    "macro": "function", "decorator": "function", "label": "variable",
    "keyword": "keyword", "modifier": "keyword", "comment": "comment", "string": "string",
    "number": "number", "regexp": "string", "operator": "operator",
}
LEXICAL_ROLES = {"keyword", "modifier", "comment", "string", "number", "regexp", "operator"}


def semantic_rows(data, legend, text):
    lines = text.split("\n")
    rows = [[] for _ in lines]
    types = legend["tokenTypes"]
    modifiers = legend.get("tokenModifiers", [])
    readonly = (1 << modifiers.index("readonly")) if "readonly" in modifiers else 0
    row = column = 0
    line_width = utf16_size(lines[0])
    for offset in range(0, len(data) - 4, 5):
        dr, dc, length, index, flags = data[offset:offset + 5]
        row += dr
        column = dc if dr else column + dc
        if row >= len(lines):
            break
        if dr:
            line_width = utf16_size(lines[row])
        if not 0 <= index < len(types) or not 0 <= column < column + length <= line_width:
            continue
        name = types[index]
        color = SEMANTIC_ROLES.get(name)
        if color:
            if name in ("property", "variable") and flags & readonly:
                color = "constant"
            rows[row].append([column, column + length, color, int(name not in LEXICAL_ROLES)])
    return rows


def python_interpreter(root, options):
    if options.get("pythonInterpreter"):
        interpreter = Path(options["pythonInterpreter"])
        if not interpreter.is_file():
            raise ValueError(f"Python environment is unavailable: {interpreter}. Select another in the status bar.")
        return interpreter
    return root / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


class LspSession:
    def __init__(self):
        self.proc = None
        self.backend = None
        self.documents = {}
        self.version = 0
        self.request_id = 1
        self.completion_context = {}

    def start(self, path, root, provider, options):
        self.started_at = time.time()
        language, argv, markers = provider
        self.language = language
        self.rust_loading = False
        self.backend = (language, tuple(argv))
        binary = executable(argv[0])
        if not binary:
            raise ValueError(f"Could not find {argv[0]} for {language}.")
        options = options or {}
        root = (Path(options["pythonProject"]) if language == "python" and options.get("pythonProject") else
                project_root(path, root, (*markers, ".git")))
        settings = dict(options.get("settings", {}))
        init_options = options.get("initializationOptions")
        env = os.environ.copy()
        if language == "python":
            local_python = python_interpreter(root, options)
            if local_python.is_file():
                chosen = bool(options.get("pythonInterpreter"))
                interpreter = str(local_python)
                python_settings = settings.setdefault("python", {})
                if chosen or "pythonPath" not in python_settings:
                    python_settings["pythonPath"] = interpreter
                if chosen:
                    env["VIRTUAL_ENV"] = str(local_python.parent.parent)
                    env["PATH"] = str(local_python.parent) + os.pathsep + env.get("PATH", os.defpath)
                    if Path(binary).stem == "ty" or argv[-2:] == ["ty", "server"]:
                        # A project's environment.python takes precedence over VIRTUAL_ENV.
                        ty_settings = settings.get("ty") or {}
                        config = ty_settings.get("configuration") or {}
                        environment = {**config.get("environment", {}), "python": interpreter}
                        settings["ty"] = {**ty_settings, "configuration": {**config, "environment": environment}}
                if Path(binary).stem == "pylsp" or "pylsp" in argv:
                    jedi = settings.setdefault("pylsp", {}).setdefault("plugins", {}).setdefault("jedi", {})
                    if chosen or "environment" not in jedi:
                        jedi["environment"] = interpreter
                if Path(binary).stem == "jedi-language-server" or "jedi_language_server" in argv:
                    init_options = dict(init_options or {})
                    workspace = init_options.setdefault("workspace", {})
                    if chosen or "environmentPath" not in workspace:
                        workspace["environmentPath"] = interpreter
        if language == "go":
            settings["gopls"] = {"semanticTokens": True, **settings.get("gopls", {})}
        folder = {"uri": root.as_uri(), "name": root.name}
        # npm language servers use /usr/bin/env node, including in a desktop session
        # where the selected Node installation may be missing from PATH.
        if not shutil.which("node"):
            node = executable("node")
            if node:
                env["PATH"] = str(Path(node).parent) + os.pathsep + env.get("PATH", os.defpath)
        proc = subprocess.Popen([binary, *argv[1:]], cwd=root, env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.proc = proc
        self.settings = settings
        capabilities = {"general": {"positionEncodings": ["utf-16"]}, "workspace": {"configuration": True},
                        "textDocument": {"definition": {"linkSupport": True}, "hover": {"contentFormat": ["markdown", "plaintext"]},
                                         "references": {"dynamicRegistration": False},
                                         "completion": {"contextSupport": True, "completionItemKind": {"valueSet": list(range(1, 26))},
                                                        "completionItem": {"snippetSupport": False, "insertReplaceSupport": True}},
                                         "semanticTokens": {"requests": {"full": True, "range": True}, "formats": ["relative"],
                                                            "tokenTypes": list(SEMANTIC_ROLES), "tokenModifiers": ["readonly"],
                                                            "overlappingTokenSupport": False, "multilineTokenSupport": False}}}
        if language == "rust":
            capabilities["experimental"] = {"serverStatusNotification": True}
        rpc_send(proc, {"id": 1, "method": "initialize", "params": {
            "processId": os.getpid(), "rootUri": folder["uri"], "workspaceFolders": [folder],
            "initializationOptions": init_options, "capabilities": capabilities}})
        offered = rpc_response(self, 1)["capabilities"]
        if offered.get("positionEncoding", "utf-16") != "utf-16":
            raise ValueError("The language server did not negotiate UTF-16 positions.")
        rpc_send(proc, {"method": "initialized", "params": {}})
        if settings:
            rpc_send(proc, {"method": "workspace/didChangeConfiguration", "params": {"settings": settings}})
        self.offered = offered

    def sync(self, path, language, text):
        uri = path.as_uri()
        previous = self.documents.get(uri)
        if previous == text:
            return
        self.version += 1
        sync = self.offered.get("textDocumentSync", 0)
        kind = sync.get("change", 0) if isinstance(sync, dict) else sync
        if previous is None or not kind:
            if previous is not None:
                self.forget(uri)
            elif path.is_file() and path.stat().st_ctime >= self.started_at:
                # Some servers cache imports that were missing when the project opened.
                rpc_send(self.proc, {"method": "workspace/didChangeWatchedFiles", "params": {
                    "changes": [{"uri": uri, "type": 1}]}})
            if len(self.documents) >= 48:
                self.forget(next(iter(self.documents)))
            doc = {"uri": uri, "languageId": language, "version": self.version, "text": text}
            rpc_send(self.proc, {"method": "textDocument/didOpen", "params": {"textDocument": doc}})
        else:
            edit = changed_range(previous, text) if kind == 2 else {"text": text}
            rpc_send(self.proc, {"method": "textDocument/didChange", "params": {
                "textDocument": {"uri": uri, "version": self.version}, "contentChanges": [edit]}})
        self.documents[uri] = text

    def forget(self, uri):
        if self.documents.pop(uri, None) is not None and self.proc and self.proc.poll() is None:
            rpc_send(self.proc, {"method": "textDocument/didClose", "params": {"textDocument": {"uri": uri}}})

    def query(self, path, language, text, mode, line, character):
        self.sync(path, language, text)
        uri = path.as_uri()
        method = mode
        params = {"textDocument": {"uri": uri}}
        if mode == "tokens":
            semantic = self.offered.get("semanticTokensProvider") or {}
            if semantic.get("full") is True or isinstance(semantic.get("full"), dict):
                method = "semanticTokens/full"
            elif semantic.get("range") is True or isinstance(semantic.get("range"), dict):
                method = "semanticTokens/range"
                lines = text.split("\n")
                params["range"] = {"start": {"line": 0, "character": 0},
                                   "end": {"line": len(lines) - 1, "character": utf16_size(lines[-1])}}
            else:
                return None
        else:
            params["position"] = {"line": line, "character": character}
            if mode == "references":
                params["context"] = {"includeDeclaration": True}
            elif mode == "completion":
                trigger = self.completion_context.get("character")
                supported = (self.offered.get("completionProvider") or {}).get("triggerCharacters", [])
                if self.completion_context.get("retrigger"):
                    params["context"] = {"triggerKind": 3}
                elif trigger and trigger in supported:
                    params["context"] = {"triggerKind": 2, "triggerCharacter": trigger}
                else:
                    params["context"] = {"triggerKind": 1}
        retry_until = time.monotonic() + 8
        delay = 0.1
        while True:
            was_loading = self.rust_loading
            self.request_id += 1
            rpc_send(self.proc, {"id": self.request_id, "method": "textDocument/" + method, "params": params})
            try:
                result = rpc_response(self, self.request_id)
                # Pyright can answer the first request from the open file while
                # it is still processing the initial workspace configuration.
                if (mode == "references" and self.request_id == 2 and
                        Path(self.backend[1][0]).stem in ("basedpyright-langserver", "pyright-langserver")):
                    continue
                # rust-analyzer can return an empty lookup before loading the crate graph.
                if (was_loading or self.rust_loading) and mode in ("definition", "references", "hover", "completion"):
                    matches = result.get("items") if mode == "completion" and isinstance(result, dict) else result
                    if not matches:
                        raise AnalysisPending("rust-analyzer is indexing the project. Try again shortly.")
                break
            except AnalysisPending:
                if time.monotonic() >= retry_until:
                    raise
                time.sleep(delay)
                delay = min(0.5, delay * 2)
        if mode == "tokens":
            return semantic_rows((result or {}).get("data", []), semantic["legend"], text)
        locations = result or []
        if mode == "completion":
            return locations
        if mode == "hover":
            # MarkupContent and MarkedString[] carry different rendering rules.
            # Keep the original order, language tags and whitespace for the editor.
            return {"contents": result["contents"]} if result and result.get("contents") else None
        items = []
        for loc in locations if isinstance(locations, list) else [locations]:
            target = file_path(loc.get("targetUri") or loc["uri"])
            if not target:
                continue
            span = loc.get("targetSelectionRange") or loc["range"]
            start = span["start"]
            if mode != "references":
                return {"path": target, **start, "end": span["end"]}
            end = span["end"]
            length = end["character"] - start["character"] if start["line"] == end["line"] else 0
            items.append({"path": target, **start, "length": max(0, length)})
        if mode == "references":
            return {"items": items}

    def abort(self):
        if self.proc:
            self.proc.kill()

    def close(self):
        if self.proc:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
            self.proc.stdin.close()
            self.proc.stdout.close()
        self.proc = None
        self.backend = None
        self.documents.clear()


def lsp_lookup(path, root, line, character, text, provider, mode, options=None, session=None):
    client = session or LspSession()
    deadline = Timer(28, client.abort)
    deadline.daemon = True
    deadline.start()
    try:
        if client.proc and (client.proc.poll() is not None or client.backend != (provider[0], tuple(provider[1]))):
            client.close()
        if not client.proc:
            client.start(path, root, provider, options)
        return client.query(path, provider[0], text, mode, line, character)
    except AnalysisPending:
        # Keep the index and open buffers when the request needs another attempt.
        raise
    except Exception:
        client.close()
        raise
    finally:
        deadline.cancel()
        if session is None:
            client.close()


def completion_items(items, source_line, line, character):
    """Reduce each candidate to one supported, undoable UTF-16 edit on this line."""
    incomplete = isinstance(items, dict) and items.get("isIncomplete", False)
    if isinstance(items, dict):
        items = items["items"]
    encoded = source_line.encode("utf-16-le")
    before = encoded[:2 * character].decode("utf-16-le")
    after = source_line[len(before):]
    word_start = character - utf16_size(re.search(r"[\w$]*$", before)[0])
    word_end = character + utf16_size(re.match(r"[\w$]*", after)[0])
    results = []
    for item in items:
        if item.get("insertTextFormat") == 2 or item.get("additionalTextEdits") or item.get("command"):
            continue
        label = item["label"]
        edit = item.get("textEdit") or {}
        value = edit.get("newText", item.get("insertText", label))
        span = edit.get("range") or edit.get("replace")
        start, end = item.get("start", word_start), word_end
        if span:
            a, b = span["start"], span["end"]
            if a["line"] != line or b["line"] != line:
                continue
            start, end = a["character"], b["character"]
        if not (0 <= start <= character <= end <= len(encoded) // 2) or not value:
            continue
        typed = encoded[2 * start:2 * character].decode("utf-16-le").casefold()
        candidate = (item.get("filterText") or label).strip().casefold()
        if typed and typed not in candidate:
            continue
        detail = item.get("detail") or (item.get("labelDetails") or {}).get("description") or ""
        kind = item.get("kind", "text")
        if isinstance(kind, int):
            kind = LSP_KINDS[kind] if 0 < kind < len(LSP_KINDS) else "text"
        results.append(((not candidate.startswith(typed), candidate.startswith("_"), item.get("sortText", "")),
                        {"label": label.strip(), "filterText": item.get("filterText") or label.strip(),
                         "kind": kind, "detail": " ".join(detail.split())[:100],
                         "text": value, "start": start, "end": end}))
    results.sort(key=lambda pair: pair[0])
    return {"items": [entry for _, entry in results[:256]], "isIncomplete": incomplete or len(results) > 256}


def lookup(path, root, line, character, text, mode, override, extra, buffered, session=None):
    ext = path.suffix.lower().lstrip(".")
    if override and override.get("command"):
        _, markers = language_spec(ext)
        return lsp_lookup(path, root, line, character, text,
                          (override["languageId"], override["command"], markers), mode, override, session)
    if ext in ("py", "pyi", "pyw"):
        for _, argv in PYTHON_SERVERS:
            if not (override or {}).get("builtin") and executable(argv[0]):
                return lsp_lookup(path, root, line, character, text,
                                  ("python", argv, PYTHON_MARKERS), mode, override, session)
        if mode == "tokens":
            return None
        return python_symbol(path, root, line, character, text, mode, override)
    if ext in JS_LANGUAGES:
        if not (override or {}).get("builtin") and executable(TS_SERVER[0]):
            return lsp_lookup(path, root, line, character, text,
                              (JS_LANGUAGES[ext], TS_SERVER, TS_MARKERS), mode, session=session)
        if mode == "tokens" and session is None:
            return None
        node = executable("node")
        if not node:
            if mode == "tokens":
                return None
            raise ValueError("TypeScript language tools require Node.js.")
        helper = extra[0] if extra else Path(__file__).with_name("typescript.cjs").read_text()
        # Remote helpers run from source and cannot use the desktop's type files.
        editor_types = [] if extra else [str(Path(__file__).with_name("gpui-kit.d.ts").absolute())]
        if session is not None:
            if not session.proc or session.proc.poll() is not None or session.backend != "typescript":
                session.close()
                session.backend = "typescript"
                session.proc = subprocess.Popen([node, "-e", helper, str(path), "--serve", *editor_types], cwd=Path.home(),
                                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            timer = Timer(24, session.abort)
            timer.daemon = True
            timer.start()
            try:
                packet = {"row": line, "col": character, "mode": mode, "text": text}
                if mode == "references":
                    packet["root"] = str(project_root(path, root, (*TS_MARKERS, ".git")))
                session.proc.stdin.write(json.dumps(packet).encode() + b"\n")
                session.proc.stdin.flush()
                response = session.proc.stdout.readline()
                if not response:
                    raise ValueError("The TypeScript language service exited.")
                reply = json.loads(response)
                if "error" in reply:
                    raise ValueError(reply["error"])
                return reply["result"]
            finally:
                timer.cancel()
        result = subprocess.run([str(node), "-e", helper, str(path), str(line), str(character), mode,
                                 "buffer" if buffered else "disk", *editor_types], cwd=Path.home(), input=text if buffered else None,
                                capture_output=True, text=True, timeout=24)
        if result.returncode:
            raise ValueError(next(iter(result.stderr.strip().splitlines()), "TypeScript lookup failed."))
        return json.loads(result.stdout)
    return lsp_lookup(path, root, line, character, text, SERVERS[ext], mode, session=session)


def points_to_click(target, path, row, col):
    if not target or target["line"] != row:
        return False
    # The editor sends the start of the name. Some servers (e.g. ty) select
    # the entire attribute expression, including the receiver in self.name.
    start = target["character"]
    end = target.get("end")
    if start != col and not (end and end["line"] == row and start < col < end["character"]):
        return False
    return Path(target["path"]).resolve() == path.resolve()


def document_request(session, request, root, path, override, extra):
    mode = request["mode"]
    path = Path(request.get("path", path))
    if mode == "closeDocument":
        session.forget(path.as_uri())
        return None
    text = request.get("text")
    if text is None:
        text = path.read_text(encoding="utf-8-sig")
    row, col = request.get("line", 0), request.get("character", 0)
    session.completion_context = request.get("context") or {}
    if mode != "tokens":
        lines = text.split("\n")
        if not 0 <= row < len(lines) or (mode != "completion" and request["sourceLine"] != lines[row]):
            raise ValueError("The file changed. Reopen it before jumping.")
    try:
        # Resolve both steps on the project machine in the same session. A
        # modifier click on a definition should not jump back to itself.
        action = "definition" if mode == "navigate" else mode
        result = lookup(path, root, row, col, text, action, override, extra, True, session)
        if action == "definition" and result and result.get("definitions"):
            return {"definitions": True, **reference_items(result, path, text, session.documents)}
        if mode == "navigate" and points_to_click(result, path, row, col):
            mode = "references"
            result = lookup(path, root, row, col, text, mode, override, extra, True, session)
    finally:
        dot = session.completion_context.get("predictedDot")
        if dot is not None and path.as_uri() in session.documents:
            # Other tabs share the Python project, so their imports must see the real buffer.
            encoded = text.encode("utf-16-le")
            index = 2 * dot
            if encoded[index:index + 2] == b".\x00":
                session.sync(path, session.language, (encoded[:index] + encoded[index + 2:]).decode("utf-16-le"))
    if mode == "references":
        return reference_items(result, path, text, session.documents)
    return completion_items(result, lines[row], row, col) if mode == "completion" else result


def main():
    args = sys.argv[1:]
    if args[0] == "--server-options":
        _, root, file, commands = args
        return server_options(Path(root), Path(file), json.loads(commands))
    if args[0] == "--query":
        _, root, file, config, *extra = args
        session = LspSession()
        try:
            return document_request(session, json.load(sys.stdin.buffer), Path(root), Path(file), json.loads(config), extra)
        finally:
            session.close()
    buffered = args[0] == "--buffer"
    if buffered:
        args = args[1:]
    mode, override = "definition", None
    if args[0] == "--server":
        override, args = json.loads(args[1]), args[2:]
    if args[0] == "--tokens":
        root, file = args[1:3]
        return lookup(Path(file).absolute(), Path(root), 0, 0, sys.stdin.buffer.read().decode("utf-8"),
                      "tokens", override, [], True)
    if args[0] == "--complete":
        mode, args = "completion", args[1:]
    elif args[0] == "--hover":
        mode, args = "hover", args[1:]
    root, file, row, col, *extra = args
    path = Path(file).absolute()
    text = sys.stdin.buffer.read().decode("utf-8") if buffered else path.read_text(encoding="utf-8-sig")
    line, character = int(row), int(col)
    lines = text.split("\n")
    if not 0 <= line < len(lines) or (mode != "completion" and lines[line] != extra.pop(0)):
        raise ValueError("The file changed. Reopen it before jumping.")
    result = lookup(path, Path(root), line, character, text, mode, override, extra, buffered)
    return completion_items(result, lines[line], line, character) if mode == "completion" else result


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
