'use strict';

// Repository-selection regression: reads real source files, so this check is
// itself an integration spec and is never part of the CI unit glob.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const unitNames = fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.test.cjs'));

for (const name of ['hosted-chunked-flow', 'receipt-importers', 'qualification', 'v8-coverage', 'acceptance-controller']) {
  test(`${name}: filesystem assertions stay in an integration spec outside the unit selection`, () => {
    assert.ok(!unitNames.includes(`${name}.test.cjs`));
    assert.match(read(`src/${name}.int.spec.cjs`), /\btest\(/);
    assert.match(read(`src/${name}.int.spec.cjs`), /\bassert\./);
  });
}

test('coverage, approval policy and archive select only the unit suffix', () => {
  for (const file of ['scripts/verify-coverage', 'action.yml', 'scripts/verify-archive']) {
    const commands = read(file).split('\n').filter(line => line.includes('--test'));
    assert.ok(commands.some(line => line.includes('src/*.test.cjs')), file);
    assert.ok(commands.every(line => !/int\.spec|src\/\*\.cjs/.test(line)), file);
  }
  for (const name of fs.readdirSync(path.join(root, '.github/workflows'))) {
    assert.doesNotMatch(read(`.github/workflows/${name}`), /--test[^\n]*int\.spec/);
  }
});

test('remaining filesystem imports belong to reviewed in-memory unit doubles', () => {
  const mocked = new Set(['config.test.cjs', 'coverage-lcov-mocked.test.cjs',
    'review-compatibility-cli-mocked.test.cjs', 'review-semantics.test.cjs']);
  for (const name of unitNames) {
    const source = read(`src/${name}`);
    if (/require\(['"](?:node:)?fs(?:\/promises)?['"]\)/.test(source)) {
      assert.ok(mocked.has(name), `${name}: mock filesystem calls or use the integration suffix`);
      assert.match(source, /mock\.method\(fs,/);
    }
    assert.doesNotMatch(source, /require\(['"]\.\.\/test\/(?:local-review-fixture|acceptance-cases|chunked-fixture|chunked-measure|measure-requests|wiki-batching\.spec)\.cjs['"]\)/,
      `${name}: filesystem-backed shared fixture`);
    assert.doesNotMatch(source, /\b(?:collectSnapshot|inspect|gradeReport|reviewChange|investigateChange)\(/,
      `${name}: review entry points read the policy file`);
  }
});
