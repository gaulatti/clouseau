'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const semantics = require('./review-semantics.cjs');

const H = char => char.repeat(64);

// The engine checkout is an in-memory tree. Each test installs its own fs.lstatSync, fs.readdirSync and fs.readFileSync (restored
// when the test ends) that answer from a map of absolute path to a directory, a file ({text, mode}) or a symbolic link ({link}).
function virtualFs(t) {
  const tree = new Map();
  const missing = name => Object.assign(new Error(`ENOENT: no such file or directory, '${name}'`), {code: 'ENOENT'});
  t.mock.method(fs, 'lstatSync', name => {
    const node = tree.get(name);
    if (!node) throw missing(name);
    return {isSymbolicLink: () => node.link === true, isDirectory: () => node.dir === true, mode: node.mode ?? 0o100644};
  });
  t.mock.method(fs, 'readdirSync', name => {
    if (tree.get(name)?.dir !== true) throw missing(name);
    return [...tree.keys()].filter(key => path.dirname(key) === name).map(key => path.basename(key));
  });
  t.mock.method(fs, 'readFileSync', (name, encoding) => {
    const node = tree.get(name);
    if (!node || node.text === undefined) throw missing(name);
    return encoding ? node.text : Buffer.from(node.text);
  });
  return tree;
}

// A minimal engine tree in `tree`: one semantic source, one neutral file, and optionally the statement for it.
function engine(tree, {root = path.join(path.sep, 'virtual', crypto.randomUUID()), statement, files = {}} = {}) {
  const put = (relative, node) => {
    const parts = relative.split('/');
    for (let index = 1; index < parts.length; index++) tree.set(path.join(root, ...parts.slice(0, index)), {dir: true});
    tree.set(path.join(root, ...parts), node);
  };
  tree.set(root, {dir: true});
  for (const directory of ['src', 'policy', 'bin', 'skills', 'scripts']) put(directory, {dir: true});
  put('action.yml', {text: 'name: Fictional fixture\n'});
  put('src/rules.cjs', {text: 'module.exports = 1;\n'});
  put('src/review-cost.cjs', {text: 'module.exports = 2;\n'});
  if (statement !== undefined) put(semantics.STATEMENT, {text: typeof statement === 'string' ? statement : JSON.stringify(statement)});
  for (const [relative, node] of Object.entries(files)) put(relative, node);
  return root;
}

test('the semantic entries are exactly what the digest covers', t => {
  const tree = virtualFs(t);
  const root = engine(tree);
  const list = semantics.entries(root);
  assert.deepEqual(list.map(entry => entry[0]), ['action.yml', 'src/rules.cjs']);
  assert.equal(semantics.digestOf(list), semantics.semanticsDigest(root));
  assert.equal(semantics.digestOf(list), crypto.createHash('sha256').update(JSON.stringify([semantics.DOMAIN, list])).digest('hex'));
});

test('the digest covers every engine file except tests and listed neutral files', t => {
  const tree = virtualFs(t);
  const root = engine(tree);
  const at = name => path.join(root, name);
  const first = semantics.semanticsDigest(root);
  assert.match(first, /^[a-f0-9]{64}$/);
  // Neutral files, tests and caches never move it.
  tree.get(at('src/review-cost.cjs')).text = 'module.exports = 3;\n';
  tree.set(at('src/rules.test.cjs'), {text: 'test'});
  tree.set(at('src/test_fixture.py'), {text: 'test'});
  tree.set(at('src/__pycache__'), {dir: true});
  tree.set(at('src/__pycache__/x.pyc'), {text: 'cache'});
  tree.set(at(semantics.STATEMENT), {text: '{}'});
  assert.equal(semantics.semanticsDigest(root), first);
  assert.deepEqual(semantics.classify(root).filter(file => !file.semantic).map(file => file.path).sort(), [semantics.STATEMENT, 'src/review-cost.cjs'].sort());
  // Everything else does, including a brand new, unlisted file, a mode change and a policy edit.
  for (const change of [
    () => {tree.get(at('src/rules.cjs')).text = 'module.exports = 9;\n';},
    () => tree.set(at('src/new-module.cjs'), {text: 'module.exports = 1;\n'}),
    () => {tree.get(at('src/rules.cjs')).mode = 0o100755;},
    () => tree.set(at('policy/rules.md'), {text: 'Accepted policy.\n'}),
    () => {tree.get(at('action.yml')).text = 'name: Changed\n';},
  ]) {
    const before = semantics.semanticsDigest(root);
    change();
    assert.notEqual(semantics.semanticsDigest(root), before);
  }
  tree.set(at('src/link.cjs'), {link: true});
  assert.throws(() => semantics.semanticsDigest(root), /symbolic links/);
});

