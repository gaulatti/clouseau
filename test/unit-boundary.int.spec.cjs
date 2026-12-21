'use strict';
// Repository inspection uses real filesystem reads, so this regression is intentionally outside the CI unit glob.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const parser = require('../vendor/babel-parser/index.cjs');
const root = path.join(__dirname, '..');
const blocked = new Set(['local-review-fixture.cjs', 'acceptance-cases.cjs', 'run-acceptance-fixture.cjs'].map(n => path.join(__dirname, n)));
function visit(node, callback) {
  if (!node || typeof node !== 'object') return;
  callback(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'comments') continue;
    if (Array.isArray(value)) value.forEach(child => visit(child, callback));
    else if (value && typeof value === 'object') visit(value, callback);
  }
}
function dependencies(file) {
  const out = [];
  if (!file.endsWith('.cjs')) return out;
  visit(parser.parse(fs.readFileSync(file, 'utf8'), {sourceType: 'unambiguous'}).program, node => {
    if (node.type !== 'CallExpression' || node.callee.name !== 'require') return;
    const request = node.arguments[0]?.value;
    if (typeof request === 'string' && request.startsWith('.')) out.push(require.resolve(path.resolve(path.dirname(file), request)));
  });
  return out;
}
test('the complete CI unit glob cannot transitively load real review fixture helpers', () => {
  const seen = new Set();
  function check(file, chain) {
    assert.ok(!blocked.has(file), [...chain, file].map(p => path.relative(root, p)).join(' -> '));
    if (seen.has(file)) return;
    seen.add(file);
    dependencies(file).forEach(next => check(next, [...chain, file]));
  }
  fs.readdirSync(path.join(root, 'src')).filter(n => n.endsWith('.test.cjs')).forEach(n => check(path.join(root, 'src', n), []));
});
test('the fixture review remains an integration spec and CI entry points select only unit names', () => {
  assert.equal(fs.existsSync(path.join(root, 'src/local-review.test.cjs')), false);
  assert.match(fs.readFileSync(path.join(root, 'src/local-review.int.spec.cjs'), 'utf8'), /await fixture\(/);
  for (const entry of ['action.yml', 'scripts/verify-coverage', 'scripts/verify-archive']) {
    const text = fs.readFileSync(path.join(root, entry), 'utf8');
    assert.ok(text.includes('src/*.test.cjs'), entry);
    assert.doesNotMatch(text, /src\/[^\s]*\.(?:int|db|http|tenancy)\.spec\.cjs/, entry);
  }
  for (const workflow of fs.readdirSync(path.join(root, '.github/workflows'))) {
    const text = fs.readFileSync(path.join(root, '.github/workflows', workflow), 'utf8');
    assert.doesNotMatch(text, /(?:\.int\.spec\.cjs|test\/unit-boundary|test\/integration\/)/, workflow);
  }
});
test('the runtime guard rejects each reported I/O operation even if its error is caught', () => {
  const {spawnSync} = require('node:child_process');
  const guard = path.join(__dirname, 'unit-io-guard.cjs');
  for (const [name, script] of [
    ['mkdtempSync', "require('node:fs').mkdtempSync('/unit-must-not-create-')"],
    ['writeFileSync', "require('node:fs').writeFileSync('/unit-must-not-write', 'x')"],
    ['spawnSync', "require('node:child_process').spawnSync(process.execPath, ['--version'])"],
  ]) {
    const result = spawnSync(process.execPath, ['--require', guard, '-e', `try { ${script}; } catch {}`], {encoding: 'utf8'});
    assert.equal(result.status, 1, name);
    assert.ok(result.stderr.includes(`Unmocked unit I/O: ${name}`), result.stderr);
  }
  const mocked = spawnSync(process.execPath, ['--require', guard, '-e', `
    const {mock} = require('node:test');
    const fs = require('node:fs');
    const cp = require('node:child_process');
    mock.method(fs, 'mkdtempSync', () => '/virtual/unit');
    mock.method(fs, 'writeFileSync', () => undefined);
    mock.method(cp, 'spawnSync', () => ({status: 0}));
    fs.mkdtempSync('/virtual/'); fs.writeFileSync('/virtual/file', 'x'); cp.spawnSync('mock');
    mock.restoreAll();
  `], {encoding: 'utf8'});
  assert.equal(mocked.status, 0, mocked.stderr);
});
