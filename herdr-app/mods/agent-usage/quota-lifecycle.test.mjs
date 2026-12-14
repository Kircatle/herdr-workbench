// Real wrappers with short-lived fake CLIs. A collector returning on time does
// not prove that the CLI behind a wrapper stopped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));

function alive(pid) {
  try { process.kill(pid, 0); } catch (e) {
    if (e.code === 'ESRCH') return false;
    throw e;
  }
  // A container's PID 1 may not immediately reap a terminated grandchild.
  if (process.platform === 'linux') {
    try { return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return false;
    }
  }
  return true;
}

async function checkWrappers(t, earlyExit) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-wrapper-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const wrapper = path.join(home, 'quota wrapper.mjs');
  fs.writeFileSync(wrapper, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const name = process.argv.includes('app-server') ? 'codex' : process.argv.includes('--stdio') ? 'copilot' : 'agy';
    if (process.argv[2] === 'worker') {
      process.on('SIGTERM', () => {});
      writeFileSync(join(process.env.HOME, name), String(process.pid));
      setTimeout(() => {}, 25000); // also exit if the test fails
      process.send?.('ready');
    } else {
      const early = process.env.QUOTA_EARLY_EXIT === '1';
      // A Windows Node launcher may take its ordinary children down on
      // exit. Detach from that launcher, keeping the inherited output pipe.
      const worker = spawn(process.execPath, [process.argv[1], 'worker', ...process.argv.slice(2)], {
        detached: early && process.platform === 'win32',
        stdio: early ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
      });
      if (early) worker.once('message', () => {
        worker.disconnect();
        worker.unref();
        process.on('exit', () => writeFileSync(join(process.env.HOME, name + '-exited'), 'yes'));
      });
    }
  `);
  let command = [process.execPath, wrapper];
  if (process.platform === 'win32' && !earlyExit) {
    const cmd = path.join(home, 'quota shim.cmd');
    fs.writeFileSync(cmd, '@echo off\r\n"%QUOTA_TEST_NODE%" "%QUOTA_TEST_WRAPPER%" %*\r\n');
    command = [cmd];
  }
  const env = {
    ...process.env, HOME: home, USERPROFILE: home,
    QUOTA_EARLY_EXIT: earlyExit ? '1' : '0', QUOTA_TEST_NODE: process.execPath, QUOTA_TEST_WRAPPER: wrapper,
    HERDR_USAGE_COPILOT: JSON.stringify(command), HERDR_USAGE_AGY: JSON.stringify(command), HERDR_USAGE_CODEX: JSON.stringify(command),
  };
  const doc = JSON.parse(execFileSync(process.execPath, [collector, '--home', home, '--no-devcontainers',
    '--no-rg', '--no-state', '--agy-quota-network', '--copilot-quota-network', '--codex-quota-network'], { env, timeout: 20000 }));
  assert.equal(doc.limits.copilotOnline, undefined);
  assert.equal(doc.limits.codexOnline, undefined);
  for (const name of ['agy', 'copilot', 'codex']) {
    if (name !== 'codex') assert.equal(doc.limits[name], undefined);
    if (earlyExit) assert.equal(fs.readFileSync(path.join(home, name + '-exited'), 'utf8'), 'yes');
    const pid = Number(fs.readFileSync(path.join(home, name), 'utf8'));
    for (let i = 0; i < 40 && alive(pid); i++) await sleep(50);
    assert.equal(alive(pid), false, name + ' survived its timeout');
  }
}

test('quota timeouts stop Agy, Codex and Copilot behind live wrappers', t => checkWrappers(t, false));
test('quota timeouts stop Agy, Codex and Copilot after the launcher exits', t => checkWrappers(t, true));
