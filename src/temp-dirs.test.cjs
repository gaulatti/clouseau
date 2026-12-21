'use strict';

// Unit tests for src/temp-dirs.cjs. Every boundary is mocked: the temp and home directories, the filesystem calls, and
// the process exit and signal hooks. No directory is created, no signal is sent and no child process runs. The
// real-I/O lifecycle tests (real directories, child processes, signals) are in temp-dirs.int.spec.cjs, which no CI
// unit-test command runs.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const temp = require('./temp-dirs.cjs');

const MODULE = require.resolve('./temp-dirs.cjs');
const DAY = 24 * 60 * 60 * 1000;
const TMP = '/mock/tmp';
const HOME = '/mock/home';

// A fresh copy of the module whose exit and signal hooks are recorded instead of installed, so every test starts with
// no live directories and no installed hooks.
function load(t) {
  const hooks = new Map();
  const exits = [];
  const on = t.mock.method(process, 'on', (event, handler) => { hooks.set(event, handler); return process; });
  t.mock.method(process, 'exit', code => { exits.push(code); });
  delete require.cache[MODULE];
  const fresh = require(MODULE);
  return {temp: fresh, hooks, exits, on};
}

// Replaces the filesystem calls temp-dirs.cjs makes. `mkdtemp` names a new directory after its prefix.
function fakeFs(t, {mkdtemp = prefix => `${prefix}zzzzzz`, rm = () => {}, readdir = () => [],
  lstat = () => ({isDirectory: () => true, mtimeMs: 0})} = {}) {
  return {
    mkdir: t.mock.method(fs, 'mkdirSync', () => {}),
    mkdtemp: t.mock.method(fs, 'mkdtempSync', mkdtemp),
    rm: t.mock.method(fs, 'rmSync', rm),
    readdir: t.mock.method(fs, 'readdirSync', readdir),
    lstat: t.mock.method(fs, 'lstatSync', lstat),
  };
}

test('the state and work directories live under the home directory, never under the system temp directory', t => {
  t.mock.method(os, 'homedir', () => HOME);
  t.mock.method(os, 'tmpdir', () => TMP);
  t.mock.method(fs, 'realpathSync', p => p);
  assert.equal(temp.stateDirectory(), path.join(HOME, '.local/share/clouseau'));
  assert.equal(temp.workDirectory(), path.join(HOME, '.local/share/clouseau/work'));
  assert.equal(temp.workDirectory('/state'), path.join('/state', 'work'));
  for (const tmp of new Set([os.tmpdir(), fs.realpathSync(os.tmpdir())])) assert.ok(!temp.workDirectory().startsWith(tmp + path.sep));
});

test('create returns a private directory under the temp directory and dispose removes it, twice without error', t => {
  const {temp: fresh} = load(t);
  const f = fakeFs(t);
  t.mock.method(os, 'tmpdir', () => TMP);
  const directory = fresh.create('clouseau-base-');
  assert.equal(path.dirname(directory), TMP);
  assert.match(path.basename(directory), fresh.OWNED);
  assert.deepEqual(f.mkdir.mock.calls[0].arguments, [TMP, {recursive: true, mode: 0o700}]);
  fresh.dispose(directory);
  assert.deepEqual(f.rm.mock.calls[0].arguments, [directory, {recursive: true, force: true}]);
  fresh.dispose(directory);
  fresh.dispose('not\0valid');
  assert.equal(f.rm.mock.calls.length, 3);
});

test('create under a stated root makes the root private and the directory inside it', t => {
  const {temp: fresh} = load(t);
  const f = fakeFs(t);
  const root = '/mock/state/work';
  const directory = fresh.create('clouseau-base-', root);
  assert.equal(path.dirname(directory), root);
  assert.match(path.basename(directory), fresh.OWNED);
  assert.deepEqual(f.mkdir.mock.calls[0].arguments, [root, {recursive: true, mode: 0o700}]);
  fresh.dispose(directory);
  assert.equal(f.rm.mock.calls[0].arguments[0], directory);
});

