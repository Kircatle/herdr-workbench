// Modified for Herdr Workbench. See NOTICE.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { functionsFrom, view } from '../../../../tests/mod-view.mjs';

// Only the tests that create a fixture connection require a read-only-capable node:sqlite.
async function fixtureDatabase() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) return;
  const emit = process.emitWarning;
  process.emitWarning = function (warning, type, ...args) {
    if ((type?.type ?? type ?? warning?.name) === 'ExperimentalWarning' && /sqlite/i.test(String(warning))) return;
    return emit.call(this, warning, type, ...args);
  };
  try { return (await import('node:sqlite')).DatabaseSync; }
  catch (e) { if (e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw e; }
  finally { process.emitWarning = emit; }
}
const DatabaseSync = await fixtureDatabase();
const fixture = DatabaseSync ? test : test.skip;

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const now = new Date(2026, 10, 24, 12).getTime();
const day = 86_400_000;
const recent = now - 60_000;
const project = '/work/code/alpha';
const windowsProject = 'C:/work/code/beta';
const hasCli = spawnSync('sqlite3', ['-version']).status === 0;
const date = ms => new Date(ms).toISOString();
const v2Events = `
  CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT, title TEXT, parent_id TEXT, fork_session_id TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
  CREATE TABLE event(id TEXT, aggregate_id TEXT, type TEXT, created INTEGER, data TEXT);`;
const v2 = v2Events + 'CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);';
const v1 = `
  CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT, title TEXT, parent_id TEXT, time_created INTEGER);
  CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, data TEXT);`;
const v2WithSeq = v2 + 'ALTER TABLE session_message ADD seq INTEGER; ALTER TABLE event ADD seq INTEGER;';

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function homeOf(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-opencode-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const dbFile = home => path.join(home, '.local', 'share', 'opencode', 'opencode.db');
function database(file, schema, write) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try { db.exec(schema); write?.(db); } finally { db.close(); }
}
function session(db, id, { dir = project, title = null, parent = null, fork = null, model = null, start = now - 20 * day } = {}) {
  db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?)')
    .run(id, dir, title, parent, fork, model && JSON.stringify({ id: model }), start, recent);
}
function message(db, sid, id, { ts = recent, seq, type = 'assistant', model = 'paid', tokens = { input: 10 }, cost = 0, created = ts } = {}) {
  db.prepare('INSERT INTO session_message(id, session_id, type, time_created, data) VALUES(?,?,?,?,?)').run(id, sid, type, ts,
    JSON.stringify({ model: { id: model }, time: { created }, tokens, cost }));
  if (seq != null) db.prepare('UPDATE session_message SET seq = ? WHERE id = ?').run(seq, id);
}
function event(db, sid, id, { ts = recent, seq, model, source = 'compaction', type = 'session.usage.recorded.1', tokens = { input: 20 }, cost = 0.2 } = {}) {
  db.prepare('INSERT INTO event(id, aggregate_id, type, created, data) VALUES(?,?,?,?,?)').run(id, sid, type, ts,
    JSON.stringify({ source, model: model ? { id: model } : undefined, tokens, cost }));
  if (seq != null) db.prepare('UPDATE event SET seq = ? WHERE id = ?').run(seq, id);
}
function location(db, sid, id, ts, dir, { previous, seq, type = 'session.moved.1' } = {}) {
  const data = JSON.stringify({ location: { directory: dir }, previous: { location: { directory: previous } } });
  if (type === 'location-switched') {
    db.prepare('INSERT INTO session_message(id, session_id, type, time_created, data) VALUES(?,?,?,?,?)').run(id, sid, type, ts, data);
    if (seq != null) db.prepare('UPDATE session_message SET seq = ? WHERE id = ?').run(seq, id);
  } else {
    db.prepare('INSERT INTO event(id, aggregate_id, type, created, data) VALUES(?,?,?,?,?)').run(id, sid, type, ts, data);
    if (seq != null) db.prepare('UPDATE event SET seq = ? WHERE id = ?').run(seq, id);
  }
}
function legacy(db, sid, id, ts, cwd = project, role = 'assistant') {
  db.prepare('INSERT INTO message VALUES(?,?,?,?)').run(id, sid, ts, JSON.stringify({ role, modelID: 'legacy', path: { cwd },
    time: { created: ts }, tokens: { input: 11, output: 5, reasoning: 3, cache: { read: 2, write: 1 } }, cost: 0.1 }));
}
function twoModels(db) {
  session(db, 'root', { title: 'Root session' });
  session(db, 'worker', { parent: 'root', dir: windowsProject });
  message(db, 'root', 'one', { tokens: { input: 30, output: 6, reasoning: 4, cache: { read: 80, write: 10 } }, cost: 1.25 });
  message(db, 'worker', 'two', { model: 'subscription', tokens: { input: 10, output: 50, reasoning: 10 } });
}
function run(home, { args = [], env = {}, explicitHome = true, nodeArgs = [] } = {}) {
  const r = spawnSync(process.execPath, [...nodeArgs, collector, '--no-devcontainers', '--no-rg', '--now', String(now), '--no-state',
    ...(explicitHome ? ['--home', home] : []), ...args], {
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, COPILOT_HOME: '', COPILOT_CACHE_HOME: '',
      XDG_CACHE_HOME: home, LOCALAPPDATA: home, XDG_DATA_HOME: '', OPENCODE_DB: '', HERDR_USAGE_SQLITE: '', ...env },
  });
  assert.equal(r.status, 0, r.error?.message || r.stderr);
  assert.equal(r.stderr, '');
  return JSON.parse(r.stdout);
}
const sums = r => [r.n, r.in, r.out, r.cr, r.cw, r.cost];
const stable = doc => { const copy = structuredClone(doc); delete copy.took.ms; return copy; };
const srcOf = doc => doc.took.sources.find(s => s.agent === 'opencode');
async function reductions() {
  const { prepare, rangeView } = await import('./reduce.js');
  return { dataOf: doc => prepare([{ machine: null, doc }], now), week: data => rangeView(data, 'week', null, now, []) };
}

