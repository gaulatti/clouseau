'use strict';

// Unit tests of src/policy.cjs with mocked collaborators: the protected-path rule is pure; the policy factory is built from an
// inline configuration with the filesystem read replaced by a node:test mock that fails on any read, so a unit test that starts
// reading a repository file fails here. No GitHub, provider, receipt or network client is called.

const {test, mock, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const policy = require('./policy.cjs');

// policy.cjs requires these lazily, when a policy is built. Loading a module is not a read of repository content, so they are
// loaded here, before any read is refused.
for (const name of ['acceptance-controller', 'branch-conflict', 'branch-update', 'codeowners', 'config', 'coverage-changed', 'coverage-declared',
  'gate-notice', 'incomplete', 'managed-agents', 'merge-protection', 'private-owner-merge', 'provider', 'provider-key', 'pull-read',
  'receipt-patch', 'receipt-rejection', 'stale-assessment', 'transient-retry', 'verification-attestation', 'verification-wait']) {
  require(`./${name}.cjs`);
}

afterEach(() => mock.restoreAll());

// The configuration the policy test fixture uses, inlined so no fixture file is read.
const config = {
  version: 1,
  base_branch: 'main',
  workflow: 'backend-ci.yml',
  verification: {job: 'verify', steps: ['Test approval policy', 'Enforce 100% line and branch coverage']},
  manual_reviewer: 'maintainer',
  repository_policy: 'policy/APPROVAL.md',
  readme: 'README.md',
  sensitive_paths: ['src/secret/'],
  deployment: {workflow: 'backend-deploy.yml', paths: ['src/']},
};

function refuseReads() {
  const refused = name => () => {throw new Error(`unit under test must not read files (${name})`);};
  mock.method(fs, 'readFileSync', refused('readFileSync'));
  mock.method(fs, 'readdirSync', refused('readdirSync'));
}

test('the protected-path rule names every control file a change touches, once, including the previous name of a rename', () => {
  const files = [
    {filename: '.github/workflows/backend-ci.yml'},
    {filename: 'src/app.rs'},
    {filename: 'docs/notes.md', previous_filename: 'AGENTS.md'},
    {filename: 'src/secret/key.txt'},
    {filename: 'CODEOWNERS'},
    {filename: 'README.md'},
    {filename: '.github/ci/run.sh'},
    {filename: '.github/ci/run.sh'},
    {filename: 'docs/other.md', previous_filename: ''},
  ];
  assert.deepEqual(policy.protectedChanges(config, files), [
    '.github/workflows/backend-ci.yml', 'AGENTS.md', 'src/secret/key.txt', 'CODEOWNERS', '.github/ci/run.sh',
  ]);
});

test('the protected-path rule matches a directory by prefix and a file by exact name, and reads no file', () => {
  refuseReads();
  const named = {...config, repository_policy: 'policy/APPROVAL.md'};
  assert.deepEqual(policy.protectedChanges(named, [{filename: 'policy/APPROVAL.md'}, {filename: 'policy/APPROVAL.md.bak'}]), ['policy/APPROVAL.md']);
  assert.deepEqual(policy.protectedChanges(named, [{filename: '.clouseau-local.json'}, {filename: 'src/secret/nested/deep.rs'}]),
    ['.clouseau-local.json', 'src/secret/nested/deep.rs']);
  assert.deepEqual(policy.protectedChanges(named, []), []);
  assert.equal(fs.readFileSync.mock.callCount(), 0, 'no file was read');
});

test('a binding confirmed by diff follows the diff only when both the binding and the confirmation are diff', () => {
  assert.equal(policy.confirmationFollowsDiff({binding: 'diff', confirmation: 'diff'}), true);
  assert.equal(policy.confirmationFollowsDiff({binding: 'diff', confirmation: 'head'}), false);
  assert.equal(policy.confirmationFollowsDiff({binding: 'head', confirmation: 'diff'}), false);
  assert.equal(policy.confirmationFollowsDiff(undefined), false);
});

test('the comment wait fits its job: the gaps and the stated overhead leave twenty seconds of margin under the three-minute limit', () => {
  assert.deepEqual(policy.COMMENT_WAIT_GAPS, [10000, 20000, 40000, 60000]);
  assert.equal(policy.COMMENT_JOB_OVERHEAD_SECONDS, 30);
  const waited = policy.COMMENT_WAIT_GAPS.reduce((total, gap) => total + gap, 0) / 1000;
  assert.equal(waited, 130);
  assert.equal(180 - policy.COMMENT_JOB_OVERHEAD_SECONDS - waited, 20);
  assert.ok(Object.isFrozen(policy.COMMENT_WAIT_GAPS));
});

test('an approve-intent comment names exactly one commit and an optional accepted purpose', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(policy.intentText(`/approve-intent ${sha}`, sha), {body: `/approve-intent ${sha}`});
  assert.deepEqual(policy.intentText(`/approve-intent ${sha}\n\nAccepted purpose:\n  fix the naming  `, sha),
    {body: `/approve-intent ${sha}\n\nAccepted purpose:\n  fix the naming`, accepted_purpose: 'fix the naming'});
  assert.equal(policy.intentText(`/approve-intent ${'b'.repeat(40)}`, sha), null, 'another commit is not confirmed');
  assert.equal(policy.intentText(42, sha), null);
  assert.equal(policy.intentText(`/approve-intent ${sha}`, 'not-a-sha'), null);
});

test('building the policy from a configuration reads no file and exposes the gate operations', () => {
  refuseReads();
  const built = policy.createPolicy(config, {engine: null});
  for (const name of ['assess', 'gate', 'purposeConfirmation', 'maintainerConfirmed', 'technicalRun', 'scopeReason', 'assessmentResult']) {
    assert.equal(typeof built[name], 'function', name);
  }
  assert.equal(fs.readFileSync.mock.callCount(), 0, 'no file was read while the policy was built');
});

test('a configuration that does not validate is refused when the policy is built', () => {
  refuseReads();
  assert.throws(() => policy.createPolicy({...config, workflow: undefined}));
  assert.throws(() => policy.createPolicy({...config, sensitive_paths: 'not-a-list'}));
});
