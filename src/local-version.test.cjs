'use strict';
// Unit counterpart of src/local-version.int.spec.cjs: the filesystem is mocked with an in-memory tree, so no real file or
// directory is read and the coverage gate exercises every engineDigest branch.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {engineDigest} = require('./local-version.cjs');

const ROOT = path.join(path.sep, 'fictional-engine');
const file = (content, mode = 0o644) => ({type: 'file', content, mode});
const dir = () => ({type: 'dir'});
const link = () => ({type: 'link'});

function base() {
  return {
    'action.yml': file('name: fixture\n'),
    'src': dir(), 'src/engine.cjs': file('module.exports = 1;\n'),
    'policy': dir(), 'policy/change.md': file('policy\n'),
    'bin': dir(), 'bin/clouseau.cjs': file('bin\n', 0o755),
    'skills': dir(), 'skills/SKILL.md': file('skill\n'),
    'scripts': dir(), 'scripts/clouseau': file('entry\n', 0o755), 'scripts/verify-coverage': file('runner\n', 0o755),
  };
}

// Computes engineDigest over an in-memory tree, with the four fs functions it uses replaced for the duration of the call.
function digestOf(entries, root = ROOT) {
  const nodes = new Map(Object.entries(entries).map(([relative, entry]) => [path.join(root, relative), entry]));
  const missing = filename => Object.assign(new Error(`ENOENT: ${filename}`), {code: 'ENOENT'});
  const node = filename => nodes.get(filename) || (() => { throw missing(filename); })();
  const originals = {lstatSync: fs.lstatSync, readdirSync: fs.readdirSync, readFileSync: fs.readFileSync, existsSync: fs.existsSync};
  Object.assign(fs, {
    lstatSync: filename => {
      const entry = node(filename);
      return {isSymbolicLink: () => entry.type === 'link', isDirectory: () => entry.type === 'dir', mode: entry.mode || 0};
    },
    readdirSync: filename => {
      node(filename);
      return [...nodes.keys()].filter(key => path.dirname(key) === filename).map(key => path.basename(key));
    },
    readFileSync: filename => Buffer.from(node(filename).content),
    existsSync: filename => nodes.has(filename),
  });
  try {return engineDigest(root);}
  finally {Object.assign(fs, originals);}
}

test('engine identity binds engine source, modes and vendored files, and ignores caches, tests and the coverage runner (mocked filesystem)', () => {
  const initial = digestOf(base());
  assert.match(initial, /^[a-f0-9]{64}$/);
  assert.equal(digestOf({...base(), 'scripts/verify-coverage': file('edited runner\n', 0o644)}), initial);
  assert.equal(digestOf({...base(), 'src/__pycache__': dir(), 'src/__pycache__/cache.pyc': file('cache')}), initial);
  assert.equal(digestOf({...base(), 'src/engine.test.cjs': file('test'), 'src/test_fixture.py': file('test')}), initial);
  assert.notEqual(digestOf({...base(), 'scripts/clouseau': file('changed\n', 0o755)}), initial);
  assert.notEqual(digestOf({...base(), 'scripts/clouseau': file('entry\n', 0o644)}), initial);
  assert.notEqual(digestOf({...base(), 'policy/change.md': file('new policy\n')}), initial);
  assert.notEqual(digestOf({...base(), 'vendor': dir(), 'vendor/lib.js': file('vendored')}), initial);
});

test('a symbolic link anywhere in engine source is refused (mocked filesystem)', () => {
  assert.throws(() => digestOf({...base(), 'src/untrusted.cjs': link()}), /symbolic links/);
});
