'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {git, readLocalConfig, githubRepository, collectLocal, assertUnchanged, SourceNotFound} = require('./local-git.cjs');

test('local configuration is independent of CI and refuses missing commands or unsafe paths', () => {
  assert.throws(() => readLocalConfig(null), /Invalid local-only/);
  assert.throws(() => readLocalConfig({version: 1}), /Invalid local-only/);
});

const timed = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['npm', 'test'], ['npm', 'run', 'lint']],
  coverage: {format: 'istanbul', report: 'coverage.json', source_directory: 'src'}};

test('local configuration accepts timeout_seconds for a recipe command under both versions', () => {
  for (const recipe of [timed, {...timed, version: 2, coverage: [timed.coverage]}]) {
    for (const timeout_seconds of [{'0': 900}, {'0': 1, '1': 3600}, {}]) {
      const value = {...recipe, timeout_seconds};
      assert.equal(readLocalConfig(value), value, `v${recipe.version} ${JSON.stringify(timeout_seconds)}`);
    }
  }
});

for (const [name, values] of [
  ['a non-object', [null, [], [900], 900, '900', true, undefined]],
  ['an index at or beyond verification.length', [{'2': 900}, {'10': 900}]],
  ['a non-decimal key', [{first: 900}, {'01': 900}, {'-1': 900}, {'1.0': 900}, {'0x1': 900}, {' 1': 900}, {'': 900}]],
  ['a non-integer value', [{'0': 1.5}, {'0': '900'}, {'0': null}, {'0': true}]],
  ['a value of 0', [{'0': 0}]],
  ['a value of 3601', [{'0': 3601}]]
]) {
  test(`local configuration rejects timeout_seconds with ${name}`, () => {
    for (const timeout_seconds of values) {
      assert.throws(() => readLocalConfig({...timed, timeout_seconds}),
        /^Error: Invalid local-only Clouseau configuration: timeout_seconds /, JSON.stringify(timeout_seconds));
    }
  });
}

const UNAVAILABLE = 'not available as complete text within the evidence budget';

const lockfixture = require('../test/fixtures/lockfiles.cjs');
const {LOCKFILE_PATCH} = require('./lockfile-summary.cjs');
