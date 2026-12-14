import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotaId } from './subscriptions.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const statusline = path.join(here, 'claude-statusline.mjs');
const now = Math.floor(Date.now() / 1000) * 1000;
const five = now / 1000 + 1000;
const week = now / 1000 + 50000;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cache = path.join(home, '.claude', 'statusline', '.usage-cache.json');
  const dir = path.join(home, '.local', 'state', 'herdr-usage', 'quotas');
  function run(args, input = '', { account = '', status = 0 } = {}) {
    const r = spawnSync(process.execPath, args, { cwd: home, encoding: 'utf8', input,
      env: { ...process.env, HOME: home, USERPROFILE: home, PI_HERDR_ACCOUNT: account } });
    assert.equal(r.status, status, r.error?.message || r.stderr);
    assert.equal(r.stderr, '');
    return r.stdout;
  }
  function pi(events, account) {
    // Load only the single file a person copies into Pi. Simulate Pi's two events.
    fs.copyFileSync(path.join(here, 'pi-quotas.js'), path.join(home, 'pi-quotas.mjs'));
    const stdout = run(['--input-type=module', '-e', `
      import extension from './pi-quotas.mjs';
      import { readFileSync } from 'node:fs';
      Date.now = () => ${now};
      const callbacks = {};
      extension({ on: (name, callback) => callbacks[name] = callback });
      for (const event of JSON.parse(readFileSync(0))) {
        const { provider, ...http } = event;
        if (event.data) callbacks.provider_stream_event?.(event);
        else callbacks.after_provider_response?.({ status: 200, ...http }, { model: { provider } });
      }
    `], JSON.stringify(events), { account });
    assert.equal(stdout, '');
  }
  return { home, cache, dir, run, pi };
}

const input = JSON.stringify({ rate_limits: {
  five_hour: { used_percentage: 0, resets_at: five },
  seven_day: { used_percentage: 20.6, resets_at: week },
}, session_id: 'not-for-the-cache' });

test('Claude helper writes just the fields the existing limits poll reads, including 0%', t => {
  const { home, cache, run } = fixture(t);
  assert.equal(run([statusline], input), 'week 21%\n');
  const saved = fs.readFileSync(cache, 'utf8');
  assert.deepEqual(JSON.parse(saved), { fiveHour: 0, fiveHourResets: five * 1000, sevenDay: 21, sevenDayResets: week * 1000 });
  for (const bad of ['{', '{}', '{"rate_limits":{"seven_day":{"used_percentage":null,"resets_at":42}}}']) {
    assert.equal(run([statusline], bad), '');
    assert.equal(fs.readFileSync(cache, 'utf8'), saved);
  }
  const doc = JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--no-state', '--home', home]));
  assert.deepEqual(doc.limits.claude.fiveHour, { pct: 0, resets: five * 1000 });
  assert.equal(doc.limits.claude.week.pct, 21);
  assert.equal(doc.limits.claude.week.resets, week * 1000);
  assert.deepEqual(fs.readdirSync(path.dirname(cache)), ['.usage-cache.json']);
});

test('a custom statusline keeps its display and stdin while the helper supplies the quota cache', t => {
  const { home, cache, run } = fixture(t);
  const old = path.join(home, 'my current display.mjs');
  fs.writeFileSync(old, `import fs from 'node:fs';
    const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
    process.stdout.write("display " + payload.session_id);`);
  const args = [statusline, '--', process.execPath, old];
  assert.equal(run(args, input), 'display not-for-the-cache');
  const first = fs.readFileSync(cache, 'utf8');
  assert.equal(JSON.parse(first).sevenDayResets, week * 1000);
  assert.equal(run(args, '{"session_id":"later"}'), 'display later');
  assert.equal(fs.readFileSync(cache, 'utf8'), first);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'settings.json')), false);
});

test('Claude helper forwards the original input, arguments, status and display even if caching fails', t => {
  const { home, run } = fixture(t);
  fs.writeFileSync(path.join(home, '.claude'), 'block writes');
  const old = path.join(home, 'previous statusline.mjs');
  fs.writeFileSync(old, `import fs from 'node:fs';
    process.stdout.write(process.argv[2] + fs.readFileSync(0));
    process.exitCode = 7;`);
  const arg = 'two words & literal ';
  assert.equal(run([statusline, '--', process.execPath, old, arg], input, { status: 7 }), arg + input);
});

const anthropic = {
  'anthropic-ratelimit-unified-5h-utilization': '0.345',
  'anthropic-ratelimit-unified-5h-reset': String(five),
  'anthropic-ratelimit-unified-7d-utilization': '0',
  'anthropic-ratelimit-unified-7d-reset': String(week),
  'unrelated': 'not-for-the-cache',
};
const codex = {
  'x-codex-primary-used-percent': '67.1', 'x-codex-primary-window-minutes': '10080', 'x-codex-primary-reset-at': String(week),
  'x-codex-secondary-used-percent': '100', 'x-codex-secondary-window-minutes': '300', 'x-codex-secondary-reset-at': String(five),
};
const stream = { type: 'codex.rate_limits', rate_limits: { primary: { window_minutes: 300, used_percent: 5, reset_at: five } } };

