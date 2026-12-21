'use strict';

// Unit tests of src/acceptance-controller.cjs with mocked collaborators: the GitHub client is a plain object, the signed
// local receipt verifier and the central-engine check are replaced with node:test mocks, and the policy file read is a
// stubbed fs.readFileSync. No database, HTTP, git or filesystem access happens here.

const {test, mock, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {digest} = require('./acceptance.cjs');
const controller = require('./acceptance-controller.cjs');
const localReceipt = require('./local-receipt.cjs');
const central = require('./central-version.cjs');

afterEach(() => mock.restoreAll());

test('the PR number comes from the event payload, an issue that is a PR, or PR_NUMBER, and must be a positive whole number', () => {
  const previous = process.env.PR_NUMBER;
  try {
    assert.equal(controller.numberFor({payload: {pull_request: {number: 7}}}), 7);
    assert.equal(controller.numberFor({payload: {issue: {number: 9, pull_request: {url: 'x'}}}}), 9);
    process.env.PR_NUMBER = '12';
    assert.equal(controller.numberFor({payload: {issue: {number: 9}}}), 12, 'an issue that is not a PR falls back to PR_NUMBER');
    assert.equal(controller.numberFor({payload: {}}), 12, 'PR_NUMBER is the fallback');
    delete process.env.PR_NUMBER;
    for (const payload of [{}, {pull_request: {number: 0}}, {pull_request: {number: 'x'}}]) {
      assert.throws(() => controller.numberFor({payload}), /A PR number is required/, JSON.stringify(payload));
    }
  } finally {
    if (previous === undefined) delete process.env.PR_NUMBER; else process.env.PR_NUMBER = previous;
  }
});

test('a protected control changed by an auto approval is an owner decision; other decisions are unchanged', () => {
  assert.equal(controller.decided({decision: 'auto_approve'}, true), 'owner_decision');
  assert.equal(controller.decided({decision: 'auto_approve'}, false), 'auto_approve');
  assert.equal(controller.decided({decision: 'repair_required'}, true), 'repair_required');
  assert.equal(controller.decided({decision: 'review_incomplete'}, null), 'review_incomplete');
});

test('a decision mismatch carries both decisions and a stable code', () => {
  const error = new controller.DecisionMismatch('auto_approve', 'owner_decision');
  assert.ok(error instanceof Error);
  assert.equal(error.message, 'Acceptance decision differs from the deterministic record');
  assert.deepEqual([error.code, error.assessed, error.derived], ['DECISION_MISMATCH', 'auto_approve', 'owner_decision']);
});

test('the policy digest is the digest of the policy file read through the filesystem seam', () => {
  const reads = [];
  mock.method(fs, 'readFileSync', (file, encoding) => {reads.push([file, encoding]); return 'policy text';});
  assert.equal(controller.policyDigest(), digest('policy text'));
  assert.equal(reads.length, 1);
  assert.match(reads[0][0], /policy[\\/]change-acceptance\.md$/);
  assert.equal(reads[0][1], 'utf8');
});

test('a record whose assessment, digest, configuration or policy differs is stale or altered, and nothing else is read', () => {
  mock.method(fs, 'readFileSync', () => 'policy text');
  const config = {version: 2};
  const record = {snapshot: {config_digest: digest(config), policy_digest: digest('policy text'), head_sha: 'a', base_sha: 'b', number: 3}};
  const assessment = {version: 2, number: 3, head_sha: 'a', base_sha: 'b', record_digest: digest(record)};
  const stale = (changed, cfg = config) => assert.throws(() => controller.verifyRecord(changed.record, {...assessment, ...changed.assessment}, cfg),
    /Stale or altered acceptance record/);
  stale({record, assessment: {version: 1}});
  stale({record, assessment: {record_digest: 'other'}});
  const configChanged = {...record, snapshot: {...record.snapshot, config_digest: 'other'}};
  stale({record: configChanged, assessment: {record_digest: digest(configChanged)}});
  const policyChanged = {...record, snapshot: {...record.snapshot, policy_digest: 'other'}};
  stale({record: policyChanged, assessment: {record_digest: digest(policyChanged)}});
  const numberChanged = {...record, snapshot: {...record.snapshot, number: 4}};
  stale({record: numberChanged, assessment: {record_digest: digest(numberChanged)}});
});

test('a record from another frozen engine is refused before any verification', () => {
  const record = {engine: {sha: 'x'}, snapshot: {}};
  assert.throws(() => controller.verifyRecord(record, {record_digest: digest(record), engine: {sha: 'y'}}, {}, {sha: 'x'}),
    /belongs to a different frozen engine/);
  assert.throws(() => controller.verifyRecord(record, {record_digest: digest(record), engine: {sha: 'x'}}, {}, {sha: 'y'}),
    /belongs to a different frozen engine/);
});

test('a signed local receipt is verified with the trusted inputs, and a rejection from the verifier is surfaced unchanged', () => {
  mock.method(fs, 'readFileSync', () => 'policy text');
  const seen = [];
  mock.method(localReceipt, 'verifyReceipt', (bundle, options) => {seen.push({bundle, options}); throw new Error('receipt rejected');});
  const config = {version: 2, local_review: {human_review: 'signed'}};
  const record = {local_receipt: {signed: true}, snapshot: {repository: 'o/r', config_digest: digest(config)}, local_author: 'alice'};
  const assessment = {version: 2, number: 5, head_sha: 'a', base_sha: 'b', record_digest: digest(record)};
  assert.throws(() => controller.verifyRecord(record, assessment, config), /receipt rejected/);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].bundle, {signed: true});
  assert.deepEqual(
    {repository: seen[0].options.repository, author: seen[0].options.author, pullNumber: seen[0].options.pullNumber,
      headSha: seen[0].options.headSha, baseSha: seen[0].options.baseSha, humanReview: seen[0].options.humanReview,
      configDigest: seen[0].options.configDigest, policyDigest: seen[0].options.policyDigest},
    {repository: 'o/r', author: 'alice', pullNumber: 5, headSha: 'a', baseSha: 'b', humanReview: true,
      configDigest: digest(config), policyDigest: digest('policy text')});
});

