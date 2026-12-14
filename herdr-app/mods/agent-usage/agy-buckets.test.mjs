// Alternate full collections and sidebar polls using only a fixture CLI and home.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { weekView } from './reduce.js';

const script = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const start = Date.parse('2026-11-24T10:00:00Z');
const min = 60_000;
const end = start + 92 * min;

function group(name, pct, resets = end, id = 'weekly-private') {
  return { name, buckets: [{ id, window: 'weekly', remaining_fraction: 1 - pct / 100, reset_time: new Date(resets).toISOString() }] };
}

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-buckets-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const state = path.join(home, 'limits.json');
  const cli = path.join(home, 'test agy.mjs');
  const reply = path.join(home, 'reply.json');
  fs.writeFileSync(cli, "import fs from 'node:fs'; process.stdout.write(fs.readFileSync(process.argv[2]));");
  function run(at, groups, full = false) {
    fs.writeFileSync(reply, JSON.stringify({ status: 'SUCCESS', command: { data: { groups, unrelated: 'omit-private' } } }));
    const output = execFileSync(process.execPath, [
      script, '--home', home, '--state', home, '--no-devcontainers', '--no-rg', '--now', String(at), '--agy-quota-network',
      ...(full ? [] : ['--agy-limits']),
    ], { encoding: 'utf8', env: { ...process.env, HERDR_USAGE_AGY: JSON.stringify([process.execPath, cli, reply]) } });
    assert.doesNotMatch(output, /private|[a-f0-9]{64}/);
    return JSON.parse(output).limits.agy;
  }
  return { state, run, saved: () => JSON.parse(fs.readFileSync(state)) };
}

test('Agy never transfers a dry reading to a live group resetting within three hours', t => {
  const { run, saved } = fixture(t);
  const resets = start + 3 * min;
  const groups = [group('first-private', 100, resets), group('second-private', 20)];
  assert.equal(run(start, groups).week.pct, 100);
  const now = start + 5 * min;
  const next = run(now, groups, true);
  assert.deepEqual(next.week, { pct: 20, resets: end, trail: [[now, 20]], samples: [[now, 20]], restarts: [] });
  assert.deepEqual(next.weeks, [{ resets, peak: 100 }]);
  assert.deepEqual(weekView({ rows: [], agy: next }, now, 'agy').earlier, next.weeks);
  assert.equal(Object.keys(saved().agyBuckets).length, 1);
  assert.deepEqual(run(now + 12 * min, groups).week.restarts, []);
});

test('Equal resets, matching bucket IDs across groups and a change of leader keep distinct histories', t => {
  const { run, saved } = fixture(t);
  const a = pct => group('a-private', pct);
  const b = pct => group('b-private', pct);
  run(start, [a(70), b(20)], true);
  const next = run(start + 5 * min, [b(30), a(10)]);
  assert.deepEqual(next.week.samples, [[start + 5 * min, 30]]);
  assert.equal(next.week.pct, 30);
  const back = run(start + 10 * min, [b(35), a(75)]);
  assert.deepEqual(back.week.samples, [[start, 70], [start + 10 * min, 75]]);
  assert.deepEqual(back.week.restarts, []);
  const other = run(start + 11 * min, [group('a-private', 10, end, 'other-private')]);
  assert.equal(other.week.pct, 10);
  assert.equal(Object.keys(saved().agyBuckets).length, 3);
  assert.doesNotMatch(JSON.stringify(saved()), /private/);
  const after = run(end, [group('a-private', 0, end + 60 * min)]);
  assert.equal(after.week.pct, 0);
  assert.deepEqual(after.weeks, [{ resets: end, peak: 75 }]);
  assert.equal(Object.keys(saved().agyBuckets).length, 1);
});

test('Agy keeps legacy peaks without assigning old or anonymous samples to a new bucket', t => {
  const { run, saved, state } = fixture(t);
  const past = end - 7 * 86400000;
  const old = [[start - min, 90]];
  fs.writeFileSync(state, JSON.stringify({ v: 1, claudeWeeks: {}, codexWeeks: {},
    agyWeeks: { [past]: [[past - min, 58]], [end]: old }, agySamples: { [end]: old } }));
  const current = run(start, [group('a-private', 15)]);
  assert.deepEqual(current.week.samples, [[start, 15]]);
  assert.deepEqual(current.weeks, [{ resets: past, peak: 58 }]);
  assert.deepEqual(saved().agyWeeks[end], old);
  const anonymous = pct => group(undefined, pct, end, null);
  run(start + min, [anonymous(95)]);
  assert.equal(run(start + 2 * min, [anonymous(5)]).week.pct, 5);
  assert.deepEqual(run(end, [group('a-private', 0, end + 60 * min)]).weeks,
    [{ resets: end, peak: 95 }, { resets: past, peak: 58 }]);
});

test('Agy bounds live bucket history and retained resets even when identifiers change on every poll', t => {
  const { run, saved } = fixture(t);
  for (let i = 0; i < 17; i++) run(start + i * min, [group('rotating-private-' + i, 20, end + i * min)]);
  const { agyBuckets, agyWeeks } = saved();
  assert.equal(Object.keys(agyBuckets).length, 16);
  assert.equal(Object.keys(agyWeeks).length, 12);
  assert.ok(Object.values(agyBuckets).every(b => b.at > start));
});