fixture('V2 replies keep uncached input, reasoning, cache and reported USD, and count the root session once', async t => {
  const { dataOf, week } = await reductions();
  const home = homeOf(t);
  database(dbFile(home), v2, db => {
    twoModels(db);
    message(db, 'worker', 'two', { model: 'subscription' });
    message(db, 'root', 'blank', { tokens: {} });
    message(db, 'root', 'user', { type: 'user' });
  });
  const doc = run(home);
  const size = fs.statSync(dbFile(home)).size;
  assert.deepEqual(srcOf(doc), { agent: 'opencode', where: 'host', box: null, files: 1, bytes: size });
  assert.equal(doc.took.bytes, size);
  assert.equal(doc.took.files, 1);
  assert.equal(doc.rows.length, 2);
  const paid = doc.rows.find(r => r.model === 'paid'), free = doc.rows.find(r => r.model === 'subscription');
  assert.deepEqual(sums(paid), [1, 30, 10, 80, 10, 1.25]);
  assert.deepEqual(sums(free), [1, 10, 60, 0, 0, null]);
  assert.deepEqual([paid.project, paid.sub, free.project, free.sub], [project, false, windowsProject, true]);
  assert.deepEqual(doc.sessions.map(s => [s.agent, s.project, s.n]), [['opencode', project, 1]]);
  assert.deepEqual(doc.top.map(s => [s.sessionId, s.title, s.project, s.n, s.tok, s.sub, s.cost]),
    [['root', 'Root session', project, 2, 200, 0.35, 1.25]]);
  assert.deepEqual(week(dataOf(doc)).byAgent.opencode.models.map(m => [m.id, m.priced]), [['paid', true], ['subscription', false]]);
});

fixture('V2 compaction is charged once from usage events with event, session, dominant or unknown model', t => {
  const home = homeOf(t);
  database(dbFile(home), v2, db => {
    session(db, 'main', { model: 'session-model' });
    message(db, 'main', 'same-id', { model: 'assistant-model' });
    message(db, 'main', 'completed', { type: 'compaction', cost: 9 });
    event(db, 'main', 'same-id', { ts: 0, tokens: { input: 9, output: 3, reasoning: 4, cache: { read: 6, write: 2 } } });
    event(db, 'main', 'same-id');
    event(db, 'main', 'new-version', { type: 'session.usage.recorded.2', model: 'event-model' });
    event(db, 'main', 'title', { source: 'title' });
    event(db, 'main', 'unrelated', { type: 'session.closed.1' });
    session(db, 'fallback');
    message(db, 'fallback', 'small', { model: 'small', tokens: { input: 1 } });
    message(db, 'fallback', 'large', { model: 'dominant', tokens: { input: 30 } });
    event(db, 'fallback', 'compress');
    session(db, 'only');
    event(db, 'only', 'only-event', { tokens: {}, cost: 0.6 });
  });
  const doc = run(home), models = Object.fromEntries(doc.rows.map(r => [r.model, sums(r)]));
  assert.deepEqual(models, { 'assistant-model': [1, 10, 0, 0, 0, null], 'session-model': [0, 9, 7, 6, 2, 0.2],
    'event-model': [0, 20, 0, 0, 0, 0.2], dominant: [1, 50, 0, 0, 0, 0.2], small: [1, 1, 0, 0, 0, null], unknown: [0, 0, 0, 0, 0, 0.6] });
  assert.equal(doc.top.find(s => s.sessionId === 'main').n, 1);
  assert.equal(doc.top.find(s => s.sessionId === 'main').first, recent);
});

