'use strict';
// Gate behavior under the protected local_review.base_moved setting. Kept apart from acceptance-controller.test.cjs so a change here does not resend that file as review evidence.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createPolicy} = require('./policy.cjs');
const {modelTemplate} = require('./acceptance-review.cjs');
const {createAcceptancePolicy} = require('./acceptance-controller.cjs');
const {validateConfig} = require('./config.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');

const base = {...require('../test/fixtures/config.json'), version: 2, repository_policy: '.github/clouseau.md', readme: 'README.md', acceptance: {
  examiner: 'deepseek-flash', challenger: 'deepseek-flash', grader: 'deepseek', grading_model: 'deepseek-flash', repair_attempts: 2,
}};
const keys = crypto.generateKeyPairSync('ed25519');
const trust = extra => ({mode: 'optional', reviewer_digest: require('./local-version.cjs').engineDigest(), max_age_seconds: 172800,
  keys: [{id: 'fixture', issuer: 'fixture-runner', github_actor: 'contributor', revoked: false,
    public_key: keys.publicKey.export({type: 'spki', format: 'pem'})}], ...extra});
const configured = extra => ({...base, local_review: trust(extra)});
const MOVED = 'e'.repeat(40);
const UPDATED = 'd'.repeat(40);

// Today's needs-branch-update notice and error, copied literally from the engine before base_moved existed. Under "hold" or
// absent the gate must post exactly this, byte for byte.
const todayNotice = ({head, from, to, number}) => `<!-- clouseau-needs-branch-update:${head}:${to} -->\n## Clouseau: branch update needed\n\n` +
  `**Cause:** \`base_moved\`: \`main\` moved from \`${from.slice(0, 12)}\` to \`${to.slice(0, 12)}\` after revision \`${head.slice(0, 12)}\` was assessed, ` +
  'so it was not merged. The assessment and the exact-head approval are bound to the old base and cannot be reused; neither is a local review ' +
  'receipt, unless the protected `local_review.binding` is `"diff"` and the update leaves its diff unchanged. Re-running the failed job cannot succeed.\n\n' +
  `**Next steps:**\n\n1. Update this branch with the latest \`main\` using your own credentials so verification starts: \`gh pr update-branch ${number}\` ` +
  '(or the "Update branch" button, or `git fetch origin && git merge origin/main` and push; never rebase).\n' +
  '2. Wait: Clouseau re-verifies and re-reviews the new revision automatically.\n' +
  `3. Only if this repository requires a local review receipt: run \`clouseau refresh --pr ${number}\`, which merges the base and, unless a ` +
  '`binding: "diff"` receipt still covers the unchanged diff, reviews and publishes the new head and updates the marker in the pull request description.';
const TODAY_ERROR = 'Needs branch update: main moved after approval; update this PR branch so the new revision is verified and reviewed';

test('base_moved is valid only as "hold" or "update" together with binding "diff"', () => {
  for (const value of ['hold', 'update']) {
    assert.equal(validateConfig(configured({binding: 'diff', base_moved: value})).local_review.base_moved, value);
    assert.throws(() => validateConfig(configured({base_moved: value})), /base_moved must be "hold" or "update" when set, and only together with binding "diff"/);
  }
  for (const value of ['merge', 'Update', '', null, true, 1]) {
    assert.throws(() => validateConfig(configured({binding: 'diff', base_moved: value})), /base_moved must be "hold" or "update"/, String(value));
  }
  assert.equal(validateConfig(configured({binding: 'diff'})).local_review.base_moved, undefined, 'absent stays absent');
});
