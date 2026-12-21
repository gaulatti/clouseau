'use strict';
// Regression check for the CI unit gate (src/*.test.cjs): no unit file may build a real Git repository.
// It reads the source files from disk, so it is an integration-convention file that no CI workflow runs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname);
const unitFiles = fs.readdirSync(src).filter(name => name.endsWith('.test.cjs')).sort();

// Files that built a real Git repository at the pinned base (each run under a git-logging PATH shim).
// Their real-Git cases moved to `<name>.int.spec.cjs`, so the unit gate keeps only the mocked cases.
const movedToIntegration = ['agent-install', 'central-version', 'chunked-wiring', 'coverage-changed', 'coverage-declared',
  'coverage-lcov-suffixes', 'coverage-plan', 'empty-file', 'engine-pin', 'file-segments', 'installation-agent',
  'installation-bootstrap', 'installation-cli', 'installation-harness-validation', 'local-agent', 'local-cli-hold',
  'local-cli', 'local-cli-review-history', 'local-git', 'local-receipt-binding', 'local-receipt', 'local-source-budget',
  'pr-refresh-binding', 'pr-refresh-human-review', 'pr-refresh-repin', 'pr-refresh', 'receipt-declarations',
  'receipt-parts', 'review-history-entry-points', 'updater', 'wiki-git'];

const realGitSpawn = /\b(?:execFileSync|execSync|spawnSync|spawn|execFile)\(\s*['"]git['"]/;

test('no unit file requires the real-Git fixture', () => {
  for (const name of unitFiles) {
    assert.doesNotMatch(fs.readFileSync(path.join(src, name), 'utf8'), /local-git-fixture/, name);
  }
});

test('no unit file spawns Git or runs git init directly', () => {
  for (const name of unitFiles) {
    const text = fs.readFileSync(path.join(src, name), 'utf8');
    assert.doesNotMatch(text, realGitSpawn, name);
    assert.doesNotMatch(text, /['"]init['"],\s*['"]-q['"]/, name);
  }
});

test('every moved real-Git file keeps its real-Git cases in an integration file', () => {
  for (const name of movedToIntegration) {
    assert.ok(fs.existsSync(path.join(src, `${name}.int.spec.cjs`)), `${name}.int.spec.cjs is missing`);
  }
});
