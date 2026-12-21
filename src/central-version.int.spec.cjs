'use strict';
// Integration test (not a unit test): it drives real Git repositories, sparse checkouts and a fetch fallback, and its
// fixture-backed cases execute real Node subprocesses, so CI never runs it. Its unit-level counterparts are in
// central-version.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {SOURCE, centralSource, acceptsEngine, engineEvidence, readEngineEvidence} = require('./central-version.cjs');
const {fixture} = require('../test/local-review-fixture.cjs');
const {issueReceipt, verifyReceipt, validateTrust} = require('./local-receipt.cjs');
const {ReceiptRejected} = require('./receipt-rejection.cjs');
const {createPolicy} = require('./policy.cjs');
const {verifyRecord} = require('./acceptance-controller.cjs');
const {digest} = require('./acceptance.cjs');

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);
test('immutable historical engine evidence is text, never an executed or selected engine', () => {
  assert.deepEqual(engineEvidence('.clouseau-ci/src/policy.cjs', second), {relative: 'src/policy.cjs', ref: second});
  assert.deepEqual(engineEvidence(`.clouseau-ci/src/policy.cjs@${first}`, second), {relative: 'src/policy.cjs', ref: first});
  for (const [filename, revision] of [['src/policy.cjs', second], ['.clouseau-ci/src/policy.cjs', null],
    ['.clouseau-ci/../outside', second], ['.clouseau-ci/src/policy.cjs@main', second]]) assert.throws(() => engineEvidence(filename, revision));
  assert.match(readEngineEvidence('.clouseau-ci/src/local-version.cjs', second), /function engineDigest/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-history-'));
  const git = args => cp.execFileSync('git', ['-C', root, ...args], {encoding: 'utf8'}).trim();
  try {
    fs.mkdirSync(path.join(root, 'scripts')); fs.writeFileSync(path.join(root, 'scripts/bootstrap.cjs'), 'throw Error("old text must never execute");');
    git(['init', '-q']); git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'old bootstrap']);
    const old = git(['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(root, 'scripts/bootstrap.cjs'), 'current source');
    git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'new engine']);
    const current = git(['rev-parse', 'HEAD']);
    assert.equal(readEngineEvidence('.clouseau-ci/scripts/bootstrap.cjs', current, root), 'current source');
    assert.equal(readEngineEvidence(`.clouseau-ci/scripts/bootstrap.cjs@${old}`, current, root), 'throw Error("old text must never execute");');
    assert.equal(git(['rev-parse', 'HEAD']), current);
    assert.throws(() => readEngineEvidence('.clouseau-ci/package.json', current, root),
      error => error.code === 'ENGINE_PATH_ABSENT' && /does not exist at/.test(error.message));
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts@${old}`, current, root), /must be a file/);
    // Absence is decided by the frozen commit, never by the working tree: a missing root, a Git-free copy or a checkout at
    // another revision cannot establish it, and a committed file missing from a clean sparse checkout is not absent.
    assert.throws(() => readEngineEvidence('.clouseau-ci/package.json', current, path.join(root, 'no-such-checkout')),
      error => error.code !== 'ENGINE_PATH_ABSENT' && /no Git metadata, so the absence .* cannot be established/.test(error.message));
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-copy-'));
    try {
      fs.cpSync(path.join(root, 'scripts'), path.join(copy, 'scripts'), {recursive: true});
      assert.equal(readEngineEvidence('.clouseau-ci/scripts/bootstrap.cjs', current, copy), 'current source');
      for (const missing of ['.clouseau-ci/package.json', '.clouseau-ci/added-later.cjs']) {
        assert.throws(() => readEngineEvidence(missing, current, copy),
          error => error.code !== 'ENGINE_PATH_ABSENT' && /no Git metadata/.test(error.message));
      }
    } finally {fs.rmSync(copy, {recursive: true, force: true});}
    assert.throws(() => readEngineEvidence('.clouseau-ci/package.json', old, root),
      error => error.code !== 'ENGINE_PATH_ABSENT' && /Checked-out source differs/.test(error.message));
    git(['sparse-checkout', 'set', '--no-cone', '/package.json']);
    try {
      assert.equal(fs.existsSync(path.join(root, 'scripts/bootstrap.cjs')), false);
      assert.equal(git(['status', '--porcelain', '--untracked-files=all']), '');
      assert.throws(() => readEngineEvidence('.clouseau-ci/scripts/bootstrap.cjs', current, root),
        error => error.code !== 'ENGINE_PATH_ABSENT' && /is in .* but missing from the checkout/.test(error.message));
      assert.throws(() => readEngineEvidence('.clouseau-ci/package.json', current, root),
        error => error.code === 'ENGINE_PATH_ABSENT' && /does not exist at/.test(error.message));
    } finally {git(['sparse-checkout', 'disable']);}
    assert.equal(readEngineEvidence('.clouseau-ci/scripts/bootstrap.cjs', current, root), 'current source');
    fs.writeFileSync(path.join(root, 'added-later.cjs'), 'new file'); git(['add', '.']);
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'later file']);
    assert.throws(() => readEngineEvidence(`.clouseau-ci/added-later.cjs@${old}`, git(['rev-parse', 'HEAD']), root),
      error => error.code === 'ENGINE_PATH_ABSENT' && /does not exist at/.test(error.message));
    for (const bytes of [Buffer.from([255]), Buffer.from('binary\0source'), Buffer.alloc(300001, 'x')]) {
      fs.writeFileSync(path.join(root, 'invalid'), bytes);
      assert.throws(() => readEngineEvidence('.clouseau-ci/invalid', current, root), /encoded data|Binary or oversized/);
    }
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('central authorization is exclusive and engine identity cannot come from a receipt or proposed configuration', async () => {
  const f = await fixture();
  const engine = {...SOURCE, sha: f.issue.reviewerSha, digest: f.trust.reviewer_digest};
  const trust = {...f.trust, central_source: {...SOURCE}};
  delete trust.reviewer_digest;
  assert.equal(centralSource(SOURCE), true);
  for (const source of [null, {...SOURCE, extra: true}, {...SOURCE, repository: 'attacker/clouseau'}, {...SOURCE, ref: 'main'}]) {
    assert.equal(centralSource(source), false);
    assert.throws(() => validateTrust({...trust, central_source: source}), /trust policy/);
  }
  assert.throws(() => validateTrust({...trust, reviewer_digest: engine.digest}), /trust policy/);
  assert.equal(acceptsEngine(trust, engine), true);
  for (const changed of [null, {...engine, sha: 'main'}, {...engine, digest: 'invalid'},
    {...engine, repository: 'other/repo'}, {...engine, ref: 'refs/heads/pr'}]) assert.ok(!acceptsEngine(trust, changed));
  assert.ok(!acceptsEngine({...trust, central_source: {...SOURCE, ref: 'other'}}, engine));
  assert.ok(!acceptsEngine(f.trust, null));
  assert.equal(acceptsEngine(f.trust, engine), true);
  const bundle = issueReceipt(f.issue);
  assert.equal(verifyReceipt(bundle, {...f.expected, trust, engine}).decision, 'auto_approve');
  for (const selected of [null, {...engine, sha: second}, {...engine, digest: '0'.repeat(64)}]) {
    assert.throws(() => verifyReceipt(bundle, {...f.expected, trust, engine: selected}), /engine mismatch.*never accepted as evidence/);
  }
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust, engine, reviewerDigest: '0'.repeat(64)}), /engine mismatch/);
  const config = {...require('./config.cjs').loadConfig('.github/clouseau.json'), local_review: trust};
  // A central-source config without trusted run outputs grants no authority.
  assert.throws(() => createPolicy(config), /frozen engine/);
  const assessment = {engine};
  assert.throws(() => verifyRecord({engine: {...engine, sha: second}}, assessment, config, engine), /different frozen engine/);
  assert.throws(() => verifyRecord({engine}, {engine: {...engine, digest: '0'.repeat(64)}}, config, engine), /different frozen engine/);
  const policy = createPolicy(config, {engine});
  await assert.rejects(policy.finalize({assessment: {engine: {...engine, sha: second}}}), /different frozen engine/);
});

test('every receipt failure carries one fixed class, and an engine mismatch is reported only after every other check passes', async () => {
  const crypto = require('node:crypto');
  const f = await fixture();
  const engine = {...SOURCE, sha: f.issue.reviewerSha, digest: f.trust.reviewer_digest};
  const trust = {...f.trust, central_source: {...SOURCE}};
  delete trust.reviewer_digest;
  const bundle = issueReceipt(f.issue);
  const newer = {...engine, sha: second};
  let lastDetail;
  const reason = (options, source = bundle, base = {engine: newer}) => {
    try {verifyReceipt(source, {...f.expected, trust, ...base, ...options});} catch (error) {
      assert.ok(error instanceof ReceiptRejected && error instanceof Error && error.code === 'RECEIPT_REJECTED');
      assert.match(error.message, /^Invalid local review receipt: /);
      lastDetail = error.detail;
      return error.reason;
    }
    return assert.fail('the receipt was accepted');
  };
  assert.equal(reason({}), 'engine');
  assert.deepEqual(lastDetail, {receipt_engine: f.issue.reviewerSha, current_engine: second});
  assert.equal(reason({engine: null, reviewerSha: second}), 'engine');
  assert.deepEqual(lastDetail, {receipt_engine: f.issue.reviewerSha, current_engine: second}, 'without a frozen engine the expected revision is named');
  assert.equal(reason({engine: {...engine, digest: '0'.repeat(64)}}), 'engine');
  // Every other failure keeps its own class, even though the engine also differs.
  assert.equal(reason({}, {...bundle, signature: `${bundle.signature[0] === 'a' ? 'b' : 'a'}${bundle.signature.slice(1)}`}), 'signature');
  assert.equal(reason({trust: {...trust, keys: [{...trust.keys[0], revoked: true}]}}), 'signature');
  assert.equal(reason({author: 'another-author'}), 'author');
  assert.equal(reason({now: 10000000 + 200000 * 1000}), 'expired');
  assert.match(lastDetail.expires, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'the time the receipt stopped being valid is named');
  for (const [change, expected, detail] of [
    [{headSha: 'd'.repeat(40)}, 'revision_head', {receipt_head: f.expected.headSha, current_head: 'd'.repeat(40)}],
    [{baseSha: 'd'.repeat(40)}, 'revision_base', {receipt_base: f.expected.baseSha, current_base: 'd'.repeat(40)}],
    [{repository: 'other/repository'}, 'revision_repository', undefined]]) {
    assert.equal(reason(change), expected); assert.deepEqual(lastDetail, detail ?? {});
  }
  for (const [change, what] of [[{configDigest: 'x'}, 'configuration'], [{policyDigest: 'x'}, 'policy']]) {
    assert.equal(reason(change), 'changed'); assert.deepEqual(lastDetail, {changed: what});
  }
  const sign = payload => ({payload, signature: crypto.sign(null, Buffer.from(`clouseau.local-review.v1\0${digest(payload)}`),
    crypto.createPrivateKey(f.privateKey)).toString('base64url')});
  const retarget = change => {
    const record = structuredClone(f.record); change(record);
    return sign({...bundle.payload, record, record_digest: digest(record)});
  };
  // An expiry that is not a time (not an integer, or beyond the Date range) is refused as expired and named nowhere.
  for (const expires_at of ['soon', 1e15]) {
    assert.equal(reason({}, sign({...bundle.payload, expires_at})), 'expired'); assert.deepEqual(lastDetail, {expires: undefined});
  }
  const notPassing = retarget(record => {record.result.decision = 'repair_required';});
  assert.equal(reason({}, notPassing), 'not_passing');
  assert.equal(reason({engine}, notPassing, {}), 'record', 'a current-engine receipt whose claimed decision is false is a record failure');
  assert.equal(reason({}, sign({...bundle.payload, record_digest: 'f'.repeat(64)})), 'record');
  // A receipt for the current engine is unchanged: accepted when everything matches.
  assert.equal(verifyReceipt(bundle, {...f.expected, trust, engine}).decision, 'auto_approve');
});

test('a trusted frozen workflow can migrate legacy digest enrollment without accepting receipt-provided identity', async () => {
  const f = await fixture();
  const engine = {...SOURCE, sha: f.issue.reviewerSha, digest: f.trust.reviewer_digest};
  const oldTrust = {...f.trust, reviewer_digest: '0'.repeat(64)};
  const bundle = issueReceipt(f.issue);
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust: oldTrust}), /engine mismatch/);
  assert.equal(verifyReceipt(bundle, {...f.expected, trust: oldTrust, engine}).decision, 'auto_approve');
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust: oldTrust, engine: {...engine, sha: second}}), /engine mismatch/);
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust: oldTrust, engine: {...engine, repository: 'attacker/reviewer'}}), /engine mismatch/);
});
