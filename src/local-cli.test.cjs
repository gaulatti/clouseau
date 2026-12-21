'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {reviewStatus} = require('./local-cli.cjs');

test('quality scope never presents absent historical local verification as a technical pass', () => {
  const summary = reviewStatus();
  assert.equal(summary.decision_scope, 'review_reuse_only');
  assert.equal(summary.local_verification.commands, 'unavailable');
  assert.deepEqual(summary.local_verification.coverage, {status: 'unavailable', passed: false});
  assert.equal(summary.independent_ci_required, true);
  assert.equal(summary.merge_authority, false);
});