for (const projected of [true, false]) {
  const source = projected ? 'location-switched' : 'durable events only';
  fixture(source + ' preserves settled replies, compaction and child-only session days after a move', t => {
    const home = homeOf(t), file = dbFile(home), state = path.join(home, 'state'), args = ['--state', state];
    const before = '/work/code/before', after = '/work/code/after', child = '/work/code/child';
    const old = now - 12 * day;
    database(file, v2WithSeq, db => {
      session(db, 'root', { dir: before, model: 'paid' });
      session(db, 'child', { dir: child, parent: 'root' });
      if (!projected) location(db, 'root', 'created', old - 1, before, { type: 'session.created.1', seq: 0 });
      message(db, 'root', 'old', { ts: old, seq: 1, tokens: { input: 100 }, cost: 1 });
      event(db, 'root', 'old-compact', { ts: old, seq: 2 });
      // A child's sequence can be ahead of a later move in its parent's sequence.
      message(db, 'child', 'child-only', { ts: old + day, seq: 80 });
      event(db, 'root', 'compact-only', { ts: old + 2 * day, seq: 3 });
    });
    const saved = run(home, { args });
    assert.deepEqual(saved.rows.map(r => [r.project, r.n, r.in, r.cost]),
      [[before, 1, 120, 1.2], [child, 1, 10, null], [before, 0, 20, 0.2]]);
    assert.deepEqual(saved.sessions.map(s => [s.d, s.project, s.n]),
      [[saved.rows[0].d, before, 1], [saved.rows[1].d, before, 1]]);
    const history = () => JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
    const settled = history();
    database(file, '', db => {
      db.prepare('UPDATE session_v2 SET directory = ? WHERE id = ?').run(after, 'root');
      location(db, 'root', 'moved', recent - 1, after, { seq: 4 });
      if (projected) location(db, 'root', 'switch', recent - 1, after, { type: 'location-switched', previous: before, seq: 4 });
      message(db, 'root', 'new', { ts: recent, seq: 5, cost: 0.5 });
    });
    const moved = run(home, { args });
    assert.deepEqual(moved.rows.slice(0, -1), saved.rows);
    assert.deepEqual(moved.sessions.slice(0, -1), saved.sessions);
    assert.deepEqual([moved.rows.at(-1).project, ...sums(moved.rows.at(-1))], [after, 1, 10, 0, 0, 0, 0.5]);
    assert.deepEqual([moved.sessions.at(-1).d, moved.sessions.at(-1).project, moved.sessions.at(-1).n],
      [moved.rows.at(-1).d, after, 1]);
    assert.deepEqual(moved.top.map(s => [s.sessionId, s.project, s.n, s.tok, s.cost]), [['root', after, 3, 160, 1.9]]);
    assert.deepEqual(history().rows, settled.rows);
    assert.deepEqual(history().sessions, settled.sessions);
  });

  fixture(source + ' resolves replies and compaction on either side of a move in the same millisecond', t => {
    const home = homeOf(t), before = '/work/code/before', after = '/work/code/after';
    database(dbFile(home), v2WithSeq, db => {
      session(db, 'root', { dir: after });
      location(db, 'root', 'created', recent - 1, before, { type: 'session.created.1' });
      const type = projected ? 'location-switched' : 'session.moved.1';
      location(db, 'root', 'switch', recent, after, { type, previous: before, seq: 2 });
      message(db, 'root', 'earlier', { seq: 0, model: 'before-reply' });
      event(db, 'root', 'compact-earlier', { seq: 1, model: 'before-compact' });
      event(db, 'root', 'compact-later', { seq: 3, model: 'after-compact' });
      message(db, 'root', 'later', { seq: 4, model: 'after-reply' });
      message(db, 'root', 'unsequenced', { model: 'no-seq' });
    });
    const doc = run(home);
    assert.deepEqual(Object.fromEntries(doc.rows.map(r => [r.model, r.project])), {
      'before-reply': before, 'before-compact': before, 'after-compact': after, 'after-reply': after, 'no-seq': after,
    });
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[after, 1], [before, 1]]);
  });
}

fixture('a later location-switched message preserves settled usage from an event-only move', t => {
  const home = homeOf(t), file = dbFile(home), state = path.join(home, 'state'), args = ['--state', state];
  const a = '/work/code/a', b = '/work/code/b', c = '/work/code/c';
  database(file, v2WithSeq, db => {
    session(db, 'root', { dir: b });
    location(db, 'root', 'created', now - 20 * day, a, { type: 'session.created.1', seq: 0 });
    message(db, 'root', 'old', { ts: now - 12 * day, seq: 1, tokens: { input: 100 } });
    location(db, 'root', 'first-move', now - 10 * day, b, { seq: 2 });
    message(db, 'root', 'middle', { ts: now - 8 * day, seq: 3, tokens: { input: 50 } });
  });
  const saved = run(home, { args });
  assert.deepEqual(saved.rows.map(r => [r.project, r.n, r.in]), [[a, 1, 100], [b, 1, 50]]);
  assert.deepEqual(saved.sessions.map(s => [s.project, s.n]), [[a, 1], [b, 1]]);
  const history = () => JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  const settled = history();
  database(file, '', db => {
    db.prepare('UPDATE session_v2 SET directory = ? WHERE id = ?').run(c, 'root');
    location(db, 'root', 'second-move', recent - 1, c, { seq: 4 });
    location(db, 'root', 'switch', recent - 1, c, { type: 'location-switched', previous: b, seq: 4 });
    message(db, 'root', 'new', { seq: 5, tokens: { input: 1 } });
  });
  const moved = run(home, { args });
  assert.deepEqual(moved.rows.map(r => [r.project, r.n, r.in]), [[a, 1, 100], [b, 1, 50], [c, 1, 1]]);
  assert.deepEqual(moved.sessions.map(s => [s.project, s.n]), [[a, 1], [b, 1], [c, 1]]);
  const rescanned = history();
  assert.deepEqual(rescanned.rows, settled.rows);
  assert.deepEqual(rescanned.sessions, settled.sessions);
});

fixture('a move still locates new replies after a revert deletes its location-switched message', t => {
  const home = homeOf(t), a = '/work/code/a', b = '/work/code/b', c = '/work/code/c';
  database(dbFile(home), v2WithSeq, db => {
    session(db, 'root', { dir: c });
    location(db, 'root', 'created', recent - 5, a, { type: 'session.created.1', seq: 0 });
    location(db, 'root', 'first-move', recent - 4, b, { seq: 2 });
    location(db, 'root', 'first-switch', recent - 4, b, { type: 'location-switched', previous: a, seq: 2 });
    message(db, 'root', 'in-b', { ts: recent - 3, seq: 3 });
    location(db, 'root', 'second-move', recent - 2, c, { seq: 5 });
    location(db, 'root', 'second-switch', recent - 2, c, { type: 'location-switched', previous: b, seq: 5 });
    db.prepare('DELETE FROM session_message WHERE session_id = ? AND seq >= ?').run('root', 5);
    message(db, 'root', 'after-revert', { seq: 9, tokens: { input: 20 } });
  });
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.project, r.n, r.in]), [[b, 1, 10], [c, 1, 20]]);
  assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[b, 1], [c, 1]]);
});