test('Pi translates Claude fractions and Codex percentages, preserving a separate profile and WebSocket events', t => {
  const { dir, pi, home, run } = fixture(t);
  pi([{ provider: 'anthropic', headers: anthropic }, { provider: 'openai-codex', headers: codex }]);
  pi([{ provider: 'openai-codex', data: stream }], 'other-1');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['pi-claude.json', 'pi-codex-other-1.json', 'pi-codex.json']);
  const read = name => JSON.parse(fs.readFileSync(path.join(dir, name)));
  const base = { v: 1, source: 'pi', at: now };
  assert.deepEqual(read('pi-claude.json'), { ...base, provider: 'claude',
    fiveHour: { pct: 34.5, resets: five * 1000 }, week: { pct: 0, resets: week * 1000 } });
  assert.deepEqual(read('pi-codex.json'), { ...base, provider: 'codex',
    fiveHour: { pct: 100, resets: five * 1000 }, week: { pct: 67.1, resets: week * 1000 } });
  assert.deepEqual(read('pi-codex-other-1.json'), { ...base, provider: 'codex', account: 'other-1',
    fiveHour: { pct: 5, resets: five * 1000 } });
  const doc = JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--no-state', '--home', home]));
  assert.equal(doc.quotas.length, 3);
  assert.equal(doc.quotas.find(q => q.provider === 'claude').week.pct, 0);
  assert.equal(doc.quotas.find(q => q.account === 'other-1').fiveHour.pct, 5);
});

test('Pi openai accepts both Codex hooks and does not overwrite a reading on an ordinary reply', t => {
  const { dir, pi } = fixture(t);
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'pi-codex.json')));
  pi([{ provider: 'openai', headers: codex }]);
  assert.equal(read().week.pct, 67.1);
  pi([{ provider: 'openai', data: stream }]);
  const prior = read();
  assert.equal(prior.fiveHour.pct, 5);
  pi([{ provider: 'openai', headers: { 'x-codex-turn-state': 'ignored' } },
    { provider: 'openai', headers: codex, status: 401 }]);
  assert.deepEqual(read(), prior);
});

test('Pi keeps direct and bridge Claude logins separate within the same profile', t => {
  const { dir, pi, home, run } = fixture(t);
  const direct = { provider: 'anthropic', headers: { ...anthropic, 'anthropic-ratelimit-unified-7d-utilization': '0.70' } };
  const bridge = { provider: 'claude-bridge', headers: { ...anthropic, 'anthropic-ratelimit-unified-7d-utilization': '0.10' } };
  pi([direct, bridge]);
  pi([bridge, direct], 'work');
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'pi-bridge-claude-work.json', 'pi-bridge-claude.json', 'pi-claude-work.json', 'pi-claude.json',
  ]);
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--home', home])).quotas;
  assert.deepEqual(Object.fromEntries(poll().map(q => [quotaId(q), q.week.pct])), {
    'q:claude:pi:': 70, 'q:claude:pi-bridge:': 10, 'q:claude:pi:work': 70, 'q:claude:pi-bridge:work': 10,
  });
  const { quotaHistory } = JSON.parse(fs.readFileSync(path.join(dir, '..', 'limits.json')));
  assert.deepEqual(quotaHistory['pi:claude:work'].weeks[week * 1000], [[now, 70]]);
  assert.deepEqual(quotaHistory['pi-bridge:claude:work'].weeks[week * 1000], [[now, 10]]);
});

test('Pi ignores model limits, API-only and failed responses, malformed windows, and invalid profile labels', t => {
  const { dir, pi } = fixture(t);
  pi([
    { provider: 'openai-codex', data: { ...stream, metered_limit_name: 'codex_bengalfox' } },
    { provider: 'openai-codex', headers: { ...codex, 'x-codex-limit-name': 'Spark' } },
    { provider: 'openai', headers: { 'x-codex-turn-state': 'ignored' } },
    { provider: 'openai', data: { ...stream, limit_name: 'spark' } },
    { provider: 'anthropic', status: 429, headers: anthropic },
    { provider: 'anthropic', headers: { 'anthropic-ratelimit-requests-limit': '20' } },
    { provider: 'anthropic', headers: { ...anthropic, 'anthropic-ratelimit-unified-5h-utilization': '',
      'anthropic-ratelimit-unified-7d-reset': '1' } },
  ]);
  pi([{ provider: 'anthropic', headers: anthropic }], '../invalid');
  assert.equal(fs.existsSync(dir), false);
});
