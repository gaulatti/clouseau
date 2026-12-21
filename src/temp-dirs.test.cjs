'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const temp = require('./temp-dirs.cjs');

test('temporary directory lifecycle and sweeping use only mocked filesystem, clocks and process handlers', t => {
  const handlers = new Map(); const removed = []; const exits = [];
  t.mock.method(process, 'on', (name, fn) => {handlers.set(name, fn); return process;});
  t.mock.method(process, 'exit', code => exits.push(code));
  t.mock.method(os, 'tmpdir', () => '/virtual/tmp');
  t.mock.method(os, 'homedir', () => '/virtual/home');
  t.mock.method(Date, 'now', () => 1000);
  t.mock.method(fs, 'mkdirSync', () => {});
  let suffix = 'abcdef';
  t.mock.method(fs, 'mkdtempSync', prefix => prefix + suffix);
  t.mock.method(fs, 'rmSync', name => {if (name.endsWith('stuck1')) throw new Error('busy'); removed.push(name);});
  t.mock.method(fs, 'readdirSync', root => {
    if (root === '/missing') throw new Error('missing');
    return ['foreign', 'clouseau-v8-abcdef', 'clouseau-v8-stuck1', 'clouseau-v8-fresh1', 'clouseau-v8-linked', 'clouseau-v8-gone01', 'clouseau-base-live01'];
  });
  t.mock.method(fs, 'lstatSync', name => {
    if (name.endsWith('gone01')) throw new Error('gone');
    return {isDirectory: () => !name.endsWith('linked'), mtimeMs: name.endsWith('fresh1') ? 1000 : 0};
  });
  assert.equal(temp.stateDirectory(), '/virtual/home/.local/share/clouseau');
  assert.equal(temp.workDirectory(), '/virtual/home/.local/share/clouseau/work');
  assert.equal(temp.workDirectory('/state'), '/state/work');
  assert.equal(temp.create('clouseau-v8-'), '/virtual/tmp/clouseau-v8-abcdef');
  temp.dispose('/virtual/tmp/clouseau-v8-abcdef');
  suffix = 'live01'; temp.create('clouseau-base-');
  assert.equal(temp.sweepStale({maxAgeMs: 500}), 1);
  assert.equal(temp.sweepStale({root: '/missing'}), 0);
  assert.equal(temp.sweepStale(), 0);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    temp.create('clouseau-base-', '/virtual/work'); handlers.get(signal)();
    assert.equal(exits.at(-1), 128 + os.constants.signals[signal]);
  }
  temp.create('clouseau-base-'); handlers.get('exit')();
  temp.dispose('/virtual/stuck1');
  assert.ok(removed.includes('/virtual/work/clouseau-base-live01'));
});
