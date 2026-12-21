'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Every test here mocks the filesystem, the process signal and exit hooks, and the temp and home directories, so nothing
// is created, removed, signalled or spawned. The real-I/O cases live in temp-dirs.int.spec.cjs.
const DAY = 24 * 60 * 60 * 1000;

// Loads a fresh copy of the module: install() keeps its state (`installed`, `live`) at module level.
function fresh(t) {
  const file = require.resolve('./temp-dirs.cjs');
  const cached = require.cache[file];
  delete require.cache[file];
  t.after(() => { if (cached) require.cache[file] = cached; else delete require.cache[file]; });
  return require(file);
}

test('the state and work directories live under the home directory, never under the system temp directory', t => {
  // The real temp and home directories depend on the machine (TMPDIR may sit above HOME), so both are mocked.
  const home = '/clouseau-home';
  const tmp = '/clouseau-tmp';
  t.mock.method(os, 'homedir', () => home);
  t.mock.method(os, 'tmpdir', () => tmp);
  const temp = fresh(t);
  assert.equal(temp.stateDirectory(), path.join(home, '.local/share/clouseau'));
  assert.equal(temp.workDirectory(), path.join(home, '.local/share/clouseau/work'));
  assert.equal(temp.workDirectory('/state'), path.join('/state', 'work'));
  assert.ok(!temp.workDirectory().startsWith(tmp + path.sep));
});

test('create makes the system temp directory private and returns a new directory in it, and dispose removes it', t => {
  t.mock.method(os, 'tmpdir', () => '/clouseau-tmp');
  t.mock.method(process, 'on', () => process);
  const made = [];
  t.mock.method(fs, 'mkdirSync', (...args) => { made.push(args); });
  t.mock.method(fs, 'mkdtempSync', prefix => `${prefix}AbC123`);
  const removed = [];
  t.mock.method(fs, 'rmSync', (...args) => { removed.push(args); });
  const temp = fresh(t);
  const directory = temp.create('clouseau-base-');
  assert.equal(directory, path.join('/clouseau-tmp', 'clouseau-base-AbC123'));
  assert.deepEqual(made, [['/clouseau-tmp', {recursive: true, mode: 0o700}]]);
  temp.dispose(directory);
  assert.deepEqual(removed, [[directory, {recursive: true, force: true}]]);
});

test('create under a stated root makes that root private and places the directory inside it', t => {
  t.mock.method(process, 'on', () => process);
  const made = [];
  t.mock.method(fs, 'mkdirSync', (...args) => { made.push(args); });
  t.mock.method(fs, 'mkdtempSync', prefix => `${prefix}AbC123`);
  const temp = fresh(t);
  const directory = temp.create('clouseau-v8-', '/state/work');
  assert.equal(path.dirname(directory), '/state/work');
  assert.deepEqual(made, [['/state/work', {recursive: true, mode: 0o700}]]);
});

test('dispose ignores a directory it cannot remove and never throws', t => {
  t.mock.method(process, 'on', () => process);
  t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('busy'), {code: 'EBUSY'}); });
  const temp = fresh(t);
  assert.doesNotThrow(() => temp.dispose('/clouseau-tmp/clouseau-base-AbC123'));
});

test('sweepStale returns zero for a temp directory it cannot read', t => {
  t.mock.method(fs, 'readdirSync', () => { throw Object.assign(new Error('missing'), {code: 'ENOENT'}); });
  const temp = fresh(t);
  assert.equal(temp.sweepStale({root: '/clouseau-missing'}), 0);
});