fixture('a database without seq columns resolves moves by time, with the current folder before unrecorded history', t => {
  const home = homeOf(t), before = '/work/code/before', middle = '/work/code/middle', after = '/work/code/after';
  database(dbFile(home), v2, db => {
    session(db, 'root', { dir: after });
    message(db, 'root', 'no-history', { ts: recent - 2, model: 'no-history' });
    location(db, 'root', 'moved-again', recent + 1, after);
    location(db, 'root', 'moved', recent, middle);
    location(db, 'root', 'created', recent - 1, before, { type: 'session.created.1' });
    for (const [model, ts] of [['first', recent - 1], ['second', recent], ['third', recent + 1]]) message(db, 'root', model, { model, ts });
    session(db, 'other', { dir: after });
    location(db, 'other', 'switch', recent, after, { type: 'location-switched', previous: before });
    message(db, 'other', 'previous', { model: 'previous', ts: recent - 1 });
    message(db, 'other', 'at-switch', { model: 'at-switch', ts: recent });
  });
  assert.deepEqual(Object.fromEntries(run(home).rows.map(r => [r.model, r.project])), {
    'no-history': after, first: before, second: middle, third: after, previous: before, 'at-switch': after,
  });
});

fixture('malformed token fields leave other steps and separately recorded charges intact', t => {
  const home = homeOf(t);
  database(dbFile(home), v2, db => {
    session(db, 'root');
    message(db, 'root', 'broken', { tokens: 'bad JSON' });
    message(db, 'root', 'null', { tokens: null });
    message(db, 'root', 'primitive', { tokens: 42 });
    message(db, 'root', 'array', { tokens: [] });
    event(db, 'root', 'charged', { tokens: 'bad JSON', cost: 0.75 });
    message(db, 'root', 'good', { tokens: { input: 8 } });
  });
  const doc = run(home);
  assert.equal(srcOf(doc).error, undefined);
  assert.deepEqual(doc.rows.map(sums), [[1, 8, 0, 0, 0, 0.75]]);
});

fixture('compaction and moves need only the event table alongside session metadata', t => {
  const home = homeOf(t), before = '/work/code/before', after = '/work/code/after';
  database(dbFile(home), v2Events, db => {
    session(db, 'root', { dir: after });
    location(db, 'root', 'created', recent - 2, before, { type: 'session.created.1' });
    event(db, 'root', 'old', { ts: recent - 1 });
    location(db, 'root', 'moved', recent, after);
    event(db, 'root', 'new', { ts: recent });
  });
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.project, r.n, r.in, r.cost]), [[after, 0, 20, 0.2], [before, 0, 20, 0.2]]);
  assert.deepEqual(doc.sessions, []);
});

fixture('V2 and migrated forks keep replies at or after creation regardless of fork marker', t => {
  const home = homeOf(t);
  database(dbFile(home), v2, db => {
    for (const fork of ['original', null]) {
      const id = fork ? 'v2' : 'migrated';
      session(db, id, { fork, start: recent, dir: '/work/code/' + id });
      location(db, id, id + '-copied-move', recent - 2, project, { type: 'location-switched', previous: windowsProject });
      message(db, id, id + '-copy', { ts: recent - 1 });
      message(db, id, id + '-own', { ts: recent });
    }
  });
  assert.deepEqual(run(home).rows.map(r => [r.project, r.n]), [['/work/code/migrated', 1], ['/work/code/v2', 1]]);
});

fixture('a partially migrated database reads V2 and only the remaining V1 sessions', t => {
  const home = homeOf(t);
  database(dbFile(home), v2 + v1, db => {
    session(db, 'converted');
    message(db, 'converted', 'new-id');
    for (const id of ['converted', 'remaining']) {
      db.prepare('INSERT INTO session VALUES(?,?,?,?,?)').run(id, project, null, null, recent);
      legacy(db, id, id + '-old', recent);
    }
  });
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.model, r.n]), [['legacy', 1], ['paid', 1]]);
  assert.deepEqual(doc.sessions.map(s => s.n), [2]);
});

fixture('legacy V1 resolves cwd from the message and drops copied history in a different directory', t => {
  const home = homeOf(t);
  database(dbFile(home), v1, db => {
    db.prepare('INSERT INTO session VALUES(?,?,?,?,?)').run('original', '', 'Original', null, recent - day);
    db.prepare('INSERT INTO session VALUES(?,?,?,?,?)').run('fork', windowsProject, 'Fork', null, recent);
    legacy(db, 'original', 'one', recent - day);
    legacy(db, 'fork', 'copy-with-a-new-id', recent - day);
    legacy(db, 'fork', 'new', recent);
    legacy(db, 'fork', 'question', recent, project, 'user');
  });
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.project, ...sums(r)]),
    [[project, 1, 11, 8, 2, 1, 0.1], [windowsProject, 1, 11, 8, 2, 1, 0.1]]);
  assert.deepEqual(doc.top.map(s => [s.title, s.project]).sort(), [['Fork', windowsProject], ['Original', project]]);
});

