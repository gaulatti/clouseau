'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The real filesystem and subprocess lifecycle checks stay in temp-dirs.int.spec.cjs.
// Every external effect here is captured in memory, including signal/exit registration.
function fixture(t) {
  const handlers = {}, removed = [], made = [];
  const entries = new Map();
  t.mock.method(os, 'tmpdir', () => '/mock/tmp');
  t.mock.method(os, 'homedir', () => '/mock/home');
  t.mock.method(Date, 'now', () => 3 * 86400000);
  t.mock.method(process, 'on', (event, handler) => {handlers[event] = handler; return process;});
  t.mock.method(process, 'exit', code => {handlers.exitCode = code;});
  t.mock.method(fs, 'mkdirSync', (root, options) => made.push({root, options}));
  let sequence = 0;
  t.mock.method(fs, 'mkdtempSync', prefix => `${prefix}${String(++sequence).padStart(6, '0')}`);
  t.mock.method(fs, 'rmSync', (directory, options) => {
    removed.push({directory, options});
    if (directory === '/busy') throw new Error('busy');
    if (entries.get(path.basename(directory))?.busy) throw new Error('busy');
  });
  t.mock.method(fs, 'readdirSync', root => {
    if (root === '/missing') throw new Error('unreadable');
    return [...entries.keys()];
  });
  t.mock.method(fs, 'lstatSync', directory => {
    const entry = entries.get(path.basename(directory));
    if (entry.gone) throw new Error('gone');
    return {isDirectory: () => entry.directory, mtimeMs: entry.mtimeMs};
  });
  const file = require.resolve('./temp-dirs.cjs'), saved = require.cache[file];
  delete require.cache[file];
  const temp = require(file);
  t.after(() => {if (saved) require.cache[file] = saved; else delete require.cache[file];});
  return {temp, handlers, removed, made, entries};
}

test('private creation, explicit roots, idempotent disposal and best-effort errors use mocked fs', t => {
  const {temp, made, removed, handlers} = fixture(t);
  assert.equal(temp.stateDirectory(), '/mock/home/.local/share/clouseau');
  assert.equal(temp.workDirectory(), '/mock/home/.local/share/clouseau/work');
  assert.equal(temp.workDirectory('/state'), '/state/work');
  const first = temp.create('clouseau-base-');
  const second = temp.create('clouseau-v8-', '/state/work');
  assert.equal(first, '/mock/tmp/clouseau-base-000001');
  assert.equal(second, '/state/work/clouseau-v8-000002');
  assert.deepEqual(made, [
    {root: '/mock/tmp', options: {recursive: true, mode: 0o700}},
    {root: '/state/work', options: {recursive: true, mode: 0o700}}
  ]);
  assert.deepEqual(Object.keys(handlers), ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP']);
  temp.dispose(first); temp.dispose(first); temp.dispose('/busy');
  handlers.exit(); handlers.exit();
  assert.deepEqual(removed.map(call => call.directory), [first, first, '/busy', second]);
  for (const call of removed) assert.deepEqual(call.options, {recursive: true, force: true});
});

test('each mocked signal disposes all live directories and exits with the conventional code', t => {
  const {temp, handlers, removed} = fixture(t);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const directory = temp.create('clouseau-harness-');
    handlers[signal]();
    assert.equal(removed.at(-1).directory, directory);
    assert.equal(handlers.exitCode, 128 + os.constants.signals[signal]);
  }
});

test('stale sweep rejects foreign names, links, files, live and fresh dirs and tolerates I/O failures', t => {
  const {temp, entries, removed} = fixture(t);
  const live = temp.create('clouseau-base-');
  const add = (name, extra = {}) => entries.set(name, {directory: true, mtimeMs: 0, ...extra});
  for (const name of ['clouseau-v8-AbC123', 'clouseau-v8-empty-xYz789', 'clouseau-base-aaaaaa', 'clouseau-harness-bbbbbb']) add(name);
  add('clouseau-record-abcdef'); add('clouseau-v8-toolong1');
  add('clouseau-v8-linked', {directory: false}); add('clouseau-v8-afile1', {directory: false});
  add(path.basename(live));
  add('clouseau-v8-fresh1', {mtimeMs: 3 * 86400000 - temp.MAX_AGE_MS});
  add('clouseau-v8-stuck1', {busy: true}); add('clouseau-v8-gone01', {gone: true});
  assert.equal(temp.sweepStale(), 4);
  assert.deepEqual(removed.filter(call => !call.directory.endsWith('stuck1')).map(call => path.basename(call.directory)),
    ['clouseau-v8-AbC123', 'clouseau-v8-empty-xYz789', 'clouseau-base-aaaaaa', 'clouseau-harness-bbbbbb']);
  assert.equal(temp.sweepStale({root: '/missing'}), 0);
  entries.clear(); add('clouseau-base-recent', {mtimeMs: 100});
  assert.equal(temp.sweepStale({root: '/custom', now: 201, maxAgeMs: 100}), 1);
  assert.equal(removed.at(-1).directory, '/custom/clouseau-base-recent');
});
