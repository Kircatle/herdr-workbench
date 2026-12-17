import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "../../../../tests/mod-view.mjs";

const wrapper = nativeExec => functionsFrom(new URL("exec.js", import.meta.url), { nativeExec }, ["exec"]).exec;
const collector = fileURLToPath(new URL("collect.mjs", import.meta.url));
const unix = { skip: process.platform === "win32" };

// Use a real shell with only sh on PATH and redirect the system install
// locations into a private tree. Never load the developer's shell profile.
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "agent usage test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync("/bin/sh", join(bin, "sh"));
  const root = join(home, "Applications", "Node.js", "ARM");
  const calls = [];
  const exec = wrapper(async (cmd, args, options) => {
    calls.push({ cmd, options });
    if (cmd === "sh") {
      assert.equal(args[3], "/Applications/Node.js/ARM");
      args[3] = root;
      args[1] = args[1].replaceAll("/opt/homebrew/bin", '"$HOME"/opt/homebrew/bin')
        .replaceAll("/usr/local/bin", '"$HOME"/usr/local/bin');
    }
    const r = spawnSync(cmd, args, { env: { HOME: home, PATH: bin }, cwd: home, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  });
  return { home, root, calls, exec };
}

test("a GUI without node or nvm runs the dashboard and sidebar collectors from the managed ARM package", unix, async t => {
  const { root, calls, exec } = fixture(t);
  const old = join(root, "16", "bin");
  const bin = join(root, "22", "Node.js for ARM", "bin");
  mkdirSync(old, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(old, "node"), "#!/bin/sh\necho v16.20.2\n", { mode: 0o755 });
  symlinkSync(process.execPath, join(bin, "node"));
  const options = { timeout: 5000 };
  for (const extra of [[], ["--limits"]]) {
    const result = await exec("node", [collector, "--no-state", "--no-devcontainers", "--no-quotas", ...extra], options);
    assert.equal(result.code, 0, result.stderr);
    const doc = JSON.parse(result.stdout);
    assert.ok(doc.limits);
    assert.equal(Array.isArray(doc.rows), !extra.length);
  }
  assert.deepEqual(calls.map(c => c.cmd), ["node", "sh", "node", "sh"]);
  assert.ok(calls.every(c => c.options === options));
});

test("a failed nvm default still allows a versioned installation and preserves arguments and child PATH", unix, async t => {
  const { root, home, exec } = fixture(t);
  mkdirSync(join(home, ".nvm"));
  writeFileSync(join(home, ".nvm", "nvm.sh"), "nvm() { return 1; }\n");
  const bin = join(root, "Node v22.16.0 (arm64)", "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  const args = ["it's a path", "$HOME; echo bad", "$(echo bad)", "", "--limits"];
  const result = await exec("node", ["-e", "console.log(JSON.stringify([process.env.PATH.split(':')[0], ...process.argv.slice(1)]))", "--", ...args]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [bin, ...args]);
});

test("the nvm default keeps priority over a managed installation", unix, async t => {
  const { root, home, exec } = fixture(t);
  mkdirSync(join(home, ".nvm"));
  writeFileSync(join(home, ".nvm", "nvm.sh"), 'nvm() { [ "$*" = "use --silent default" ] && export PATH="$NVM_DIR:$PATH"; }\n');
  symlinkSync(process.execPath, join(home, ".nvm", "node"));
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "node"), "#!/bin/sh\necho v18.0.0\n", { mode: 0o755 });
  const result = await exec("node", ["-p", "process.version"]);
  assert.equal(result.stdout.trim(), process.version);
});

test("a missing runtime gives an actionable error even without nvm", unix, async t => {
  const { exec } = fixture(t);
  const result = await exec("node", [collector, "--limits"]);
  assert.equal(result.code, 127);
  assert.match(result.stderr, /Node\.js 18\+ not found.*PATH/);
});

test("only a missing local node executable triggers a second launch", async () => {
  const calls = [];
  const missing = new Error("No such file or directory (os error 2)");
  const timeout = new Error("timed out");
  const exec = wrapper(async (cmd, args) => {
    calls.push(cmd);
    if (args[0] === "missing") throw missing;
    if (args[0] === "timeout") throw timeout;
    return { code: 1 };
  });
  await assert.rejects(exec("node", ["timeout"]), timeout);
  await assert.rejects(exec("node", ["missing"], { on: "box" }), missing);
  await assert.rejects(exec("git", ["missing"]), missing);
  assert.equal((await exec("node", ["collector error"])).code, 1);
  await exec("node", ["missing"]);
  assert.deepEqual(calls, ["node", "node", "git", "node", "node", "sh"]);
});
