'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {reviewStatus, installation} = require('./local-cli.cjs');
test('quality scope never presents absent historical local verification as a technical pass', () => {
  const summary = reviewStatus();
  assert.equal(summary.decision_scope, 'review_reuse_only');
  assert.equal(summary.local_verification.commands, 'unavailable');
  assert.deepEqual(summary.local_verification.coverage, {status: 'unavailable', passed: false});
  assert.equal(summary.independent_ci_required, true);
  assert.equal(summary.merge_authority, false);
});

// Opt-in maintainer attestation (docs/local-review.md): an enrolled key signs a receipt for another author's pull request.

test('installation() reads the engine checkout through an in-memory git (the real-repository check is local-cli.int.spec.cjs)', t => {
  // External action bundles have no .git metadata; the git boundary is answered by a responder keyed on the git argv.
  const expectedSha = 'c'.repeat(40);
  let dirty = false;
  t.mock.method(require('node:child_process'), 'execFileSync', (program, args) => {
    assert.equal(program, 'git');
    assert.equal(args[0], '-C');
    const command = args.slice(2);
    if (command[0] === 'rev-parse') return `${expectedSha}\n`;
    assert.deepEqual(command, ['status', '--porcelain']);
    return dirty ? ' M uncommitted\n' : '';
  });
  assert.equal(installation().sha, expectedSha);
  assert.equal(installation().clean, true);
  dirty = true;
  assert.equal(installation().clean, false);
});