test('a frozen central engine that the local review does not accept is refused at policy creation', () => {
  mock.method(central, 'acceptsEngine', () => false);
  const config = {local_review: {central_source: 'x'}};
  assert.throws(() => controller.createAcceptancePolicy(config, {}, {sha: 'e'}),
    /Protected central-source integration requires this run frozen engine identity/);
});

test('the policy factory exposes the legacy operations and refuses a finalized assessment from another engine', async () => {
  const finalized = [];
  const legacy = {technicalRun: async () => ({}), finalize: async options => {finalized.push(options); return {ok: true};}};
  const policy = controller.createAcceptancePolicy({}, legacy, {sha: 'e'});
  for (const name of ['assess', 'assessWhenReady', 'gate', 'finalize', 'rehydrate', 'technicalRun']) assert.equal(typeof policy[name], 'function', name);
  await assert.rejects(policy.finalize({assessment: {engine: {sha: 'other'}}}), /Merge assessment belongs to a different frozen engine/);
  assert.deepEqual(await policy.finalize({assessment: {engine: {sha: 'e'}}, extra: 1}), {ok: true});
  assert.deepEqual(finalized, [{assessment: {engine: {sha: 'e'}}, extra: 1}]);
});

test('a record without a compact reference is returned as is, and a reference digest with no compact record is stale', async () => {
  const policy = controller.createAcceptancePolicy({}, {}, null);
  const record = {snapshot: {}, result: {}};
  assert.equal(await policy.rehydrate(record, {}, {github: {}, repo: {owner: 'o', repo: 'r'}}), record);
  await assert.rejects(policy.rehydrate(record, {record_reference_digest: 'x'}, {github: {}, repo: {owner: 'o', repo: 'r'}}),
    /Stale or altered acceptance record/);
});

test('a compact record with a reference must match its digest and name no receipt contents it does not carry', async () => {
  const policy = controller.createAcceptancePolicy({local_review: {}}, {}, null);
  const compact = {local_receipt_reference: true, local_artifact: 'ref', local_author: 'alice', previous: {}, technical: {}, discovery: {}, version: 2};
  await assert.rejects(policy.rehydrate(compact, {record_reference_digest: 'not-the-digest'}, {github: {}, repo: {owner: 'o', repo: 'r'}}),
    /Stale or altered acceptance record/);
  const withSnapshot = {...compact, snapshot: {}};
  await assert.rejects(policy.rehydrate(withSnapshot, {record_reference_digest: digest(withSnapshot)}, {github: {}, repo: {owner: 'o', repo: 'r'}}),
    /Invalid compact local review record/);
});
