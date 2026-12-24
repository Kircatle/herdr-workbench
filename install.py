"""Install the Workbench layout into a Herdr profile."""

import argparse
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path


REPO = Path(__file__).resolve().parent
LAYOUT = Path("layouts/code-files.json")


def load(path):
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {path}")
    return value


def encode(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def usage_layout():
    layout = load(REPO / LAYOUT)
    nodes = [layout]
    while nodes:
        node = nodes.pop()
        if node["id"] == "usage-side":
            node["content"]["props"]["checkOnline"] = True
            return encode(layout)
        nodes.extend(node.get("children", []))
    raise ValueError("Missing Agent Usage sidebar in code-files.json")


def packaged_mods():
    mods = {}
    for folder in sorted((REPO / "packages").glob("*/mods/*")):
        if not folder.is_dir():
            continue
        if folder.name in mods:
            raise ValueError(f"Duplicate mod: {folder} and {mods[folder.name]}")
        for filename in ("mod.json", "main.js"):
            if not (folder / filename).is_file():
                raise ValueError(f"Missing {folder / filename}")
        mods[folder.name] = folder
    if not mods:
        raise ValueError("No mods found under packages/*/mods/")
    return mods


def build_plan(profile, cursor, args):
    keys_path = profile / "keys.json"
    if not keys_path.is_file():
        raise ValueError(f"Start Herdr once before installing. Expected {keys_path}")
    mods = packaged_mods()
    if args.add:
        targets = [profile / LAYOUT, *(profile / "mods" / name for name in mods)]
        taken = [str(path) for path in targets if path.exists() or path.is_symlink()]
        if taken:
            raise ValueError("Names already in use. Rename the incoming layout or mods "
                             "and their references before copying manually:\n" + "\n".join(taken))

    files = {}
    for name, folder in mods.items():
        for src in folder.rglob("*"):
            if src.name.endswith(".test.mjs") or src.match("test_*.py"):
                continue
            if not src.is_file():
                continue
            if src.suffix in {".js", ".cjs", ".mjs", ".py", ".svg", ".json", ".txt"} or src.name == "mermaid.min.js.gz":
                files[profile / "mods" / name / src.relative_to(folder)] = src.read_bytes()
    files[profile / LAYOUT] = usage_layout() if args.usage_online else (REPO / LAYOUT).read_bytes()
    keys = load(keys_path)
    for section, bindings in load(REPO / "keys.json").items():
        current = keys.setdefault(section, {})
        for key, action in bindings.items():
            if args.add and key in current and current[key] != action:
                print(f"Kept existing shortcut: {section} / {key} (Workbench uses {action})")
                continue
            current[key] = action
    files[keys_path] = encode(keys)
    if args.add:
        return files

    if not any((profile / filename).exists() for filename in ("language-servers.json", "completion-servers.json")):
        files[profile / "language-servers.json"] = b"[]\n"
    notes = profile / "AGENTS.local.md"
    if not notes.exists():
        files[notes] = (REPO / notes.name).read_bytes()
    if args.settings:
        path = profile / "settings.json"
        settings = load(path) if path.exists() else {}
        for key, value in load(REPO / path.name).items():
            if isinstance(value, dict) and isinstance(settings.get(key), dict):
                settings[key].update(value)
            else:
                settings[key] = value
        files[path] = encode(settings)
    if args.cursor:
        integration = REPO / "integrations" / "cursor"
        path = cursor / "hooks.json"
        example = load(integration / path.name)
        config = load(path) if path.exists() else {"version": example["version"]}
        hooks = config.setdefault("hooks", {})
        for event, entries in example["hooks"].items():
            existing = hooks.setdefault(event, [])
            if not isinstance(existing, list):
                raise ValueError(f"Expected a hook list for {event} in {path}")
            existing.extend(hook for hook in entries if hook not in existing)
        files[path] = encode(config)
        files[cursor / "herdr-status.py"] = (integration / "herdr-status.py").read_bytes()
    return files


def codex_launcher(profile):
    path = profile / "programs.json"
    config = load(path) if path.exists() else {}
    entry = config.setdefault("programs", {}).setdefault("codex", {})
    run = ["codex", "--no-daemon", "-c", "tools.update_plan.enabled=true"]
    if "run" in entry and entry["run"] != ["codex", "--no-daemon"]:
        if entry["run"] != run:
            print("Kept custom Codex launcher. To enable plans, add -c tools.update_plan.enabled=true.")
        return {}
    entry["run"] = run
    return {path: encode(config)}


def install(profile, cursor, args):
    plan = build_plan(profile, cursor, args)
    if args.gigacode:
        integration = REPO / "integrations" / "gigacode" / "mods" / "herdr-gigacode"
        installer = integration / "install.js"
        runner = integration / "run-node"
        if not installer.is_file() or not runner.is_file():
            raise ValueError("GigaCode submodule missing or outdated. Run git submodule update --init integrations/gigacode")
        # Keep the integration in the same profile as Workbench.
        env = dict(os.environ, HERDR_APP_HOME=str(profile.resolve()))
        if os.name != "posix":
            raise ValueError(
                "GigaCode hooks require macOS or Linux. For the Windows menu, "
                f"use node {installer.relative_to(REPO).as_posix()} --desktop-only."
            )
        subprocess.run(["/bin/sh", str(runner), str(installer)], env=env, check=True)
    if args.codex_tasks:
        # GigaCode also writes programs.json. Merge into its completed file.
        plan.update(codex_launcher(profile))
    changes = {p: data for p, data in plan.items() if not p.exists() or p.read_bytes() != data}
    originals = [path for path in changes if path.exists()]
    if originals:
        base = profile.parent / "herdr-workbench-backups"
        base.mkdir(parents=True, exist_ok=True)
        backup = Path(tempfile.mkdtemp(prefix="install-", dir=base))
        print(f"Backup: {backup}", flush=True)
        for path in originals:
            root = cursor if cursor in path.parents else profile
            group = "cursor" if root == cursor else "herdr-app"
            copy = backup / group / path.relative_to(root)
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, copy)

    # Rename completed files so the running app only sees complete documents.
    for path, data in changes.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        target = path.resolve() if path.is_symlink() else path
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
            temporary = Path(tmp.name)
        try:
            temporary.write_bytes(data)
            if target.exists():
                temporary.chmod(stat.S_IMODE(target.stat().st_mode))
            os.replace(temporary, target)
        finally:
            if temporary.exists():
                temporary.unlink()
    print(f"{profile}: {len(changes)} files updated")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--add", action="store_true",
                        help="add only the layout, mods and free shortcuts, stopping on name conflicts")
    parser.add_argument("--cursor", action="store_true", help="add Cursor CLI status hooks")
    parser.add_argument("--codex-tasks", action="store_true", help="enable update_plan for Codex launched from Herdr")
    parser.add_argument("--gigacode", action="store_true", help="add the GigaCode launcher and status hooks")
    parser.add_argument("--settings", action="store_true", help="apply the included display and sound settings")
    parser.add_argument("--usage-online", action="store_true",
                        help="enable Codex and Cursor online quota checks for unset Agent Usage preferences")
    args = parser.parse_args()
    if args.add and (args.cursor or args.gigacode or args.codex_tasks or args.settings or args.usage_online):
        parser.error("--add is a standalone gallery install. Omit it for optional integrations and settings.")
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    profile = Path(os.environ.get("HERDR_APP_HOME") or config / "herdr-app").expanduser()
    try:
        install(profile, Path.home() / ".cursor", args)
    except (OSError, ValueError, TypeError, AttributeError, subprocess.CalledProcessError) as error:
        sys.exit(f"Installation stopped: {error}")


if __name__ == "__main__":
    main()
