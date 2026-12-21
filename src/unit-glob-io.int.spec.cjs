'use strict';
// Regression check for the CI unit glob (scripts/verify-coverage runs src/*.test.cjs). A unit test may not require a
// real-I/O fixture helper, and may not perform real filesystem, git or child-process I/O unless the file mocks that module.
// Files that need real I/O are named *.int.spec.cjs (fleet CI/CD standard, leonardo:docs/ci-cd-standard.md) and this check
// is itself an integration spec, so no CI workflow runs it: run it with `node --test src/unit-glob-io.int.spec.cjs`.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HELPERS = ['acceptance-cases', 'local-review-fixture', 'chunked-fixture', 'engine-cache-fixture', 'local-git-fixture',
  'chunked-repo', 'run-acceptance-fixture', 'bootstrap-cli-fixture', 'bootstrap-fixture', 'hosted-large-pr', 'gh-recorder',
  'evaluate-acceptance', 'chunked-measure'];
const REAL_IO = /\b(?:mkdtempSync|tmpdir|spawnSync|execFileSync|execSync|realpathSync|rmSync|mkdirSync|writeFileSync|readFileSync|cpSync)\s*\(|\bgit\s*\(/;

// Source with comments and string literals removed, so a mocked name written as a string never counts as a call.
function code(text) {
  return text.replace(/\/\/[^\n]*/g, '').replace(/'(?:\\.|[^'\\\n])*'/g, "''").replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

const units = fs.readdirSync(__dirname).filter(file => file.endsWith('.test.cjs')).sort();

test('the unit glob is not empty', () => {
  assert.ok(units.length > 50, `found ${units.length} unit files`);
});

test('no unit-glob file requires a real-I/O fixture helper', () => {
  for (const file of units) {
    const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
    for (const helper of HELPERS) {
      assert.doesNotMatch(text, new RegExp(`require\\(['"]\\.\\./test/${helper}\\.cjs['"]\\)`), `${file} requires ${helper}`);
    }
  }
});

test('no unit-glob file performs unmocked real I/O', () => {
  for (const file of units) {
    const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
    // A file that replaces fs or child_process with mock.method serves those calls in memory; the mocks are the proof.
    if (/mock\.method\(\s*(?:fs|cp|childProcess)\b/.test(text)) continue;
    const match = REAL_IO.exec(code(text));
    assert.equal(match, null, `${file} performs real I/O: ${match && match[0]}`);
  }
});