fixture('missing optional V2 columns and a cycle of parent links still yield usable sessions', t => {
  const home = homeOf(t);
  database(dbFile(home), `CREATE TABLE session_v2(id TEXT, parent_id TEXT);
    CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);`, db => {
    db.exec("INSERT INTO session_v2 VALUES ('b', 'a'), ('a', 'b'), ('child', 'b')");
    for (const id of ['a', 'b', 'child']) message(db, id, id, { ts: null, created: recent });
  });
  const doc = run(home);
  assert.deepEqual(doc.top.map(s => [s.sessionId, s.n, s.title, s.project]), [['a', 3, null, '/']]);
});

fixture('native SQLite and the sqlite3 CLI give the same document', { skip: !hasCli }, t => {
  const home = homeOf(t);
  database(dbFile(home), v2 + v1, db => { twoModels(db); event(db, 'root', 'compact'); });
  const doc = run(home);
  assert.equal(doc.rows.length, 2);
  assert.deepEqual(stable(run(home, { env: { HERDR_USAGE_SQLITE: 'cli' } })), stable(doc));
});

fixture('a JSON-array SQLite command receives read-only arguments and reads a real database', t => {
  const home = homeOf(t), script = path.join(home, 'sqlite command.cjs');
  database(dbFile(home), v2, twoModels);
  put(script, `const assert = require('node:assert/strict');
    const { DatabaseSync } = require('node:sqlite');
    const [tag, ...args] = process.argv.slice(2);
    assert.equal(tag, 'fixture argument');
    assert.deepEqual(args.slice(0, 4), ['-readonly', '-json', '-cmd', '.timeout 1000']);
    const db = new DatabaseSync(args[4], { readOnly: true });
    try {
      const rows = db.prepare(args[5]).all();
      if (rows.length) process.stdout.write(JSON.stringify(rows));
    } finally { db.close(); }`);
  const env = { HERDR_USAGE_SQLITE: JSON.stringify([process.execPath, script, 'fixture argument']) };
  assert.deepEqual(stable(run(home, { env })), stable(run(home)));
  database(dbFile(home), 'DROP TABLE event; DROP TABLE session_message; DROP TABLE session_v2');
  assert.equal(srcOf(run(home, { env })).files, 1);
});

for (const mode of ['', 'cli']) {
  const name = mode || 'native';
  fixture(name + ' reads the live WAL, then the closed WAL in a path with spaces and # without creating sidecars', { skip: mode === 'cli' && !hasCli }, t => {
    const home = path.join(homeOf(t), 'space # wal');
    const file = dbFile(home), env = { HERDR_USAGE_SQLITE: mode };
    database(file, v2, db => { session(db, 'root'); });
    const writer = new DatabaseSync(file);
    try {
      writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)');
      message(writer, 'root', 'uncheckpointed', { cost: 2 });
      assert.ok(fs.statSync(file + '-wal').size > 32);
      assert.ok(fs.existsSync(file + '-shm'));
      assert.deepEqual(run(home, { env }).rows.map(sums), [[1, 10, 0, 0, 0, 2]]);
    } finally { writer.close(); }
    const files = () => fs.readdirSync(path.dirname(file));
    assert.deepEqual(files(), ['opencode.db']);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes[18], 2);
    assert.deepEqual(run(home, { env }).rows.map(sums), [[1, 10, 0, 0, 0, 2]]);
    assert.deepEqual(files(), ['opencode.db']);
    assert.deepEqual(fs.readFileSync(file), bytes);
  });
}

for (const change of ['live WAL', 'live WAL after a read error', 'checkpointed WAL', 'repeated checkpoints', 'no change after a read error']) {
  fixture('an immutable OpenCode read with ' + change, t => {
    const home = homeOf(t), file = dbFile(home), hook = path.join(home, 'concurrent-writer.cjs');
    database(file, 'PRAGMA journal_mode=WAL;' + v2, db => { session(db, 'root'); message(db, 'root', 'one'); });
    fs.utimesSync(file, new Date(now), new Date(now));
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['opencode.db']);
    put(hook, `const sqlite = require('node:sqlite'), Original = sqlite.DatabaseSync;
      const fs = require('node:fs'), path = require('node:path');
      const change = process.env.WRITER_STATE;
      let count = 0;
      sqlite.DatabaseSync = class extends Original {
        constructor(target, options) {
          fs.appendFileSync(path.join(__dirname, 'reads'), JSON.stringify(target) + '\\n');
          if (change === 'no change after a read error') throw new Error('unchanged database read error');
          if (count === 0 || change === 'repeated checkpoints') {
            count++;
            const file = require('node:url').fileURLToPath(target);
            const writer = new Original(file);
            writer.prepare("UPDATE session_message SET data = json_set(data, '$.tokens.input', ?)").run(41 + count);
            if (change === 'checkpointed WAL' || change === 'repeated checkpoints') {
              writer.close();
              const stamp = new Date(Number(process.env.FIXTURE_NOW) + count * 60_000);
              fs.utimesSync(file, stamp, stamp);
            } else process.on('exit', () => writer.close());
            if (change === 'live WAL after a read error') throw new Error('interrupted read');
          }
          super(target, options);
        }
      };
      require('node:module').syncBuiltinESMExports();`);
    const doc = run(home, { nodeArgs: ['--no-warnings', '--require', hook], env: { WRITER_STATE: change, FIXTURE_NOW: String(now) } });
    const real = fs.realpathSync(file), uri = pathToFileURL(real).href + '?mode=ro&immutable=1';
    const reads = fs.readFileSync(path.join(home, 'reads'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    if (change === 'no change after a read error') {
      assert.deepEqual(reads, [uri]);
      assert.equal(srcOf(doc).error, 'unchanged database read error');
      return;
    }
    if (change === 'repeated checkpoints') {
      assert.deepEqual(reads, [uri, uri]);
      assert.match(srcOf(doc).error, /changed while reading/i);
      assert.deepEqual(doc.rows, []);
      assert.deepEqual(doc.sessions, []);
      assert.deepEqual(doc.top, []);
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ['opencode.db']);
      return;
    }
    // The first read already sees the checkpoint. Its changed mtime forces a second immutable read without sidecars.
    assert.deepEqual(reads, [uri, change === 'checkpointed WAL' ? uri : real]);
    assert.deepEqual(doc.rows.map(r => r.in), [42]);
    if (change === 'checkpointed WAL') assert.deepEqual(fs.readdirSync(path.dirname(file)), ['opencode.db']);
  });
}

