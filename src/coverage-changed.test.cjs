'use strict';
const {everyOptional} = require('../test/local-optional-keys.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');
const changed = require('./coverage-changed.cjs');
const {validateConfig} = require('./config.cjs');
const valid = require('../examples/colombo.json');

test('the mode defaults to exact, is validated, and selects wording without altering the default text', () => {
  assert.equal(changed.modeOf(undefined), 'exact');
  assert.equal(changed.modeOf({}), 'exact');
  assert.equal(changed.modeOf({coverage: {mode: 'changed_lines'}}), 'changed_lines');
  assert.equal(changed.requirement({}).full, 'exact 100% line and branch coverage');
  assert.equal(changed.requirement({}).waiting, 'exact 100% coverage');
  assert.equal(changed.requirement({}).brief, 'exact coverage');
  assert.match(changed.requirement({coverage: {mode: 'changed_lines'}}).full, /changed lines and branches/);
  for (const mode of ['exact', 'changed_lines']) assert.deepEqual(validateConfig({...valid, coverage: {mode}}).coverage, {mode});
  assert.equal(validateConfig(valid).coverage, undefined);
  for (const coverage of [null, [], 'changed_lines', {}, {mode: 'all'}, {mode: 'exact', extra: 1}, {mode: 7}]) {
    assert.throws(() => validateConfig({...valid, coverage}), /coverage\.mode/);
  }
});

test('diffs yield added and modified lines only and reject what cannot be read exactly', () => {
  const text = ['diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -1,2 +3,2 @@', '-x', '-w', '+y', '+v', '@@ -9 +11 @@', '-a', '+z', '@@ -20,2 +20,0 @@', '-p', '-o',
    'diff --git a/gone.js b/gone.js', '--- a/gone.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-q', ''].join('\n');
  assert.deepEqual([...changed.parseDiff(text)], [['a.js', new Set([3, 4, 11])]]);
  assert.deepEqual([...changed.parseDiff('')], []);
  // A path with a space carries a trailing tab; an added line that looks like a header stays content.
  const spaced = ['--- a/my file.ts\t', '+++ b/my file.ts\t', '@@ -1,2 +1,3 @@', '-old', '-x', '++ b/sneaky.ts', '+++ b/other.ts', '\\ No newline at end of file',
    '+more', '@@ -9,0 +12,1 @@', '+last', ''].join('\n');
  assert.deepEqual([...changed.parseDiff(spaced)], [['my file.ts', new Set([1, 2, 3, 12])]]);
  assert.throws(() => changed.parseDiff('+++ "b/odd\\tname.js"\n@@ -1 +1 @@\n'), /quoted path/);
  assert.throws(() => changed.parseDiff('+++ b/a.js\n@@ nonsense @@\n'), /Malformed diff hunk/);
});

const detail = (lines, branches = []) => new Map([['/w/a.js', {lines: new Map(lines), branches}]]);
const baseline = {lines: [10, 5], branches: [4, 2]};
const enforce = (options) => changed.enforceChanged({directory: '/w', baseline, totals: {lines: [10, 5], branches: [4, 2]},
  changed: new Map([['/w/a.js', new Set([2, 3])], ['/w/other.js', new Set([1])]]), ...options});

const istanbulReport = (source, hits) => ({[source]: {path: source,
  statementMap: {0: {start: {line: 1, column: 0}, end: {line: 1, column: 9}}, 1: {start: {line: 2, column: 0}, end: {line: 2, column: 9}}},
  s: {0: 1, 1: hits}, branchMap: {0: {loc: {start: {line: 2}}, locations: [{start: {line: 2}}, {start: {line: 2}}]}}, b: {0: [1, hits]}}});

const LCOV = (file, brLine) => `TN:\nSF:${file}\nDA:1,1\nDA:2,1\nLF:2\nLH:2\nBRDA:${brLine},0,0,1\nBRDA:${brLine},0,1,-\nBRF:2\nBRH:1\nend_of_record\n`;
