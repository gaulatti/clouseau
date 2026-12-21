'use strict';
// The proof that only `clouseau review` (and the refresh and attestation reviews built on it) acts on `"review_history":
// "pull_request"`: every other reader of `.clouseau-local.json` accepts the key and does exactly what it does without it,
// and none of them runs gh (a recording gh first on PATH stays silent, test/gh-recorder.cjs). The CI assessment and gate of a
// receipt whose accepted recipe carries the key are in acceptance-controller-ledger-matrix.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {readLocalConfig} = require('./local-git.cjs');
const {coverageParts, OPTIONAL_LOCAL_KEYS} = require('./coverage-plan.cjs');
const gate = require('./coverage-gate.cjs');
const {digest} = require('./acceptance.cjs');
const cli = require('./installation-cli.cjs');
const bootstrap = require('./installation-bootstrap.cjs');
const attestation = require('./verification-attestation.cjs');
const receipts = require('./local-receipt.cjs');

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

const istanbul = (source, hits) => ({[source]: {path: source,
  statementMap: {0: {start: {line: 1, column: 0}, end: {line: 1, column: 9}}, 1: {start: {line: 2, column: 0}, end: {line: 2, column: 9}}},
  s: {0: 1, 1: hits}, branchMap: {0: {loc: {start: {line: 2}}, locations: [{start: {line: 2}}, {start: {line: 2}}]}}, b: {0: [1, hits]}}});
