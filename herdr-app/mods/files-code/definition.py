"""Resolve a Files selection on the machine that owns the file."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from urllib.parse import unquote, urlsplit


def project_root(path, fallback, markers):
    for directory in path.parents:
        if any((directory / marker).exists() for marker in markers):
            return directory
    return fallback


def utf16_size(text):
    return len(text.encode("utf-16-le")) // 2


def python_script(path, root, text):
    # The official VS Code Python extension ships Jedi, including its dependencies.
    try:
        import jedi
    except ImportError:
        bundles = (Path.home() / ".vscode/extensions").glob("ms-python.python-*/python_files/lib/jedilsp")
        bundles = sorted(bundles, key=lambda p: p.stat().st_mtime, reverse=True)
        if not bundles:
            raise ValueError("Python definitions require Jedi or the VS Code Python extension.")
        sys.path.insert(0, str(bundles[0]))
        import jedi
    root = project_root(path, root, ("pyproject.toml", "setup.py", "setup.cfg", ".git"))
    env = root / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    project = jedi.Project(str(root), environment_path=str(env) if env.is_file() else None,
                           added_sys_path=[str(root), str(root / "src")])
    return jedi.Script(code=text, path=str(path), project=project)


def python_symbol(path, root, line, character, text, hover=False):
    script = python_script(path, root, text)
    source_line = text.split("\n")[line]
    column = len(source_line.encode("utf-16-le")[:2 * character].decode("utf-16-le"))
    matches = script.goto(line + 1, column, follow_imports=True, follow_builtin_imports=True)
    if hover:
        if not matches:
            matches = script.infer(line + 1, column)
        if matches:
            match = matches[0]
            title = match.description
            if match.type in ("class", "function"):
                signatures = match.get_signatures()
                if signatures:
                    title = ("class " if match.type == "class" else "def ") + signatures[0].to_string()
            return {"signature": " ".join(title.split())[:900], "kind": match.type,
                    "docs": match.docstring(raw=True).strip()[:2200], "origin": match.full_name or ""}
        return None
    for match in matches:
        if match.module_path and match.line and match.column is not None:
            # Jedi columns count Unicode code points. Herdr uses UTF-16.
            declaration = match.get_line_code()
            return {"path": str(match.module_path), "line": match.line - 1,
                    "character": utf16_size(declaration[:match.column]), "name": match.name}


# Other installed language servers speak the same definition protocol.
SERVERS = {
    "go": ("go", ["gopls"], ["go.work", "go.mod"]),
    "rs": ("rust", ["rust-analyzer"], ["Cargo.toml"]),
    "swift": ("swift", ["sourcekit-lsp"], ["Package.swift"]),
    "c": ("c", ["clangd"], ["compile_commands.json", "compile_flags.txt", "CMakeLists.txt"]),
    "cpp": ("cpp", ["clangd"], ["compile_commands.json", "compile_flags.txt", "CMakeLists.txt"]),
    "lua": ("lua", ["lua-language-server"], [".luarc.json"]),
}
for suffix in ("cc", "cxx", "hpp", "hh", "hxx", "h"):
    SERVERS[suffix] = SERVERS["cpp"]


def executable(name):
    return (shutil.which(name) or next((str(p) for p in
        [Path.home() / ".local/share/nvim/mason/bin" / name, Path.home() / ".cargo/bin" / name,
         Path("/opt/homebrew/bin") / name, Path("/usr/local/bin") / name] if os.access(p, os.X_OK)), None))


def rpc_send(proc, payload):
    body = json.dumps(dict(jsonrpc="2.0", **payload)).encode()
    proc.stdin.write(f"Content-Length: {len(body)}\r\n\r\n".encode() + body)
    proc.stdin.flush()


def rpc_response(proc, request_id):
    while True:
        length = None
        while True:
            header = proc.stdout.readline()
            if not header:
                raise ValueError("The language server exited before returning a definition.")
            if header in (b"\n", b"\r\n"):
                break
            key, _, value = header.partition(b":")
            if key.lower() == b"content-length":
                length = int(value.strip())
        if not length or length > 32 * 1024 * 1024:
            raise ValueError("Invalid language server response.")
        msg = json.loads(proc.stdout.read(length))
        if "method" in msg:
            if "id" in msg:
                result = ([None] * len(msg["params"]["items"])
                          if msg["method"] == "workspace/configuration" else None)
                rpc_send(proc, {"id": msg["id"], "result": result})
        elif msg.get("id") == request_id:
            if msg.get("error"):
                raise ValueError(msg["error"]["message"])
            return msg.get("result")


def lsp_definition(path, root, line, character, text, provider, hover=False):
    language, argv, markers = provider
    binary = executable(argv[0])
    if not binary:
        raise ValueError(f"{argv[0]} is required for {language} definitions.")
    root = project_root(path, root, (*markers, ".git"))
    folder = {"uri": root.as_uri(), "name": root.name}
    uri = path.as_uri()
    proc = subprocess.Popen([binary, *argv[1:]], cwd=root, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        rpc_send(proc, {"id": 1, "method": "initialize", "params": {
            "processId": os.getpid(), "rootUri": folder["uri"], "workspaceFolders": [folder],
            "capabilities": {"general": {"positionEncodings": ["utf-16"]},
                             "textDocument": {"definition": {"linkSupport": True}, "hover": {"contentFormat": ["markdown", "plaintext"]}}}}})
        rpc_response(proc, 1)
        rpc_send(proc, {"method": "initialized", "params": {}})
        document = {"uri": uri, "languageId": language, "version": 1, "text": text}
        rpc_send(proc, {"method": "textDocument/didOpen", "params": {"textDocument": document}})
        rpc_send(proc, {"id": 2, "method": "textDocument/hover" if hover else "textDocument/definition", "params": {
            "textDocument": {"uri": uri}, "position": {"line": line, "character": character}}})
        locations = rpc_response(proc, 2) or []
        if hover:
            if not locations:
                return None
            contents = locations["contents"]
            blocks = contents if isinstance(contents, list) else [contents]
            parts = [b if isinstance(b, str) else b.get("value", "") for b in blocks]
            import re
            body = "\n\n".join(parts).strip()
            fence = re.search(r"```[^\n]*\n(.*?)```", body, re.S)
            if fence:
                title, docs = fence[1].strip(), (body[:fence.start()] + body[fence.end():]).strip()
            else:
                title, _, docs = body.partition("\n")
            return {"signature": title[:900], "docs": docs.strip()[:2200]}
        for loc in locations if isinstance(locations, list) else [locations]:
            target = urlsplit(loc.get("targetUri") or loc["uri"])
            if target.scheme == "file":
                pos = (loc.get("targetSelectionRange") or loc["range"])["start"]
                return {"path": unquote(target.path), **pos}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def main():
    args = sys.argv[1:]
    buffered = args[0] == "--buffer"
    if buffered:
        args = args[1:]
    hover = args[0] == "--hover"
    root, file, row, col, expected, *extra = args[1:] if hover else args
    path = Path(file).absolute()
    text = sys.stdin.buffer.read().decode("utf-8") if buffered else path.read_text(encoding="utf-8-sig")
    line, character = int(row), int(col)
    lines = text.split("\n")
    if line >= len(lines) or lines[line] != expected:
        raise ValueError("The file changed. Reopen it before jumping.")
    ext = path.suffix.lower().lstrip(".")
    if ext in ("py", "pyi", "pyw"):
        return python_symbol(path, Path(root), line, character, text, hover)
    if ext in ("js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"):
        if executable("typescript-language-server"):
            return lsp_definition(path, Path(root), line, character, text, (
                "javascript" if ext in ("js", "mjs", "cjs") else
                {"tsx": "typescriptreact", "jsx": "javascriptreact"}.get(ext, "typescript"),
                ["typescript-language-server", "--stdio"], ["tsconfig.json", "jsconfig.json", "package.json"]), hover)
        node = executable("node")
        if not node:
            versions = (Path.home() / ".nvm/versions/node").glob("v*/bin/node")
            node = next(iter(sorted(versions, key=lambda p: p.stat().st_mtime, reverse=True)), None)
        if not node:
            raise ValueError("TypeScript definitions require Node.js.")
        helper = extra[0] if extra else Path(__file__).with_name("typescript.cjs").read_text()
        result = subprocess.run([str(node), "-e", helper, str(path), row, col, "hover" if hover else "definition",
                                 "buffer" if buffered else "disk"], cwd=Path.home(), input=text if buffered else None,
                                capture_output=True, text=True, timeout=24)
        if result.returncode:
            raise ValueError(result.stderr.strip().splitlines()[0] or "TypeScript lookup failed.")
        return json.loads(result.stdout)
    return lsp_definition(path, Path(root), line, character, text, SERVERS[ext], hover)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
