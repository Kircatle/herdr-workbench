"""Discover virtual environments on the machine holding the project."""
import json
import os
from pathlib import Path
import re
import sys


MARKERS = ("pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile",
           "pyrightconfig.json", "ty.toml", ".python-version", ".venv/pyvenv.cfg", "venv/pyvenv.cfg")


def project_folder(folder, file):
    folder = Path(folder).absolute()
    path = folder / file if file else folder
    start = path.parent if file else folder
    python_file = bool(file) and path.suffix.lower() in (".py", ".pyw", ".pyi")
    for directory in (start, *start.parents):
        if directory == Path.home() and directory != start:
            break
        if any((directory / marker).is_file() for marker in MARKERS):
            return directory.resolve()
        if (directory / ".git").exists():
            if python_file or next(directory.glob("*.py"), None):
                return directory.resolve()
            break
    if python_file:
        return (folder if folder != Path.home() and start.is_relative_to(folder) else start).resolve()
    if folder != Path.home() and next(folder.glob("*.py"), None):
        return folder.resolve()
    return None


def environment(folder):
    cfg = folder / "pyvenv.cfg"
    python = folder / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not cfg.is_file() or not python.is_file() or not os.access(python, os.X_OK):
        return None
    try:
        metadata = cfg.read_text(encoding="utf-8", errors="replace")
    except OSError:
        metadata = ""
    version = re.search(r"^version(?:_info)?\s*=\s*(\d+(?:\.\d+){1,2})", metadata, re.M | re.I)
    # bin/python is commonly a symlink to the system executable. Keep the venv path.
    return {"folder": str(folder), "interpreter": str(python), "name": folder.name,
            "version": version[1] if version else ""}


def main(args):
    op, root, *rest = args
    if op == "project":
        folder = project_folder(root, rest[0] if rest else "")
        return {"root": str(folder), "automatic": environment(folder / ".venv")} if folder else None
    folder = Path(root)
    if op == "list":
        envs = [env for child in folder.iterdir() if (env := environment(child))]
        return sorted(envs, key=lambda e: (e["name"] != ".venv", e["name"].casefold()))
    if op == "select":
        path = folder / Path(rest[0]).expanduser()
        executable = path if path.is_file() else None
        env = environment(Path(os.path.abspath(path.parent.parent if executable else path)))
        if not env or (executable and not executable.samefile(env["interpreter"])):
            raise ValueError("Choose a virtual environment containing pyvenv.cfg and a Python interpreter.")
        return env
    raise ValueError("Unknown environment operation.")


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except (OSError, ValueError) as error:
        sys.exit(str(error))
