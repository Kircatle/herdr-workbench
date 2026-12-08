"""Python syntax spans plus project-aware colors for imported symbols."""
import builtins
import io
import json
import keyword
from pathlib import Path
import sys
import tokenize

CONTROL = set("from import as if elif else for while try except finally return raise yield break continue with in is and or not pass assert del global nonlocal match case".split())
ROLE = {"class": "type", "module": "module", "function": "function", "param": "variable"}


def binding_role(name):
    return ROLE.get(name.type, "constant" if name.name.isupper() else "variable")


def semantic_roles(script, lines):
    """Keep roles tied to occurrences. A component of an import path binds no local name."""
    names = script.get_names(all_scopes=True, definitions=True, references=True)
    roles, bindings = {}, {}
    for name in names:
        pos = name.line, name.column
        if name.is_definition():
            role = binding_role(name)
            roles[pos] = role
            if not lines[name.line - 1][:name.column].rstrip().endswith("."):
                bindings.setdefault(name.name, set()).add(role)
        elif name.type == "module":
            roles[pos] = "module"

    for name in names:
        pos = name.line, name.column
        if pos in roles:
            continue
        line = lines[name.line - 1]
        member = line[:name.column].rstrip().endswith(".")
        candidates = bindings.get(name.name, set())
        if member:
            # An attribute has its own namespace. Look up ambiguous capitalized
            # members so e.g. uuid.UUID and settings.DEBUG retain distinct roles.
            if not name.name[:1].isupper():
                continue
        elif len(candidates) == 1:
            roles[pos] = next(iter(candidates))
            continue
        elif not candidates:
            continue
        targets = name.goto(follow_imports=True, follow_builtin_imports=True)
        if targets:
            roles[pos] = binding_role(targets[0])
    return roles


def colors(text, script):
    lines = text.split("\n")
    # Only non-ASCII lines need a conversion from tokenizer columns to UTF-16.
    offsets = {}
    def col(row, index):
        if lines[row].isascii():
            return index
        if row not in offsets:
            out = [0]
            for ch in lines[row]:
                out.append(out[-1] + (2 if ord(ch) > 65535 else 1))
            offsets[row] = out
        return offsets[row][min(index, len(lines[row]))]

    roles = semantic_roles(script, lines)
    rows = [[] for _ in lines]
    depth = 0
    try:
        for tok in tokenize.generate_tokens(io.StringIO(text).readline):
            first, a = tok.start
            last, b = tok.end
            value = tok.string
            symbol = False
            if tok.type == tokenize.NAME:
                if value in {"True", "False", "None"}:
                    kind = "keyword"
                elif value in CONTROL or keyword.iskeyword(value):
                    kind = "control" if value in CONTROL else "keyword"
                else:
                    symbol = True
                    tail = lines[first-1][b:].lstrip()
                    kind = roles.get(tok.start)
                    if not kind:
                        member = lines[first-1][:a].rstrip().endswith(".")
                        builtin = None if member else getattr(builtins, value, None)
                        if value.isupper() and not tail.startswith("("):
                            kind = "constant"
                        elif value[:1].isupper() or isinstance(builtin, type):
                            kind = "type"
                        elif tail.startswith("(") or callable(builtin):
                            kind = "function"
                        else:
                            kind = "variable"
            elif tok.type == tokenize.OP and value in ("(", "[", "{", ")", "]", "}"):
                if value in (")", "]", "}"):
                    depth = max(0, depth-1)
                kind = "bracket" + str(depth % 3)
                if value in ("(", "[", "{"):
                    depth += 1
            elif tok.type == tokenize.COMMENT:
                kind = "comment"
            elif tok.type == tokenize.STRING or tokenize.tok_name[tok.type].startswith("FSTRING"):
                kind = "string"
            elif tok.type == tokenize.NUMBER:
                kind = "number"
            else:
                continue
            for row in range(first-1, min(last, len(lines))):
                start = col(row, a if row == first-1 else 0)
                end = col(row, b if row == last-1 else len(lines[row]))
                if end > start:
                    rows[row].append([start, end, kind, int(symbol)])
    except (IndentationError, tokenize.TokenError, SyntaxError):
        pass
    return rows


if __name__ == "__main__":
    path, root, limit = Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3])
    text = sys.stdin.buffer.read().decode("utf-8") if "--buffer" in sys.argv[4:] else path.read_text(encoding="utf-8-sig")
    text = text.encode("utf-16-le")[:limit*2].decode("utf-16-le", errors="ignore")
    # -I omits the script directory. Use the sibling provider in the installed mod.
    sys.path.insert(0, str(Path(__file__).parent))
    from definition import python_script
    try:
        options = {"pythonProject": str(root)} if "--project" in sys.argv[4:] else {}
        if "--interpreter" in sys.argv[4:]:
            options["pythonInterpreter"] = sys.argv[sys.argv.index("--interpreter", 4) + 1]
        script = python_script(path, root, text, options)
    except (ValueError, ImportError):
        print("null")
        sys.exit(0)
    print(json.dumps({"source": text, "rows": colors(text, script)}, separators=(",", ":"), ensure_ascii=False))
