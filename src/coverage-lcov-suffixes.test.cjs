'use strict';
// Filesystem/process scenarios are preserved in coverage-lcov-suffixes.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const gate = require('./coverage-gate.cjs');

const {coverageParts} = require('./coverage-plan.cjs');

const {validPartShape, validateSourceSuffixes} = require('./coverage-util.cjs');

const SWIFT = ['.swift'];

test('suffix declarations are validated: one to eight distinct lowercase suffixes, lcov parts only', () => {
  for (const good of [['.swift'], ['.rs', '.c', '.h'], ['.a1b2c3d4'], Array.from({length: 8}, (_, index) => `.s${index}`)]) {
    assert.deepEqual(validateSourceSuffixes(good), good);
  }
  for (const bad of [undefined, null, 'swift', '.swift', [], [''], ['swift'], ['.'], ['.Swift'], ['.sw ift'], ['.swift/'], ['.a.b'], ['.abcdefghi'], [1], [null],
    ['.rs', '.rs'], Array.from({length: 9}, (_, index) => `.s${index}`), {length: 1, 0: '.rs'}]) {
    assert.throws(() => validateSourceSuffixes(bad), /source_suffixes must be/);
  }
  const part = extra => ({format: 'lcov', report: 'r.lcov', source_directory: 'Sources', ...extra});
  assert.equal(validPartShape(part({source_suffixes: SWIFT})), true);
  assert.equal(validPartShape(part({source_suffixes: SWIFT, package_directory: 'Sources'})), true);
  assert.equal(validPartShape(part({source_suffixes: []})), false);
  assert.equal(validPartShape(part({source_suffixes: ['.rs', '.rs']})), false);
  assert.equal(validPartShape(part({source_suffixes: SWIFT, extra: 1})), false);
  assert.equal(validPartShape({...part({source_suffixes: SWIFT}), format: 'istanbul'}), false);
  assert.equal(validPartShape({format: 'lcov', report: 'r', source_suffixes: SWIFT}), false);
  const recipe = coverage => ({version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['true']], coverage});
  assert.deepEqual(coverageParts(recipe([part({source_suffixes: SWIFT})])), [part({source_suffixes: SWIFT})]);
  assert.deepEqual(coverageParts(recipe([part()])), [part()]);
  assert.throws(() => coverageParts(recipe([part({source_suffixes: []})])), /Invalid local-only/);
  assert.throws(() => coverageParts(recipe([{...part({source_suffixes: SWIFT}), format: 'go'}])), /Invalid local-only/);
});

test('suffix declarations are refused for formats other than lcov', () => {
  assert.throws(() => gate.counters({}, '.', 'istanbul', '.', undefined, {suffixes: SWIFT}), /only for the lcov format/);
});
