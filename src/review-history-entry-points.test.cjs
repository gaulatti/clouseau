'use strict';
// Filesystem/process scenarios are preserved in review-history-entry-points.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const {readLocalConfig} = require('./local-git.cjs');

const {coverageParts, OPTIONAL_LOCAL_KEYS} = require('./coverage-plan.cjs');

const KEY = {review_history: 'pull_request'};

const v1 = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['npm', 'test']],
  coverage: {format: 'istanbul', report: 'cov.json', source_directory: 'src'}};

const v2 = {...v1, version: 2, coverage: [v1.coverage]};

test('readLocalConfig and the coverage plan accept review_history only as "pull_request", under both recipe versions', () => {
  assert.ok(OPTIONAL_LOCAL_KEYS.includes('review_history'));
  for (const recipe of [v1, v2]) {
    assert.equal(readLocalConfig({...recipe, ...KEY}).review_history, 'pull_request');
    assert.deepEqual(coverageParts({...recipe, ...KEY}), coverageParts(recipe));
    assert.deepEqual(coverageParts({...recipe, ...KEY}, {allowUnsupported: true}), coverageParts(recipe, {allowUnsupported: true}));
    for (const value of ['local', 'pull-request', '', true, null, 1, ['pull_request']]) {
      assert.throws(() => readLocalConfig({...recipe, review_history: value}),
        error => error.message === 'Invalid local-only Clouseau configuration: review_history must be "pull_request" when set', JSON.stringify(value));
    }
  }
  // A near-miss name stays an unknown version 2 field.
  assert.throws(() => readLocalConfig({...v2, reviewhistory: 'pull_request'}), /Invalid local-only Clouseau coverage configuration/);
});