test('a statement must be exactly the documented shape', () => {
  const good = {version: 1, current: H('a'), compatible: [H('b'), H('c')]};
  assert.deepEqual(semantics.parseStatement(JSON.stringify(good)), good);
  assert.equal(semantics.render(good), `${JSON.stringify(good, null, 2)}\n`);
  assert.throws(() => semantics.parseStatement('{'), /not JSON/);
  for (const bad of [null, [], 'text', {...good, extra: 1}, {...good, version: 2}, {...good, current: 'abc'},
    {...good, compatible: 'x'}, {...good, compatible: [H('b'), 'abc']}, {...good, compatible: [H('b'), H('b')]},
    {...good, compatible: [H('a')]}, {...good, compatible: Array.from({length: 65}, (_, index) => index.toString(16).padStart(64, '0'))}]) {
    assert.throws(() => semantics.parseStatement(JSON.stringify(bad)), /malformed/);
  }
  const full = Array.from({length: 64}, (_, index) => (index + 1).toString(16).padStart(64, '0'));
  assert.equal(semantics.parseStatement(JSON.stringify({...good, compatible: full})).compatible.length, 64);
});

test('a bump keeps or retires the previous semantics and never lists the current ones', () => {
  const previous = {version: 1, current: H('a'), compatible: [H('b')]};
  assert.equal(semantics.next(previous, H('a'), true), previous);
  assert.deepEqual(semantics.next(previous, H('c'), true), {version: 1, current: H('c'), compatible: [H('a'), H('b')]});
  assert.deepEqual(semantics.next(previous, H('c'), false), {version: 1, current: H('c'), compatible: []});
  // Returning to older semantics removes them from the list instead of listing the current digest.
  assert.deepEqual(semantics.next(previous, H('b'), true), {version: 1, current: H('b'), compatible: [H('a')]});
  const full = Array.from({length: 64}, (_, index) => (index + 1).toString(16).padStart(64, '0'));
  const grown = semantics.next({version: 1, current: H('a'), compatible: full}, H('c'), true);
  assert.equal(grown.compatible.length, 64); assert.equal(grown.compatible[0], H('a')); assert.ok(!grown.compatible.includes(full[63]));
});

test('only a listed digest of the very checkout that was read is accepted, and any doubt refuses', t => {
  const tree = virtualFs(t);
  const root = engine(tree);
  const live = semantics.semanticsDigest(root);
  const old = H('1');
  tree.set(path.join(root, semantics.STATEMENT), {text: JSON.stringify({version: 1, current: live, compatible: [old]})});
  const accept = semantics.acceptor(root);
  assert.equal(semantics.acceptor(root), accept);
  assert.equal(accept(live), true); assert.equal(accept(old), true);
  assert.equal(accept(H('2')), false); assert.equal(accept('abc'), false); assert.equal(accept(undefined), false);
  assert.equal(accept('A'.repeat(64)), false);
  // A statement that describes another tree vouches for nothing, not even its own current digest. A missing or malformed
  // statement refuses too.
  const stale = engine(tree, {statement: {version: 1, current: H('9'), compatible: [H('1')]}});
  const missing = engine(tree);
  const broken = engine(tree, {statement: '{'});
  for (const candidate of [stale, missing, broken]) {
    const refuse = semantics.acceptor(candidate);
    assert.equal(refuse(H('1')), false); assert.equal(refuse(H('9')), false); assert.equal(refuse(semantics.semanticsDigest(candidate)), false);
  }
});

test('with no argument every function reads this checkout', t => {
  const tree = virtualFs(t);
  const root = path.join(__dirname, '..');
  engine(tree, {root});
  const live = semantics.semanticsDigest(root);
  assert.equal(semantics.semanticsDigest(), live);
  assert.deepEqual(semantics.entries().map(entry => entry[0]), ['action.yml', 'src/rules.cjs']);
  assert.ok(semantics.classify().some(file => file.path === 'src/review-cost.cjs' && !file.semantic));
  tree.set(path.join(root, semantics.STATEMENT), {text: semantics.render({version: 1, current: live, compatible: []})});
  assert.equal(semantics.readStatement().current, live);
  assert.equal(semantics.acceptor()(live), true);
});