function otherAgents(home) {
  const lines = (...rows) => rows.map(r => JSON.stringify({ timestamp: date(recent), ...r })).join('\n') + '\n';
  const cwd = '/work/code/quota';
  put(path.join(home, '.claude', 'projects', 'quota', 'session.jsonl'), lines({ type: 'assistant', cwd,
    message: { id: 'claude-call', model: 'claude-sonnet', usage: { input_tokens: 1, output_tokens: 2 } } }));
  const cache = path.join(home, '.claude', 'statusline', '.usage-cache.json');
  put(cache, JSON.stringify({ sevenDay: 20, sevenDayResets: date(now + day) }));
  fs.utimesSync(cache, new Date(recent), new Date(recent));
  put(path.join(home, '.codex', 'sessions', 'session.jsonl'), lines(
    { type: 'session_meta', payload: { id: 'codex-call', cwd } },
    { type: 'turn_context', payload: { model: 'gpt-5' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 4 },
      last_token_usage: { input_tokens: 2, output_tokens: 2 } }, rate_limits: {
      primary: { used_percent: 30, window_minutes: 10080, resets_at: (now + day) / 1000 } } } }));
  put(path.join(home, '.copilot', 'session-state', 'session', 'events.jsonl'), lines(
    { type: 'session.start', data: { context: { cwd } } },
    { type: 'session.usage_record', id: 'copilot-call', data: { usage: { model: 'copilot-model', inputTokens: 2, outputTokens: 3, cost: 1 },
      quotaSnapshots: { premium_interactions: { entitlementRequests: 100, remainingPercentage: 75, resetDate: date(now + 7 * day) } } } }));
}

test('a missing database is silent and an unavailable reader leaves the other agents in the collection', t => {
  const home = homeOf(t), file = dbFile(home);
  assert.deepEqual(run(home).took.sources, []);
  assert.ok(!fs.existsSync(path.dirname(file)));
  otherAgents(home);
  const others = run(home).rows;
  put(file, 'not a database');
  const unavailable = run(home, { env: { HERDR_USAGE_SQLITE: 'none' } });
  assert.match(srcOf(unavailable).error, /unavailable/i);
  assert.deepEqual(unavailable.rows, others);
});

test('corrupt input without the SQLite signature opens as a path even if its WAL header bytes match', t => {
  const home = homeOf(t), file = dbFile(home), bytes = Buffer.alloc(32, 0xff);
  bytes[18] = bytes[19] = 2;
  put(file, bytes);
  const script = path.join(home, 'sqlite.cjs');
  put(script, `require('node:assert/strict').equal(process.argv[7], process.argv[2]);
    process.stderr.write('file is not a database');
    process.exitCode = 1;`);
  const cmd = JSON.stringify([process.execPath, script, fs.realpathSync(file)]);
  const doc = run(home, { env: { HERDR_USAGE_SQLITE: cmd } });
  assert.equal(srcOf(doc).error, 'file is not a database');
});

test('the installed SQLite reader reports a corrupt database', { skip: !DatabaseSync && !hasCli }, t => {
  const home = homeOf(t);
  put(dbFile(home), 'not a database');
  const broken = run(home);
  assert.deepEqual(broken.rows, []);
  assert.match(srcOf(broken).error, /not a database|encrypted/i);
});