test('the first create installs one exit hook and one hook per signal, and a second create installs none', t => {
  const {temp: fresh, hooks, on} = load(t);
  fakeFs(t);
  fresh.create('clouseau-base-', TMP);
  fresh.create('clouseau-base-', TMP);
  assert.deepEqual([...hooks.keys()].sort(), ['SIGHUP', 'SIGINT', 'SIGTERM', 'exit']);
  assert.equal(on.mock.calls.length, 4);
});

test('the exit hook removes every live directory, and dispose forgets the one it removed', t => {
  const {temp: fresh, hooks} = load(t);
  const f = fakeFs(t);
  const first = fresh.create('clouseau-base-', TMP);
  const second = fresh.create('clouseau-harness-', TMP);
  fresh.dispose(first);
  hooks.get('exit')();
  assert.deepEqual(f.rm.mock.calls.map(call => call.arguments[0]), [first, second]);
});

test('the exit hook does nothing when no directory is live', t => {
  const {temp: fresh, hooks} = load(t);
  const f = fakeFs(t);
  fresh.create('clouseau-base-', TMP);
  hooks.get('exit')();
  hooks.get('exit')();
  assert.equal(f.rm.mock.calls.length, 1, 'only the one live directory is removed, by the first hook call');
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} removes the live directories and ends the process with the conventional status`, t => {
    const {temp: fresh, hooks, exits} = load(t);
    const f = fakeFs(t);
    const directory = fresh.create('clouseau-base-', TMP);
    hooks.get(signal)();
    assert.deepEqual(exits, [128 + os.constants.signals[signal]]);
    assert.deepEqual(f.rm.mock.calls.map(call => call.arguments[0]), [directory]);
  });
}

test('dispose never throws when the removal fails', t => {
  const {temp: fresh} = load(t);
  fakeFs(t, {rm: () => { throw new Error('EBUSY'); }});
  const directory = fresh.create('clouseau-base-', TMP);
  assert.doesNotThrow(() => fresh.dispose(directory));
});

test('sweepStale with no arguments sweeps the temp directory and ignores an unreadable one', t => {
  const {temp: fresh} = load(t);
  t.mock.method(os, 'tmpdir', () => TMP);
  const f = fakeFs(t, {readdir: () => { throw new Error('EACCES'); }});
  assert.equal(fresh.sweepStale(), 0);
  assert.equal(f.rm.mock.calls.length, 0);
});

test('sweepStale with only a root finds nothing to remove in an empty directory', t => {
  const {temp: fresh} = load(t);
  const f = fakeFs(t);
  assert.equal(fresh.sweepStale({root: TMP}), 0);
  assert.equal(f.rm.mock.calls.length, 0);
});

test('sweepStale removes only owned, stale, non-live directories and never follows or removes a link', t => {
  const {temp: fresh} = load(t);
  const now = 10 * DAY;
  // `dir` says whether lstat reports a directory; `mtimeMs` is its age; `throws` makes lstat fail.
  const entries = {
    'clouseau-v8-AbC123': {dir: true, mtimeMs: 0},
    'clouseau-v8-fresh1': {dir: true, mtimeMs: now - 1000},
    'clouseau-record-abcdef': {dir: true, mtimeMs: 0},
    'clouseau-base-zzzzzz': {dir: true, mtimeMs: 0},
    'clouseau-v8-linked': {dir: false, mtimeMs: 0},
    'clouseau-v8-broken': {throws: true},
    'clouseau-v8-busy11': {dir: true, mtimeMs: 0},
  };
  const f = fakeFs(t, {
    readdir: () => Object.keys(entries),
    lstat: p => {
      const entry = entries[path.basename(p)];
      if (entry.throws) throw new Error('ENOENT');
      return {isDirectory: () => entry.dir, mtimeMs: entry.mtimeMs};
    },
    rm: p => { if (path.basename(p) === 'clouseau-v8-busy11') throw new Error('EBUSY'); },
  });
  // Creating the live directory registers it with this module instance, so the sweep must skip it.
  assert.equal(fresh.create('clouseau-base-', TMP), path.join(TMP, 'clouseau-base-zzzzzz'));
  assert.equal(fresh.sweepStale({root: TMP, now, maxAgeMs: DAY}), 1);
  assert.deepEqual(f.rm.mock.calls.map(call => path.basename(call.arguments[0])), ['clouseau-v8-AbC123', 'clouseau-v8-busy11']);
});
