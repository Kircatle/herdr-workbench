import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { view } from "./mod-view.mjs";

const bindings = JSON.parse(readFileSync(new URL("../keys.json", import.meta.url)))["layout:code-files"];
const mod = new URL("../packages/editor/mods/code-tabs/main.js", import.meta.url);

async function shortcuts(focus, terminals) {
  const calls = [];
  const keys = ["cmd-z", "cmd-shift-z"];
  const done = new Error("end of commands");
  const tabs = view(mod, {
    props: () => ({}), checking: () => false, loadProjectIcons() {}, ScrollHandle: { new() {} },
    focused: () => focus, terminals: () => terminals,
    run: (name, { terminal, keys }) => calls.push([name, terminal, keys]),
    nextCommand() {
      if (!keys.length) throw done;
      const binding = bindings[keys.shift()];
      assert.match(binding, /^code-tabs\./);
      return binding.slice("code-tabs.".length);
    },
  });
  let loop;
  tabs.init({}, { spawn(fn) { loop = fn(); } });
  await assert.rejects(loop, error => error === done);
  return calls;
}

test("Command undo and redo use Control only for the displayed GigaCode terminal", async () => {
  const shell = { address: "t1", state: "live", program: { key: "shell" } };
  for (const identity of [{ program: { key: "gigacode" } }, { report: { app: "gigacode" } }]) {
    const giga = { address: "ssh/t2", state: "live", ...identity };
    assert.deepEqual(await shortcuts({ terminal: "t1", shown: "ssh/t2" }, [shell, giga]), [
      ["terminal.send_key", "ssh/t2", "ctrl-z"],
      ["terminal.send_key", "ssh/t2", "ctrl-shift-z"],
    ]);
    assert.deepEqual(await shortcuts({ terminal: "ssh/t2", shown: "t1" }, [shell, giga]), [
      ["terminal.send_key", "t1", "super-z"],
      ["terminal.send_key", "t1", "super-shift-z"],
    ]);
  }
});

test("undo in an editor or a closed terminal sends no keystrokes", async () => {
  const terminals = [{ address: "t1", state: "exited", program: { key: "gigacode" } }];
  for (const terminal of [null, "t1", "missing"]) {
    assert.deepEqual(await shortcuts({ terminal }, terminals), []);
  }
});