test('sweepStale removes only stale owned directories and skips links, files, live, fresh and unowned names', t => {
  const root = '/clouseau-root';
  const now = Date.parse('2026-12-21T00:00:00Z');
  // dir: whether it is a real directory; a link or a file reports false. rmThrows: removal fails and is ignored.
  const entries = {
    'clouseau-v8-AbC123': {dir: true, mtimeMs: now - 2 * DAY},
    'clouseau-v8-linked': {dir: false, mtimeMs: now - 2 * DAY},
    'clouseau-v8-afile1': {dir: false, mtimeMs: now - 2 * DAY},
    'clouseau-v8-fresh1': {dir: true, mtimeMs: now},
    'clouseau-base-live01': {dir: true, mtimeMs: now - 2 * DAY},
    'clouseau-harness-err012': 'throws',
    'clouseau-v8-busy01': {dir: true, mtimeMs: now - 2 * DAY, rmThrows: true},
    'clouseau-record-abcdef': {dir: true, mtimeMs: now - 2 * DAY},
  };
  t.mock.method(process, 'on', () => process);
  t.mock.method(fs, 'mkdirSync', () => {});
  t.mock.method(fs, 'mkdtempSync', prefix => `${prefix}live01`);
  t.mock.method(fs, 'readdirSync', () => Object.keys(entries));
  const inspected = [];
  t.mock.method(fs, 'lstatSync', target => {
    const name = path.basename(target);
    inspected.push(name);
    const entry = entries[name];
    if (entry === 'throws') throw new Error('gone');
    return {isDirectory: () => entry.dir, mtimeMs: entry.mtimeMs};
  });
  const removed = [];
  t.mock.method(fs, 'rmSync', target => {
    const name = path.basename(target);
    if (entries[name].rmThrows) throw new Error('busy');
    removed.push(name);
  });
  const temp = fresh(t);
  const live = temp.create('clouseau-base-', root);
  assert.equal(live, path.join(root, 'clouseau-base-live01'));

  assert.equal(temp.sweepStale({root, now, maxAgeMs: DAY}), 1);
  assert.deepEqual(removed, ['clouseau-v8-AbC123']);
  assert.ok(!inspected.includes('clouseau-record-abcdef'), 'an unowned name is never inspected');
  assert.ok(inspected.includes('clouseau-harness-err012'), 'a name that cannot be inspected is reached and skipped');
});

// The exit and signal listeners are registered once, on the first create, so a fresh module instance is loaded with
// process.on, process.exit and the filesystem mocked. Nothing real is signalled, spawned or removed.
test('the exit and signal listeners dispose live directories and end with the conventional status', t => {
  const listeners = new Map();
  t.mock.method(process, 'on', (event, listener) => { listeners.set(event, listener); return process; });
  const exits = [];
  t.mock.method(process, 'exit', code => { exits.push(code); });
  const made = [];
  const removed = [];
  let sequence = 0;
  t.mock.method(fs, 'mkdirSync', () => undefined);
  t.mock.method(fs, 'mkdtempSync', prefix => `${prefix}${String(sequence++).padStart(6, '0')}`);
  t.mock.method(fs, 'rmSync', target => { removed.push(target); });
  const file = require.resolve('./temp-dirs.cjs');
  const cached = require.cache[file];
  delete require.cache[file];
  t.after(() => { require.cache[file] = cached; });
  const fresh = require(file);
  const create = () => { const directory = fresh.create('clouseau-base-'); made.push(directory); return directory; };

  const first = create(); const second = create();
  assert.deepEqual([...listeners.keys()].sort(), ['SIGHUP', 'SIGINT', 'SIGTERM', 'exit']);
  listeners.get('SIGINT')();
  assert.deepEqual(exits, [130]);
  assert.deepEqual(removed, [first, second]);

  const third = create();
  listeners.get('exit')();
  assert.deepEqual(removed, [first, second, third]);

  for (const [signal, status] of [['SIGTERM', 143], ['SIGHUP', 129]]) {
    const directory = create();
    listeners.get(signal)();
    assert.equal(exits.at(-1), status, signal);
    assert.equal(removed.at(-1), directory, signal);
  }
  assert.deepEqual(exits, [130, 143, 129]);
  assert.equal(made.length, 5);
});
