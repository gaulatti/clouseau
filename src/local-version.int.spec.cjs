'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {engineDigest} = require('./local-version.cjs');

test('reviewer identity binds engine sources while excluding checkout-only coverage tooling', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-engine-version-'));
  try {
    for (const directory of ['src', 'policy', 'bin', 'skills', 'scripts']) fs.mkdirSync(path.join(root, directory));
    fs.writeFileSync(path.join(root, 'action.yml'), 'name: Fictional fixture\n');
    fs.writeFileSync(path.join(root, 'src/engine.cjs'), 'module.exports = 1;\n');
    const initial = engineDigest(root);
    assert.equal(initial.length, 64);
    assert.equal(engineDigest(root), initial);
    fs.mkdirSync(path.join(root, 'src/__pycache__')); fs.writeFileSync(path.join(root, 'src/__pycache__/cache.pyc'), 'cache');
    fs.writeFileSync(path.join(root, 'src/engine.test.cjs'), 'test fixture');
    fs.writeFileSync(path.join(root, 'src/test_fixture.py'), 'test fixture');
    assert.equal(engineDigest(root), initial);
    fs.writeFileSync(path.join(root, 'scripts/verify-coverage'), 'local coverage runner edit');
    assert.equal(engineDigest(root), initial);
    fs.writeFileSync(path.join(root, 'scripts/clouseau'), 'review engine entry point');
    assert.notEqual(engineDigest(root), initial);
    const withScript = engineDigest(root);
    fs.writeFileSync(path.join(root, 'policy/change.md'), 'New accepted policy.\n');
    assert.notEqual(engineDigest(root), withScript);
    const withPolicy = engineDigest(root);
    fs.chmodSync(path.join(root, 'src/engine.cjs'), 0o755);
    assert.notEqual(engineDigest(root), withPolicy);
    fs.symlinkSync('engine.cjs', path.join(root, 'src/untrusted.cjs'));
    assert.throws(() => engineDigest(root), /symbolic links/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
  assert.equal(engineDigest().length, 64);
});

test('vendored runtime changes, modes, removal and symbolic substitution change or reject engine identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-vendor-identity-'));
  try {
    for (const directory of ['src', 'policy', 'bin', 'skills', 'scripts']) fs.mkdirSync(path.join(root, directory));
    fs.writeFileSync(path.join(root, 'action.yml'), 'name: Fictional fixture\n');
    fs.writeFileSync(path.join(root, 'src/engine.cjs'), 'module.exports = 1;\n');
    const withoutVendor = engineDigest(root);
    const directory = path.join(root, 'vendor');
    fs.mkdirSync(directory);
    const parser = path.join(directory, 'parser.cjs');
    fs.writeFileSync(parser, 'module.exports = 1;\n');
    const first = engineDigest(root);
    assert.notEqual(first, withoutVendor);
    fs.writeFileSync(parser, 'module.exports = 2;\n');
    const modified = engineDigest(root);
    assert.notEqual(modified, first);
    fs.chmodSync(parser, 0o755);
    assert.notEqual(engineDigest(root), modified);
    fs.unlinkSync(parser);
    fs.symlinkSync('../src/engine.cjs', parser);
    assert.throws(() => engineDigest(root), /symbolic links/);
    fs.rmSync(directory, {recursive: true});
    assert.equal(engineDigest(root), withoutVendor);
    assert.notEqual(engineDigest(root), first);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});