test('the sqlite3 command reads a V1 session on a runtime without a native reader', { skip: !hasCli }, t => {
  const home = homeOf(t), file = dbFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const input = v1 + `INSERT INTO session VALUES ('root','/work/code/old',NULL,NULL,${recent});
    INSERT INTO message VALUES ('call','root',${recent},'{"role":"assistant","tokens":{"input":7}}');`;
  const made = spawnSync('sqlite3', [file], { input, encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const doc = run(home, { env: DatabaseSync ? { HERDR_USAGE_SQLITE: 'cli' } : {} });
  assert.deepEqual(doc.rows.map(r => [r.project, ...sums(r)]), [['/work/code/old', 1, 7, 0, 0, 0, null]]);
});

fixture('an empty schema or a failed accounting query affects only the OpenCode source', t => {
  const home = homeOf(t), file = dbFile(home);
  database(file, 'CREATE TABLE unrelated(value TEXT)');
  assert.equal(srcOf(run(home)).files, 1);
  assert.deepEqual(run(home).rows, []);
  database(file, v2, db => {
    twoModels(db);
    db.prepare('INSERT INTO event(id, aggregate_id, type, created, data) VALUES(?,?,?,?,?)').run('broken', 'root', 'session.usage.recorded.1', recent, 'invalid json');
  });
  const badEvent = run(home);
  assert.match(srcOf(badEvent).error, /json/i);
  assert.deepEqual(badEvent.rows, []);
  assert.deepEqual(badEvent.sessions, []);
  assert.deepEqual(badEvent.top, []);
});

fixture('a native extended CANTOPEN on a closed WAL URI retries through the sqlite3 CLI', { skip: !hasCli }, t => {
  const home = homeOf(t), file = dbFile(home), hook = path.join(home, 'uri-error.cjs');
  database(file, v2, db => {
    db.exec('PRAGMA journal_mode=WAL');
    twoModels(db);
  });
  put(hook, `require('node:sqlite').DatabaseSync = class {
      constructor(uri) {
        require('node:assert/strict').match(uri, /^file:.*immutable=1$/);
        throw Object.assign(new Error('cannot open file URI'), {errcode: 782});
      }
    };
    require('node:module').syncBuiltinESMExports();`);
  const result = run(home, { nodeArgs: ['--no-warnings', '--require', hook] });
  assert.deepEqual(result.rows.map(r => r.in).sort((a, b) => a - b), [10, 30]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['opencode.db']);
});

fixture('an exclusive lock preserves settled history and the other agents, then collection recovers', t => {
  const home = homeOf(t), file = dbFile(home), state = path.join(home, 'history');
  const args = ['--state', state], kept = () => fs.readFileSync(path.join(state, 'history.json'), 'utf8');
  database(file, v2, db => { twoModels(db); message(db, 'root', 'old', { ts: now - 12 * day, model: 'settled', cost: 0.25 }); });
  otherAgents(home);
  const before = run(home, { args }), saved = kept();
  assert.equal(JSON.parse(saved).rows.find(r => r.agent === 'opencode').model, 'settled');
  const others = before.rows.filter(r => r.agent !== 'opencode');
  assert.deepEqual(others.map(r => r.agent), ['claude', 'codex', 'copilot']);
  const writer = new DatabaseSync(file);
  try {
    writer.exec('BEGIN EXCLUSIVE');
    message(writer, 'root', 'pending');
    for (const mode of hasCli ? ['', 'cli'] : ['']) {
      const locked = run(home, { args, env: { HERDR_USAGE_SQLITE: mode } });
      assert.match(srcOf(locked).error, /busy|locked/i);
      assert.deepEqual(locked.rows.filter(r => r.agent !== 'opencode'), others);
      assert.deepEqual(locked.rows.filter(r => r.agent === 'opencode').map(r => r.model), ['settled']);
      assert.deepEqual(locked.top.filter(s => s.agent === 'opencode'), []);
      assert.equal(kept(), saved);
    }
    writer.exec('ROLLBACK');
  } finally { writer.close(); }
  assert.deepEqual(run(home, { args }).rows, before.rows);

  const off = run(home, { args: [...args, '--no-opencode'], env: { HERDR_USAGE_SQLITE: 'none' } });
  assert.deepEqual(off.off, ['opencode']);
  assert.equal(srcOf(off), undefined);
  assert.deepEqual(off.rows, others);
  for (const key of ['sessions', 'top', 'recent']) assert.ok(off[key].every(s => s.agent !== 'opencode'));
  assert.equal(kept(), saved);
  assert.deepEqual(run(home, { args }).sessions, before.sessions);
});

fixture('XDG_DATA_HOME and absolute or relative OPENCODE_DB apply only without --home', t => {
  const home = homeOf(t), xdg = path.join(home, 'data');
  function make(file, model) {
    database(file, v2, db => { session(db, 'session'); message(db, 'session', 'call', { model }); });
  }
  make(dbFile(home), 'home');
  make(path.join(xdg, 'opencode', 'opencode.db'), 'xdg');
  make(path.join(xdg, 'opencode', 'other.db'), 'relative');
  const absolute = path.join(home, 'absolute.db');
  make(absolute, 'absolute');
  for (const [override, expected] of [['', 'xdg'], ['other.db', 'relative'], [absolute, 'absolute'], [':memory:', 'xdg']]) {
    const env = { XDG_DATA_HOME: xdg, OPENCODE_DB: override };
    assert.deepEqual(run(home, { explicitHome: false, env }).rows.map(r => r.model), [expected]);
    assert.deepEqual(run(home, { env }).rows.map(r => r.model), ['home']);
  }
});

fixture('OpenCode contributes to every usage breakdown while each quota and its project split stay independent', async t => {
  const { dataOf, week } = await reductions();
  const home = homeOf(t);
  database(dbFile(home), v2, twoModels);
  otherAgents(home);
  const full = dataOf(run(home)), quotas = dataOf(run(home, { args: ['--no-opencode'] }));
  const { QUOTA_AGENT_IDS: agents } = await import('./usage-agents.js');
  const { burning, weekView, yearView } = await import('./reduce.js');
  const { widgetRows } = await import('./limits.js');
  for (const id of agents) assert.deepEqual(weekView(full, now, id), weekView(quotas, now, id));
  const widget = d => widgetRows(d.claude?.week, d.codex, now, { ...d.copilot?.month, at: d.copilot?.at });
  assert.deepEqual(widget(full), widget(quotas));
  assert.deepEqual(widget(full).map(r => r.agent), agents.filter(id => id !== 'agy' && id !== 'cursor'));
  assert.deepEqual(burning(full.recent, 3, agents), burning(quotas.recent, 3, agents));
  assert.deepEqual(full.models, quotas.models);
  assert.ok(full.recent.some(s => s.agent === 'opencode'));
  const rv = week(full), before = week(quotas);
  const group = rv.byAgent.opencode;
  assert.deepEqual([group.T, group.cost, group.est], [200, 1.25, 0]);
  assert.equal(rv.T - before.T, 200);
  assert.equal(rv.n - before.n, 2);
  assert.equal(rv.sessions - before.sessions, 1);
  assert.equal(rv.bars.at(-1).v - before.bars.at(-1).v, 200);
  assert.equal(rv.machines[0].T - before.machines[0].T, 200);
  assert.deepEqual(rv.projects.filter(r => r.key.endsWith(project) || r.key.endsWith(windowsProject.toLowerCase()))
    .map(r => [r.T, r.sessions]), [[130, 1], [70, 0]]);
  assert.deepEqual(rv.biggest.filter(s => s.agent === 'opencode').map(s => [s.tok, s.title]), [[200, 'Root session']]);
  assert.equal(yearView(full, now).records.busiest.T - yearView(quotas, now).records.busiest.T, 200);
});

fixture('a same-named OpenCode folder does not move a quota agent’s worktree to another project', t => {
  const home = homeOf(t), wt = path.join(home, 'worktrees');
  put(path.join(home, '.config', 'herdr-app', 'settings.json'), JSON.stringify({ worktrees: { directory: wt } }));
  otherAgents(home);
  const cwd = path.join(wt, 'quota', 'branch');
  put(path.join(home, '.claude', 'projects', 'branch', 'extra.jsonl'), JSON.stringify({ type: 'assistant', cwd,
    timestamp: date(recent), message: { id: 'extra', model: 'claude-sonnet', usage: { output_tokens: 4 } } }) + '\n');
  database(dbFile(home), v2, db => {
    session(db, 'same-name', { dir: '/work/code/other/quota' });
    message(db, 'same-name', 'call');
  });
  const doc = run(home), rows = doc.rows.filter(r => r.agent === 'claude');
  assert.deepEqual(rows.map(r => [r.project, r.n]), [['/work/code/quota', 2]]);
  assert.deepEqual(rows, run(home, { args: ['--no-opencode'] }).rows.filter(r => r.agent === 'claude'));
});

fixture('period comparison uses the first recorded day without Claude and keeps the Claude history guard', async t => {
  const { dataOf, week } = await reductions();
  const home = homeOf(t), file = dbFile(home);
  database(file, v2, db => {
    session(db, 'root');
    message(db, 'root', 'yesterday', { ts: now - day, tokens: { input: 90 } });
    message(db, 'root', 'prior', { ts: now - 8 * day, tokens: { input: 20 } });
  });
  assert.equal(week(dataOf(run(home))).prev, null);
  database(file, '', db => message(db, 'root', 'start', { ts: now - 12 * day, tokens: { input: 10 } }));
  const data = dataOf(run(home));
  assert.equal(data.firstClaude, null);
  assert.ok(data.firstRecord <= new Date(2026, 10, 12).getTime());
  assert.deepEqual(week(data).prev, { value: 30, change: 2 });
  otherAgents(home);
  assert.equal(week(dataOf(run(home))).prev, null);
});

const main = new URL('./main.js', import.meta.url);
const node = new Proxy({}, { get: () => () => node });
const el = () => node;
function viewHost() {
  const registry = functionsFrom(new URL('./usage-agents.js', import.meta.url), {},
    ['AGENTS', 'AGENT_IDS', 'agentOf', 'agentOn', 'hasQuota', 'ONLINE_QUOTAS']);
  return { ...registry, AGENT_LIST: registry.AGENTS, HOUR_MS: 3_600_000, div: el, v_flex: el, shared: () => undefined };
}

test('the dialog identifies live OpenCode agents and Settings describes their usage switch', () => {
  const host = viewHost();
  const { kindOf } = functionsFrom(main, { ...host, View: class {} }, ['kindOf']);
  assert.equal(kindOf({ program: { key: 'opencode' }, app: 'claude' }), 'opencode');
  assert.equal(kindOf({ app: 'opencode' }), 'opencode');
  assert.equal(kindOf({ app: 'cursor' }), 'cursor');
  assert.equal(kindOf({ app: 'pi' }), null);
  assert.equal(kindOf({ program: { key: 'agent' }, app: 'claude-code' }), 'claude');

  const settingsRows = new Map();
  const { collectionSettings } = functionsFrom(new URL('./settings-collection.js', import.meta.url),
    { ...host, simpleMode: () => false, COLLECT_DEVCONTAINERS: 'agent-usage.collectDevcontainers', section: el, toggle: el,
      row: (_t, name, detail) => { settingsRows.set(name, detail); return node; } }, ['collectionSettings']);
  collectionSettings({});
  assert.equal(settingsRows.get('OpenCode'), '~/.local/share/opencode. Usage only, no limit.');
});

fixture('the dialog renders collected OpenCode models and legacy range snapshots', async t => {
  const { dataOf, week } = await reductions();
  const home = homeOf(t), headers = [];
  database(dbFile(home), v2, twoModels);
  otherAgents(home);
  const { tokens } = await import('./reduce.js');
  const mod = view(main, { ...viewHost(), tokens }), rv = week(dataOf(run(home)));
  mod.folds = {};
  mod.title = mod.barRow = el;
  mod.groupHead = (_t, id) => { headers.push(id); return node; };
  mod.models({}, rv, {});
  assert.deepEqual(headers, ['claude', 'codex', 'copilot', 'opencode']);
  headers.length = 0;
  const { byAgent, ...legacyRange } = rv;
  mod.models({}, legacyRange, {});
  assert.deepEqual(headers, ['claude', 'codex', 'copilot']);
});
