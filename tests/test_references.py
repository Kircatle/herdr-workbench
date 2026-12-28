import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).resolve().parents[1] / "packages/editor/mods/files-code/definition.py"
spec = importlib.util.spec_from_file_location("definition", HELPER)
provider = importlib.util.module_from_spec(spec)
spec.loader.exec_module(provider)


SERVER = """
import json, sys

while True:
    header = sys.stdin.buffer.readline()
    if not header:
        break
    size = int(header.split(b":")[1])
    sys.stdin.buffer.readline()
    request = json.loads(sys.stdin.buffer.read(size))
    if request["method"] == "initialize":
        assert "references" in request["params"]["capabilities"]["textDocument"]
        result = {"capabilities": {"referencesProvider": True, "textDocumentSync": 2}}
    elif request["method"] == "textDocument/didOpen":
        doc = request["params"]["textDocument"]
        continue
    elif request["method"] == "textDocument/definition":
        result = json.loads(sys.argv[2])
    elif request["method"] == "textDocument/references":
        assert request["params"] == {"textDocument": {"uri": doc["uri"]},
                                     "position": {"line": 0, "character": 4},
                                     "context": {"includeDeclaration": True}}
        result = json.loads(sys.argv[1])
    else:
        continue
    data = json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\\r\\n\\r\\n" % len(data) + data)
    sys.stdout.buffer.flush()
"""


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.path = self.root / "core.py"
        self.path.write_text("def old(): pass\n", encoding="utf-8")
        self.text = 'def setup(): pass\n"😀"; setup()\n'

    def request(self, options, column=4, mode="references", helper=HELPER):
        packet = {"mode": mode, "line": 0, "character": column,
                  "sourceLine": self.text.split("\n")[0], "text": self.text}
        result = subprocess.run([sys.executable, "-IB", str(helper), "--query", str(self.root),
                                 str(self.path), json.dumps(options)], text=True,
                                input=json.dumps(packet), capture_output=True, timeout=35)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_lsp_locations_include_declaration_and_unsaved_text(self):
        def location(uri, line, col):
            return {"uri": uri, "range": {"start": {"line": line, "character": col},
                                         "end": {"line": line, "character": col + 5}}}

        imported = self.root / "a проба.py"
        imported.write_bytes(b"from core import setup\r\nsetup()\r\n")
        declaration = location(self.path.as_uri(), 0, 4)
        rows = [location(imported.as_uri(), 1, 0), location(self.path.as_uri(), 1, 6),
                declaration, declaration, location("untitled:1", 0, 0)]
        result = self.request({"languageId": "python", "command": [sys.executable, "-IB", "-c", SERVER, json.dumps(rows)]})
        self.assertEqual(result, {"truncated": False, "items": [
            {"path": str(self.path), "line": 0, "character": 4, "length": 5, "sourceLine": "def setup(): pass"},
            {"path": str(self.path), "line": 1, "character": 6, "length": 5, "sourceLine": '"😀"; setup()'},
            {"path": str(imported), "line": 1, "character": 0, "length": 5, "sourceLine": "setup()"},
        ]})

    def test_modifier_click_follows_a_use_but_peeks_on_the_declaration(self):
        self.text = "def setup(): return setup()"
        selection = {"start": {"line": 0, "character": 4}, "end": {"line": 0, "character": 9}}
        link = {"targetUri": self.path.as_uri(), "targetSelectionRange": selection,
                "targetRange": {"start": {"line": 0, "character": 0},
                                "end": {"line": 0, "character": len(self.text)}}}
        locations = [{"uri": self.path.as_uri(), "range": selection}]
        server = {"languageId": "python", "command": [sys.executable, "-IB", "-c", SERVER,
                                                      json.dumps(locations), json.dumps([link])]}
        peek = self.request(server, 4, "navigate")
        self.assertEqual(peek["items"][0]["sourceLine"], self.text)
        jump = self.request(server, self.text.rindex("setup"), "navigate")
        self.assertEqual(jump["character"], 4)
        self.assertEqual(self.request(server, 4, "definition"), jump)

    def test_attribute_range_matches_only_in_the_same_file_and_before_the_end(self):
        target = {"path": str(self.path), "line": 2, "character": 8, "end": {"line": 2, "character": 18}}
        self.assertTrue(provider.points_to_click(target, self.path, 2, 13))
        self.assertFalse(provider.points_to_click(target, self.path, 2, 18))
        self.assertFalse(provider.points_to_click(target, self.path, 3, 13))
        self.assertFalse(provider.points_to_click(target, self.root / "other.py", 2, 13))
        self.assertFalse(provider.points_to_click(None, self.path, 2, 13))

    def test_shared_buffer_and_missing_file(self):
        other, missing = self.root / "a.py", self.root / "b.py"
        result = {"items": [{"path": str(p), "line": 0, "character": 0, "length": 5} for p in (other, missing)]}
        data = provider.reference_items(result, self.path, self.text, {other.as_uri(): "setup()"})
        self.assertEqual([item["sourceLine"] for item in data["items"]], ["setup()", ""])

    def test_transport_bounds_and_empty_results(self):
        result = {"items": []}
        self.assertEqual(provider.reference_items(result, self.path, "", {}), {"items": [], "truncated": False})
        result["items"] = [{"path": str(self.path), "line": i, "character": 0, "length": 5} for i in range(2001)]
        short = provider.reference_items(result, self.path, "setup()\n" * 2001, {})
        self.assertEqual(len(short["items"]), 2000)
        self.assertTrue(short["truncated"])
        long = provider.reference_items(result, self.path, ("setup() #" + "😀" * 100 + "\n") * 2001, {})
        self.assertLess(len(json.dumps(long)), 800 * 1024)
        self.assertTrue(long["truncated"])

    @unittest.skipUnless(importlib.util.find_spec("jedi") or any(provider.jedi_bundles()), "Jedi unavailable")
    def test_jedi_includes_imports_but_not_a_local_shadow(self):
        (self.root / "consumer.py").write_text(
            "from core import setup\nsetup()\ndef f(setup): return setup()\n", encoding="utf-8")
        result = self.request({"builtin": "jedi"})
        self.assertEqual([(Path(i["path"]).name, i["line"], i["character"], i["length"]) for i in result["items"]],
                         [("core.py", 0, 4, 5), ("core.py", 1, 6, 5),
                          ("consumer.py", 0, 17, 5), ("consumer.py", 1, 0, 5)])

    @unittest.skipUnless(provider.has_typescript(), "TypeScript unavailable")
    def test_javascript_definitions_for_untyped_mod_methods(self):
        self.path = self.root / "preview.js"
        self.path.write_text("// saved version", encoding="utf-8")
        (self.root / "jsconfig.json").write_text('{"compilerOptions":{"checkJs":true}}', encoding="utf-8")
        (self.root / "main.js").write_text(
            "export class Files {\n  async jump() {}\n  render() {}\n}\n", encoding="utf-8")
        types = self.root / "gpui-kit.d.ts"
        types.write_text('declare module "gpui-kit" {\n  interface Context { notify(): void }\n}\n'
                         'declare module "herdr" { function notify(): void }', encoding="utf-8")
        self.text = """export class Preview {
  constructor(owner) { this.owner = owner }
  render(cx) {
    this.jump = null
    "😀"; this.owner.jump(cx)
    cx?.notify()
    this.owner.render()
    this.render()
    const other = {}
    other.jump()
    this.owner.missing()
    // this.owner.jump()
  }
}
"""
        session = provider.LspSession()
        self.addCleanup(session.close)

        def go(line, name, mode="definition"):
            source = self.text.splitlines()[line]
            request = {"mode": mode, "line": line, "character": provider.utf16_size(source[:source.index(name)]),
                       "sourceLine": source, "text": self.text}
            return provider.document_request(session, request, self.root, self.path, {"builtin": "typescript"}, [])

        jump = {"path": str(self.root / "main.js"), "line": 1, "character": 8, "length": 4}
        self.assertEqual(go(4, "jump"), jump)
        self.assertEqual(go(4, "jump", "navigate"), jump)
        self.assertEqual(go(5, "notify"), {"path": str(types), "line": 1, "character": 22, "length": 6})
        for mode in ("definition", "navigate"):
            matches = go(6, "render", mode)
            self.assertTrue(matches["definitions"])
            self.assertEqual([(Path(item["path"]).name, item["sourceLine"]) for item in matches["items"]],
                             [("preview.js", "  render(cx) {"), ("main.js", "  render() {}")])
        self.assertEqual(go(7, "render"), {"path": str(self.path), "line": 2, "character": 2, "length": 6})
        self.assertIsNone(go(9, "jump"))
        self.assertIsNone(go(10, "missing"))
        self.assertIsNone(go(11, "jump"))

    @unittest.skipUnless(provider.has_typescript(), "TypeScript unavailable")
    def test_mod_prefers_its_own_declarations_and_can_use_the_editors_copy(self):
        editor = self.root / "editor"
        editor.mkdir()
        for script in (HELPER, HELPER.with_name("typescript.cjs")):
            (editor / script.name).write_bytes(script.read_bytes())
        mod = self.root / "sample"
        mod.mkdir()
        (mod / "mod.json").write_text("{}", encoding="utf-8")
        self.path = mod / "main.js"
        self.text = 'import { spaces } from "herdr"; spaces()'
        self.path.write_text(self.text, encoding="utf-8")
        for directory in (editor, mod):
            with self.subTest(directory=directory):
                types = directory / "gpui-kit.d.ts"
                types.write_text('declare module "herdr" { function spaces(): void }', encoding="utf-8")
                result = self.request({"builtin": "typescript"}, self.text.rindex("spaces"), "definition",
                                      helper=editor / HELPER.name)
                self.assertEqual(result["path"], str(types))

    @unittest.skipUnless(provider.has_typescript(), "TypeScript unavailable")
    def test_javascript_esm_import_without_extension(self):
        (self.root / "package.json").write_text('{"type":"module"}', encoding="utf-8")
        (self.root / "lib.js").write_text("export function setup() {}", encoding="utf-8")
        self.path = self.root / "main.js"
        self.text = 'import { setup } from "./lib"; setup()'
        self.path.write_text(self.text, encoding="utf-8")
        self.assertEqual(self.request({"builtin": "typescript"}, self.text.rindex("setup"), "definition"),
                         {"path": str(self.root / "lib.js"), "line": 0, "character": 16, "length": 5})

    @unittest.skipUnless(provider.has_typescript(), "TypeScript unavailable")
    def test_typescript_finds_importers_with_and_without_a_config(self):
        self.path = self.root / "core.js"
        self.path.write_text("export function old() {}\n", encoding="utf-8")
        self.text = 'export function setup() {}\n"😀"; setup()\n'
        (self.root / "consumer.js").write_text(
            'import { setup } from "./core.js";\nsetup();\nfunction f(setup) { setup(); }\n', encoding="utf-8")
        for configured in (False, True):
            with self.subTest(configured=configured):
                if configured:
                    (self.root / "jsconfig.json").write_text("{}", encoding="utf-8")
                result = self.request({"builtin": "typescript"}, 18)
                self.assertEqual([(Path(i["path"]).name, i["line"], i["character"], i["length"]) for i in result["items"]],
                                 [("core.js", 0, 16, 5), ("core.js", 1, 6, 5),
                                  ("consumer.js", 0, 9, 5), ("consumer.js", 1, 0, 5)])
