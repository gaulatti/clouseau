'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {SOURCE, resolverReference, centralSource, resolveCentral, identifyEngine, verifyEngine, environmentEngine, acceptsEngine, engineEvidence, readEngineEvidence, engineContext} = require('./central-version.cjs');
const {engineDigest} = require('./local-version.cjs');
const {fixture} = require('../test/local-review-fixture.cjs');
const {issueReceipt, verifyReceipt, validateTrust} = require('./local-receipt.cjs');
const {ReceiptRejected} = require('./receipt-rejection.cjs');
const {createPolicy} = require('./policy.cjs');
const {verifyRecord} = require('./acceptance-controller.cjs');
const {digest} = require('./acceptance.cjs');

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);
test('a source mutation during digest calculation cannot be published with the frozen commit', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-mutating-digest-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/local-version.cjs'), `module.exports = {engineDigest(root) {
      require('node:fs').writeFileSync(require('node:path').join(root, 'src/injected.cjs'), 'changed during hashing');
      return 'd'.repeat(64);
    }};`);
    cp.execFileSync('git', ['init', '-q', root]);
    cp.execFileSync('git', ['-C', root, 'add', '.']);
    cp.execFileSync('git', ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture']);
    const revision = cp.execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
    assert.throws(() => identifyEngine(revision, root), /Uncommitted or untracked/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('protected central main resolves once; a branch advance cannot change frozen outputs and the next run advances', async () => {
  let branch = {name: 'main', protected: true, commit: {sha: first}};
  let calls = 0;
  const github = {rest: {repos: {getBranch: async args => {
    assert.deepEqual(args, {owner: 'gaulatti', repo: 'clouseau', branch: 'main'});
    calls++;
    return {data: branch};
  }}}};
  const output = await resolveCentral(github);
  branch = {...branch, commit: {sha: second}};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-version-'));
  try {
    for (const folder of ['src', 'scripts', 'skills', 'policy', 'bin']) fs.mkdirSync(path.join(root, folder));
    fs.writeFileSync(path.join(root, 'action.yml'), 'fixture');
    fs.writeFileSync(path.join(root, 'src/local-version.cjs'), `module.exports = require(${JSON.stringify(require.resolve('./local-version.cjs'))});`);
    const engine = identifyEngine(output, root);
    assert.equal(engine.sha, first);
    assert.equal(engine.digest, engineDigest(root));
    assert.equal(verifyEngine(engine, root).sha, first);
    for (const changed of [null, {...engine, repository: 'attacker/clouseau'}, {...engine, ref: 'refs/heads/proposal'},
      {...engine, sha: 'main'}, {...engine, digest: 'bad'}]) assert.throws(() => verifyEngine(changed, root), /differs/);
    fs.writeFileSync(path.join(root, 'src/injected.cjs'), 'substituted source');
    assert.throws(() => verifyEngine(engine, root), /differs/);
    fs.rmSync(path.join(root, 'src/injected.cjs'));
    assert.equal(identifyEngine(output, root).sha, first);
    assert.equal(calls, 1);
    assert.equal(await resolveCentral(github), second);
    assert.throws(() => identifyEngine('main', root), /immutable/);
    cp.execFileSync('git', ['init', '-q', root]);
    cp.execFileSync('git', ['-C', root, 'add', '.']);
    cp.execFileSync('git', ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture']);
    assert.throws(() => identifyEngine(first, root), /source differs/);
    const actual = cp.execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
    assert.equal(identifyEngine(actual, root).sha, actual);
    const frozen = identifyEngine(actual, root);
    assert.equal(verifyEngine(frozen, root).sha, actual);
    assert.throws(() => verifyEngine({...frozen, sha: first}, root), /source differs/);
    fs.writeFileSync(path.join(root, 'src/substituted.cjs'), 'unexpected source');
    assert.throws(() => identifyEngine(actual, root), /Uncommitted or untracked/);
    fs.rmSync(path.join(root, 'src/substituted.cjs'));
    fs.writeFileSync(path.join(root, 'src/local-version.cjs'), "module.exports = {engineDigest: () => 'f'.repeat(64)};");
    assert.throws(() => identifyEngine(actual, root), /Uncommitted or untracked/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
  for (const data of [{name: 'other', protected: true, commit: {sha: first}}, {name: 'main', protected: false},
    {name: 'main', protected: true}, {name: 'main', protected: true, commit: {sha: 'main'}},
    {name: 'main', protected: true, commit: {sha: 'A'.repeat(40)}}]) {
    branch = data;
    await assert.rejects(resolveCentral(github), /Cannot resolve/);
  }
  github.rest.repos.getBranch = async () => {throw new Error('unavailable');};
  await assert.rejects(resolveCentral(github), /unavailable/);
});

test('the bootstrap uses the frozen release digest implementation so algorithm releases need no consumer pin update', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-new-algorithm-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    const filename = path.join(root, 'src/local-version.cjs');
    fs.writeFileSync(filename, "module.exports = {engineDigest: () => 'd'.repeat(64)};");
    assert.equal(identifyEngine(first, root).digest, 'd'.repeat(64));
    delete require.cache[require.resolve(filename)];
    fs.writeFileSync(filename, "module.exports = {engineDigest: () => 'invalid'};");
    assert.throws(() => identifyEngine(second, root), /invalid source digest/);
    const ownRoot = path.join(__dirname, '..');
    const actual = fs.existsSync(path.join(ownRoot, '.git')) ? cp.execFileSync('git', ['-C', ownRoot, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() : first;
    assert.equal(identifyEngine(actual).digest, engineDigest());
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

test('run environment is verified against actual engine source; local-only mode needs no CI environment', () => {
  const saved = [process.env.CLOUSEAU_ENGINE_SHA, process.env.CLOUSEAU_ENGINE_DIGEST];
  try {
    delete process.env.CLOUSEAU_ENGINE_SHA; delete process.env.CLOUSEAU_ENGINE_DIGEST;
    assert.equal(environmentEngine(), null);
    process.env.CLOUSEAU_ENGINE_DIGEST = engineDigest();
    assert.throws(() => environmentEngine(), /differs/);
    const root = path.join(__dirname, '..');
    const revision = fs.existsSync(path.join(root, '.git')) ? cp.execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() : first;
    process.env.CLOUSEAU_ENGINE_SHA = revision;
    assert.equal(environmentEngine().sha, revision);
    process.env.CLOUSEAU_ENGINE_DIGEST = '0'.repeat(64);
    assert.throws(() => environmentEngine(), /differs/);
  } finally {
    for (const [index, name] of ['CLOUSEAU_ENGINE_SHA', 'CLOUSEAU_ENGINE_DIGEST'].entries()) {
      if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index];
    }
  }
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

test('engine evidence that is not valid UTF-8 is unavailable on the working-tree and committed-blob routes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-utf8-'));
  const git = args => cp.execFileSync('git', ['-C', root, ...args], {encoding: 'utf8'}).trim();
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, 'scripts/bad.cjs'), Buffer.from([0x63, 0xff, 0xfe, 0x41]));
    git(['init', '-q']); git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'invalid utf-8']);
    const invalid = git(['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(root, 'scripts/bad.cjs'), 'valid text');
    git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'valid utf-8']);
    const valid = git(['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(root, 'scripts/bad.cjs'), Buffer.from([0x63, 0xff, 0xfe, 0x41]));
    // Working-tree route: the checkout is the reviewed revision and holds invalid bytes.
    git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'invalid again']);
    const current = git(['rev-parse', 'HEAD']);
    assert.throws(() => readEngineEvidence('.clouseau-ci/scripts/bad.cjs', current, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    // Committed-blob route: the requested historical revision holds invalid bytes while the reviewed one is valid.
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/bad.cjs@${invalid}`, valid, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    assert.equal(readEngineEvidence(`.clouseau-ci/scripts/bad.cjs@${valid}`, current, root), 'valid text');
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('uncached historical source fetch is bounded to the fixed public repository and never falls back to current bytes', t => {
  const calls = []; let offline = false; let requested = 'scripts/resolve/action.yml';
  t.mock.method(cp, 'execFileSync', (program, args, options) => {
    assert.equal(program, 'git'); calls.push(args);
    if (args.includes('-e')) throw new Error('Object absent');
    if (args.includes('fetch')) {
      assert.deepEqual(args, ['-C', '/fixture', 'fetch', '--quiet', '--no-write-fetch-head', '--no-tags', '--depth=1', 'https://github.com/gaulatti/clouseau.git', first]);
      assert.equal(options.timeout, 30000); if (offline) throw new Error('Public source unavailable'); return Buffer.alloc(0);
    }
    if (args.includes('-t')) return 'blob\n';
    assert.equal(args.at(-1), `${first}:${requested}`); return Buffer.from('actual immutable bootstrap');
  });
  assert.equal(readEngineEvidence(`.clouseau-ci/scripts/resolve/action.yml@${first}`, second, '/fixture'), 'actual immutable bootstrap');
  assert.equal(calls.filter(args => args.includes('fetch')).length, 1);
  requested = 'src/local-receipt.cjs';
  assert.equal(readEngineEvidence(`.clouseau-ci/${requested}@${first}`, second, '/fixture'), 'actual immutable bootstrap');
  offline = true;
  requested = 'scripts/resolve/action.yml';
  assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/resolve/action.yml@${first}`, second, '/fixture'), /Public source unavailable/);
});

test('engine seed is paid only when the workflow change touches the pin: an ordinary edit of a pinned workflow adds no engine bytes', () => {
  const workflow = '.github/workflows/ci.yml';
  const pinned = ref => `jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@${ref}\n`;
  const edit = {files: [{path: workflow, head_source: 'head', base_source: 'base'}], sources: {
    base: {content: `${pinned(first)}      - run: echo one\n`}, head: {content: `${pinned(first)}      - run: echo two\n`}}};
  assert.deepEqual(engineContext(edit), [], 'an unrelated line of a workflow that keeps its pin must not seed ~380 KB of engine source');
  edit.sources.head.content = `${pinned(second)}      - run: echo two\n`;
  const bump = engineContext(edit);
  assert.ok(bump.includes(`.clouseau-ci/scripts/resolve/action.yml@${second}`) && bump.includes('.clouseau-ci/src/policy.cjs'), 'a pin bump still seeds the engine');
  const added = {files: [{path: workflow, head_source: 'head'}], sources: {head: {content: pinned(first)}}};
  assert.ok(engineContext(added).length > 0, 'a new workflow carrying a pin is a pin change');
  edit.sources.head.content = `${pinned(first)}      - uses: gaulatti/clouseau/scripts/resolve@${second}\n`;
  assert.ok(engineContext(edit).includes(`.clouseau-ci/scripts/resolve/action.yml@${second}`), 'a second, new pin in the same workflow is a pin change');
});

test('the bootstrap follows protected main: a full commit is still read, every other moving reference is rejected', () => {
  assert.equal(resolverReference('gaulatti/clouseau/scripts/resolve@main'), 'main');
  assert.equal(resolverReference(`gaulatti/clouseau/scripts/resolve@${first}`), first);
  for (const rejected of ['gaulatti/clouseau/scripts/resolve@v1', 'gaulatti/clouseau/scripts/resolve@develop', 'gaulatti/clouseau/scripts/resolve@refs/heads/main',
    'gaulatti/clouseau/scripts/resolve@Main', 'gaulatti/clouseau/scripts/resolve@abc123', 'gaulatti/clouseau/scripts/resolve', 'attacker/clouseau/scripts/resolve@main',
    'gaulatti/clouseau-fork/scripts/resolve@main', 'gaulatti/clouseau/scripts/other@main', 'gaulatti/clouseau/scripts/resolve@main\n', undefined, null, 5]) {
    assert.throws(() => resolverReference(rejected), /must be referenced as gaulatti\/clouseau\/scripts\/resolve@main/, String(rejected));
  }
});

test('a workflow that follows main seeds the engine and the bootstrap itself, only when the reference changes, and never reads a historical bootstrap', () => {
  const workflow = '.github/workflows/ci.yml';
  const uses = ref => `jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@${ref}\n`;
  const edit = (before, after) => ({files: [{path: workflow, head_source: 'head', base_source: 'base'}], sources: {base: {content: before}, head: {content: after}}});
  assert.deepEqual(engineContext(edit(`${uses('main')}      - run: echo one\n`, `${uses('main')}      - run: echo two\n`)), [], 'an ordinary edit of a main-following workflow adds no engine bytes');
  const moved = engineContext(edit(uses(first), uses('main')));
  assert.ok(moved.includes('.clouseau-ci/scripts/resolve/action.yml') && moved.includes('.clouseau-ci/src/policy.cjs'), 'moving a pin to main seeds the engine and the current bootstrap');
  assert.ok(!moved.some(filename => filename.includes('@')), 'there is no historical bootstrap to read for main');
  const added = engineContext({files: [{path: workflow, head_source: 'head'}], sources: {head: {content: uses('main')}}});
  assert.ok(added.includes('.clouseau-ci/scripts/resolve/action.yml'), 'a new workflow following main is a reference change');
  const pinned = engineContext(edit(uses('main'), uses(first)));
  assert.ok(pinned.includes(`.clouseau-ci/scripts/resolve/action.yml@${first}`) && !pinned.includes('.clouseau-ci/scripts/resolve/action.yml'));
  for (const moving of ['v1', 'develop']) {
    assert.deepEqual(engineContext(edit(uses('main'), uses(moving))), [], `${moving} is not a bootstrap reference and seeds nothing`);
  }
});

test('a historical engine file over the read buffer is flagged unavailable, and any other read failure is surfaced unchanged', t => {
  let failure = Object.assign(new Error('spawnSync git ENOBUFS'), {code: 'ENOBUFS'});
  t.mock.method(cp, 'execFileSync', (program, args) => {
    if (args.includes('-t')) return 'blob\n';
    if (args.includes('show')) throw failure;
    return Buffer.alloc(0);
  });
  const read = () => readEngineEvidence(`.clouseau-ci/src/policy.cjs@${first}`, second, '/fixture');
  assert.throws(read, error => error.unavailable === true && error.code === undefined && error.message === 'Binary or oversized engine evidence');
  failure = Object.assign(new Error('git exploded'), {code: 'EIO'});
  assert.throws(read, error => error === failure && error.unavailable === undefined);
});

test('an unexpected Git failure while reading historical engine evidence is surfaced unchanged, never read as an absent path', t => {
  const failures = [Object.assign(new Error('git failed'), {stderr: 'fatal: unable to read object database'}), new Error('spawn git ENOENT')];
  for (const failure of failures) {
    t.mock.method(cp, 'execFileSync', (program, args) => {
      if (args.includes('-t')) throw failure;
      return Buffer.alloc(0);
    });
    assert.throws(() => readEngineEvidence(`.clouseau-ci/src/policy.cjs@${first}`, second, '/fixture'), error => error === failure && error.code === undefined);
    t.mock.restoreAll();
  }
});

test('resolver review supplies observed shared dependencies and actual legacy source, bounded to 32 context files', () => {
  const workflow = '.github/workflows/ci.yml';
  const snapshot = {files: [{path: 'README.md', head_source: 'readme'}, {path: '.github/workflows/removed.yml'},
    {path: workflow, head_source: 'ci', base_source: 'old'}], sources: {
    old: {content: `      - uses: gaulatti/clouseau@${second}\n`},
    ci: {content: `      - uses: gaulatti/clouseau/scripts/resolve@${first}\n        uses: 'gaulatti/clouseau/scripts/resolve@${first}'\n`}}};
  const before = structuredClone(snapshot); const paths = engineContext(snapshot);
  assert.equal(paths.length, 31); assert.equal(new Set(paths).size, 31);
  for (const filename of ['src/private-owner-merge.cjs', 'src/local-harness.cjs', 'scripts/install-agent', 'src/local-review.cjs', 'test/automatic-upgrade-contract.mjs']) {
    assert.ok(paths.includes(`.clouseau-ci/${filename}`));
  }
  assert.ok(paths.includes(`.clouseau-ci/scripts/resolve/action.yml@${first}`));
  assert.ok(paths.includes(`.clouseau-ci/src/local-receipt.cjs@${second}`));
  assert.ok(!paths.includes(`.clouseau-ci/src/central-version.cjs@${second}`));
  assert.ok(!paths.includes('.clouseau-ci/src/wiki.cjs'));
  assert.deepEqual(snapshot, before);
  snapshot.sources.ci.content += "        run: require('./.clouseau-ci/src/wiki-git.cjs')\n";
  assert.ok(engineContext(snapshot).includes('.clouseau-ci/src/wiki.cjs'));
  const bounded = engineContext(snapshot);
  assert.equal(bounded.length, 32);
  const deferred = `.clouseau-ci/src/local-receipt.cjs@${second}`;
  assert.ok(!bounded.includes(deferred), 'a bounded initial seed does not falsely claim all wiki plus legacy dependencies');
  assert.deepEqual(engineEvidence(deferred, first), {relative: 'src/local-receipt.cjs', ref: second});
  snapshot.sources.ci.content += Array.from({length: 10}, (_, i) => `      - uses: gaulatti/clouseau/scripts/resolve@${i.toString().repeat(40)}\n`).join('');
  assert.equal(engineContext(snapshot).length, 32);
  snapshot.sources.ci.content = `# uses: gaulatti/clouseau/scripts/resolve@${first}\n  uses: other/repo/scripts/resolve@${first}`;
  assert.deepEqual(engineContext(snapshot), []);
});

test('a working-tree read failure other than an absent file is surfaced unchanged, never read as absence', t => {
  const failure = Object.assign(new Error('permission denied'), {code: 'EACCES'});
  t.mock.method(fs, 'readFileSync', () => {throw failure;});
  assert.throws(() => readEngineEvidence('.clouseau-ci/src/policy.cjs', second, '/fixture'), error => error === failure);
  const absent = Object.assign(new Error('no file'), {code: 'ENOENT'});
  t.mock.method(fs, 'readFileSync', () => {throw absent;});
  t.mock.method(fs, 'existsSync', () => false);
  assert.throws(() => readEngineEvidence('.clouseau-ci/src/policy.cjs', second, '/fixture'), /has no Git metadata/);
});
