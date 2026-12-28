import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[1]


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def blocks(node):
    yield node
    for child in node.get("children", []):
        yield from blocks(child)


class GalleryTests(unittest.TestCase):
    def test_readme_mod_catalog_matches_packages(self):
        readme = (REPO / "README.md").read_text(encoding="utf-8")
        mods = [path for path in (REPO / "packages").glob("*/mods/*") if path.is_dir()]
        links = re.findall(r"\[`?([\w-]+)`?\]\((packages/[\w-]+/mods/[\w-]+)/?\)", readme)
        self.assertCountEqual(links, [(path.name, path.relative_to(REPO).as_posix()) for path in mods])
        self.assertIn(f"{len(mods)} mods", readme)

    def test_recipes_previews_and_shortcuts(self):
        shortcuts = {}
        packages = sorted((REPO / "packages").glob("*/mods"))
        self.assertTrue(packages)
        for folder in [REPO, *(mods.parent for mods in packages)]:
            with self.subTest(folder=folder.name):
                recipe = (folder / "RECIPE.md").read_text(encoding="utf-8")
                self.assertTrue(recipe.startswith("# "))
                self.assertIn("](preview.png)", recipe)
                with (folder / "preview.png").open("rb") as preview:
                    self.assertEqual(preview.read(8), b"\x89PNG\r\n\x1a\n")
                if folder == REPO or not (folder / "keys.json").exists():
                    continue
                for section, bindings in read_json(folder / "keys.json").items():
                    current = shortcuts.setdefault(section, {})
                    self.assertFalse(current.keys() & bindings.keys())
                    current.update(bindings)
        self.assertEqual(shortcuts, read_json(REPO / "keys.json"))


class InstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.xdg = self.home / "config"
        self.env = dict(os.environ, HOME=temp.name, USERPROFILE=temp.name,
                        XDG_CONFIG_HOME=str(self.xdg))
        self.env.pop("HERDR_APP_HOME", None)

    def install(self, *flags):
        command = [sys.executable, str(REPO / "install.py"), *flags]
        return subprocess.run(command, cwd=self.home, env=self.env,
                              capture_output=True, text=True)

    def install_twice(self, profile, *flags):
        for attempt in range(2):
            result = self.install(*flags)
            self.assertEqual(result.returncode, 0, result.stderr)
            if attempt:
                self.assertIn(": 0 files updated", result.stdout)

        keys = read_json(profile / "keys.json")
        self.assertEqual(keys["global"]["cmd-shift-u"], "mod.open:agent-usage")
        layout = read_json(profile / "layouts/code-files.json")
        usage, = [b["content"] for b in blocks(layout) if b["id"] == "usage-side"]
        self.assertEqual(usage["mod"], "agent-usage")
        self.assertEqual(usage["props"]["role"], "side")
        self.assertIs(usage["props"].get("checkOnline", False), "--usage-online" in flags)

    def test_codex_tasks_only_change_the_standard_herdr_launcher(self):
        profile = self.xdg / "herdr-app"
        profile.mkdir(parents=True)
        (profile / "keys.json").write_text("{}")
        path = profile / "programs.json"
        programs = {"codex": {"name": "Codex CLI"}, "gigacode": {"run": ["herdr-gigacode"]}}
        path.write_text(json.dumps({"programs": programs}))
        self.assertNotEqual(self.install("--add", "--codex-tasks").returncode, 0)
        self.install_twice(profile, "--codex-tasks")
        programs["codex"]["run"] = ["codex", "--no-daemon", "-c", "tools.update_plan.enabled=true"]
        self.assertEqual(read_json(path), {"programs": programs})
        self.assertFalse((self.home / ".codex").exists())
        programs["codex"]["run"] = ["my-codex"]
        path.write_text(json.dumps({"programs": programs}))
        result = self.install("--codex-tasks")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Kept custom Codex launcher", result.stdout)
        self.assertEqual(read_json(path), {"programs": programs})

    def test_gallery_add_preserves_shortcuts_and_installs_complete_layout(self):
        profile = self.xdg / "herdr-app"
        profile.mkdir(parents=True)
        keys = {"global": {"cmd-n": "space.new"}, "terminal": {"ctrl-j": "terminal"}}
        (profile / "keys.json").write_text(json.dumps(keys))
        result = self.install("--add")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("cmd-n", result.stdout)
        expected = read_json(REPO / "keys.json")
        expected["global"].update(keys["global"])
        expected["terminal"] = keys["terminal"]
        self.assertEqual(read_json(profile / "keys.json"), expected)
        self.assertEqual({p.name for p in profile.iterdir()}, {"layouts", "mods", "keys.json"})
        self.assertFalse((self.home / ".cursor").exists())

        layout = read_json(profile / "layouts/code-files.json")
        self.assertEqual(layout, read_json(REPO / "layouts/code-files.json"))
        self.assertTrue((profile / layout["preview"]).is_file())
        self.assertIn("files-code", layout["link_handlers"])
        self.assertEqual(layout["terminal_menu"], "agents-limits")
        editor = profile / "mods/files-code"
        for entry in ("media.py", "diagrams.js", "reader.js", "mermaid.cjs", "assets/mermaid/mermaid.min.js.gz",
                      "assets/mermaid/LICENSE.txt", "assets/mermaid/NOTICE.txt"):
            self.assertTrue((profile / "mods/markdown-editor" / entry).is_file())
        self.assertTrue((editor / "link.js").is_file())
        self.assertTrue((editor / "image-preview.js").is_file())
        self.assertTrue(any(rule["kind"] == "file" for rule in read_json(editor / "mod.json")["link_handlers"]))
        used = {b["content"]["mod"] for b in blocks(layout) if "mod" in b.get("content", {})}
        # The menus open these dialogs on demand, outside the layout tree.
        required = (used - {"workspace-chrome"}) | {"new-menu-code", "space-new", "remote"}
        self.assertEqual(expected["global"]["cmd-alt-g"], "mod.open:gitverse")
        for entry in ("pull.svg", "merge.py", "api.js", "branches.js", "project.js", "review.js", "ui.js",
                      "accounts.js", "credentials.py", "hosts.js", "rail.js", "provider.js", "bitbucket.js",
                      "origins.js", "workspace.js", "gitverse-diff.js", "snapshots.js", "batch.js", "published.js",
                      "refresh.js", "sync.js", "comparisons.js", "updates.js",
                      "review-cache.js", "cache-data.js", "cache-owners.js", "cache-store.js", "cache_store.py",
                      "bitbucket-server.js", "github.js", "gitlab.js", "diff-syntax.js", "diff-scroll.js",
                      "review-markdown.js", "review-media.js"):
            self.assertTrue((profile / "mods/gitverse" / entry).is_file(), entry)
        self.assertEqual((editor / "syntax.js").read_bytes(), (profile / "mods/gitverse/syntax.js").read_bytes())
        self.assertEqual({p.name for p in (profile / "mods").iterdir()}, required)
        worktree, = (b for b in blocks(layout) if b["id"] == "worktree-settings")
        self.assertEqual(worktree["content"]["mod"], "worktree-code")
        self.assertTrue(worktree["hidden"])
        self.assertFalse(layout["options"]["worktree_settings"]["set"]["on"][worktree["id"]]["hidden"])
        for entry in ("main.js", "mod.json", "setup.py", "setup.js", "create.js", "settings.js", "rules.js"):
            self.assertTrue((profile / "mods/worktree-code" / entry).is_file(), entry)
        spaces, = (b["content"] for b in blocks(layout) if b["id"] == "spaces")
        self.assertEqual(spaces["mod"], "spaces-sidebar")
        sidebar = profile / "mods/spaces-sidebar"
        for entry in ("model.js", "menu.js", "naming.js", "appearance.js", "marks.js",
                      "stacks.js", "site.svg", "devcontainer.svg", "LICENSE.txt", "NOTICE.txt"):
            self.assertTrue((sidebar / entry).is_file(), entry)
        commands = {item["command"] for item in read_json(sidebar / "mod.json")["palette"]}
        self.assertEqual(commands, {"spaces-sidebar.new-folder", "spaces-sidebar.fold-all",
                                    "spaces-sidebar.unfold-all"})
        agents = profile / "mods/agents-limits"
        for entry in ("unread.js", "attention.js", "agent-pins.js", "agent-menu.js", "agent-row.js",
                      "copy.svg", "clipboard.svg", "select-all.svg",
                      "read.svg", "unread.svg", "tasks.js", "task-data.js", "task-processes.mjs", "task_sources.py",
                      "alias.js", "shortcut.js", "sh.js", "limits.js", "limits.py", "LICENSE.txt", "NOTICE.txt"):
            self.assertTrue((agents / entry).is_file(), entry)
        for entry in ("codex-tasks.mjs", "omp-tasks.ts", "task-reporting.mjs"):
            self.assertFalse((agents / entry).exists(), entry)
        self.assertFalse((agents / "test_task_sources.py").exists())
        commands = {item["command"] for item in read_json(agents / "mod.json")["palette"]}
        self.assertEqual(commands, {"agents-limits.toggle", "agents-limits.next-attention"})
        bindings = read_json(profile / "keys.json")["layout:code-files"]
        self.assertEqual(bindings["cmd-alt-p"], "agents-limits.next-attention")
        for index in range(1, 10):
            self.assertEqual(bindings[f"cmd-alt-{index}"], f"agent.select:{index}")
        for name in required:
            for entry in ("mod.json", "main.js"):
                self.assertTrue((profile / "mods" / name / entry).is_file(), (name, entry))
        assets = profile / "mods/files-code/assets"
        for script in ("references.js", "definition.py", "typescript.cjs"):
            self.assertTrue((assets.parent / script).is_file())
        changes, = (b["content"] for b in blocks(layout) if b["id"] == "changes")
        self.assertEqual(changes, {"mod": "files-code", "props": {"sourceControl": True}})
        panel, = (b for b in blocks(layout) if b["id"] == "panel-body")
        self.assertEqual([b["id"] for b in panel["children"]], ["files", "changes", "search"])
        center, = (b for b in blocks(layout) if b["id"] == "work-center")
        self.assertEqual((center["type"], center["active"]), ("stack", "main"))
        main, reader = center["children"]
        self.assertEqual((main["id"], main["content"]["tab"]), ("main", "active"))
        self.assertEqual(reader["id"], "openspec-reader")
        self.assertEqual(reader["content"], {"mod": "openspec-reader", "props": {"center": True}})
        self.assertEqual(bindings["cmd-alt-o"], "code-tabs.openspec")
        self.assertEqual(expected["mod:openspec-reader"]["cmd-w"], "openspec-reader.dismiss")
        self.assertEqual(expected["global"]["cmd-alt-o"], "mod.open:openspec-reader")
        for entry in ("openspec.svg", "ask.svg", "maximize.svg", "minimize.svg",
                      "ask.js", "data.js", "diff.js", "diff-view.js", "mermaid.js",
                      "launch.js", "launcher.js", "LICENSE.txt"):
            self.assertTrue((profile / "mods/openspec-reader" / entry).is_file(), entry)
        for script in ("source-control.js", "source-git.js", "split-diff.js"):
            self.assertTrue((assets.parent / script).is_file())
        for entry in ("python_env.py", "vscode-icons/theme.json",
                      "vscode-icons/file_type_python.svg", "codicons/symbol-class.svg",
                      "codicons/arrow-up.svg", "codicons/arrow-down.svg", "codicons/close.svg",
                      "codicons/discard.svg", "codicons/go-to-file.svg"):
            self.assertTrue((assets / entry).is_file(), entry)
        search = profile / "mods/project-search"
        for entry in ("editor-menu.js", "comment.js", "comment.svg", "tree-menu.js", "tree-desktop.js", "tree_files.py", "LICENSE.txt", "NOTICE.txt",
                      "assets/open.svg", "assets/copy.svg", "assets/file-plus.svg", "assets/clipboard.svg", "assets/trash.svg"):
            self.assertTrue((editor / entry).is_file(), entry)
        for helper in ("app-config.js", "external-apps.js"):
            self.assertEqual((editor / helper).read_bytes(), (search / helper).read_bytes())
            self.assertEqual((editor / helper).read_bytes(), (sidebar / helper).read_bytes())
        for entry in ("search.js", "fieldkeys.js", "open.svg", "copy.svg", "LICENSE.txt", "NOTICE.txt"):
            self.assertTrue((search / entry).is_file(), entry)
        icons = (search / "project-icons.js").read_bytes()
        for mod in ("files-code", "code-tabs"):
            self.assertEqual(icons, (profile / "mods" / mod / "project-icons.js").read_bytes())

    def test_gallery_add_rejects_name_conflicts_before_writing(self):
        for existing in ("layouts/code-files.json", "mods/agent-usage/main.js"):
            with self.subTest(existing=existing):
                profile = self.home / existing.split("/")[0]
                self.env["HERDR_APP_HOME"] = str(profile)
                original = profile / existing
                original.parent.mkdir(parents=True)
                original.write_text("custom")
                (profile / "keys.json").write_text("{}")
                result = self.install("--add")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Names already in use", result.stderr)
                self.assertEqual({p.relative_to(profile).as_posix(): p.read_text()
                                  for p in profile.rglob("*") if p.is_file()},
                                 {"keys.json": "{}", existing: "custom"})

    def test_fresh_xdg_profile(self):
        profile = self.xdg / "herdr-app"
        profile.mkdir(parents=True)
        (profile / "keys.json").write_text("{}")
        self.install_twice(profile)

        mod = profile / "mods/agent-usage"
        for script in ("collect.mjs", "claude-statusline.mjs"):
            source = REPO / "packages/agent-usage/mods/agent-usage" / script
            self.assertEqual((mod / script).read_bytes(), source.read_bytes())
        for pattern in ("*.test.mjs", "test_history.py", "store-*.json"):
            self.assertEqual(list(profile.rglob(pattern)), [])
        for name in ("data", "layouts/.state", "shared.json", "view.json"):
            self.assertFalse((profile / name).exists())

    def test_explicit_profile_merges_settings_and_cursor_hooks(self):
        profile = self.home / "custom profile"
        profile.mkdir()
        self.env["HERDR_APP_HOME"] = str(profile)
        (profile / "keys.json").write_text('{"global":{"cmd-q":"app.quit"}}')
        (profile / "settings.json").write_text('{"sounds":{"volume":42,"enabled":false}}')
        cursor = self.home / ".cursor"
        cursor.mkdir()
        existing = {"command": "custom-hook"}
        (cursor / "hooks.json").write_text(json.dumps({"hooks": {"stop": [existing]}}))

        self.install_twice(profile, "--settings", "--cursor", "--usage-online")
        self.assertFalse((self.xdg / "herdr-app").exists())
        self.assertEqual(read_json(profile / "keys.json")["global"]["cmd-q"], "app.quit")
        sounds = read_json(profile / "settings.json")["sounds"]
        self.assertEqual(sounds["volume"], 42)
        self.assertIs(sounds["enabled"], True)
        hooks = read_json(REPO / "integrations/cursor/hooks.json")["hooks"]
        hooks["stop"].insert(0, existing)
        self.assertEqual(read_json(cursor / "hooks.json")["hooks"], hooks)
        self.assertTrue((cursor / "herdr-status.py").is_file())


if __name__ == "__main__":
    unittest.main()
