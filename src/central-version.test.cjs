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
// The acceptance code reads the checkout's policy document through its own directory; these cases supply its text instead.
function policyText(t) {
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => (String(file).endsWith(path.join('policy', 'change-acceptance.md')) ?
    'Acceptance policy text.' : read(file, ...rest)));
}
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
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});


test('central authorization is exclusive and engine identity cannot come from a receipt or proposed configuration', async t => {
  policyText(t);
  const f = await fixture({reviewerDigest: 'd'.repeat(64)});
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
  // The trusted repository configuration, held in memory: the fields createPolicy reads, with no file read.
  const repoConfig = {version: 2, base_branch: 'main', workflow: 'ci.yml',
    verification: {job: 'verify', steps: ['Enforce 100% line and branch coverage', 'Test approval policy',
      'Test distributable action without Git metadata', 'Test workflow security']},
    manual_reviewer: 'gaulatti', hosted_review: 'manual', repository_policy: '.github/clouseau.md', readme: 'README.md',
    sensitive_paths: ['action.yml', 'bin/', 'skills/', 'src/', 'policy/', 'compat/', 'test/', 'scripts/', 'requirements-test.txt'],
    deployment: null, acceptance: {examiner: 'deepseek-flash', challenger: 'deepseek-v4-pro', grader: 'routed',
      grading_model: 'deepseek-flash', repair_attempts: 2}, merge_mode: 'automatic'};
  const config = {...repoConfig, local_review: trust};
  // A central-source config without trusted run outputs grants no authority.
  assert.throws(() => createPolicy(config), /frozen engine/);
  const assessment = {engine};
  assert.throws(() => verifyRecord({engine: {...engine, sha: second}}, assessment, config, engine), /different frozen engine/);
  assert.throws(() => verifyRecord({engine}, {engine: {...engine, digest: '0'.repeat(64)}}, config, engine), /different frozen engine/);
  const policy = createPolicy(config, {engine});
  await assert.rejects(policy.finalize({assessment: {engine: {...engine, sha: second}}}), /different frozen engine/);
});

test('every receipt failure carries one fixed class, and an engine mismatch is reported only after every other check passes', async t => {
  const crypto = require('node:crypto');
  policyText(t);
  const f = await fixture({reviewerDigest: 'd'.repeat(64)});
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

// The run environment is checked against the real repository's HEAD in the integration spec; this mocked case uses a temporary
// checkout with no Git metadata, so the digest rule is verified without any Git process.
test('run environment is verified against the engine source in a checkout without Git (no CI environment needed for local-only mode)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-environment-'));
  const saved = [process.env.CLOUSEAU_ENGINE_SHA, process.env.CLOUSEAU_ENGINE_DIGEST];
  try {
    for (const folder of ['src', 'scripts', 'skills', 'policy', 'bin']) fs.mkdirSync(path.join(root, folder));
    fs.writeFileSync(path.join(root, 'action.yml'), 'fixture');
    fs.writeFileSync(path.join(root, 'src/local-version.cjs'), `module.exports = require(${JSON.stringify(require.resolve('./local-version.cjs'))});`);
    const digest = engineDigest(root);
    delete process.env.CLOUSEAU_ENGINE_SHA; delete process.env.CLOUSEAU_ENGINE_DIGEST;
    assert.equal(environmentEngine(root), null);
    process.env.CLOUSEAU_ENGINE_SHA = first; process.env.CLOUSEAU_ENGINE_DIGEST = digest;
    assert.equal(environmentEngine(root).sha, first);
    process.env.CLOUSEAU_ENGINE_DIGEST = '0'.repeat(64);
    assert.throws(() => environmentEngine(root), /differs/);
  } finally {
    for (const [index, name] of ['CLOUSEAU_ENGINE_SHA', 'CLOUSEAU_ENGINE_DIGEST'].entries()) {
      if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index];
    }
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('a trusted frozen workflow can migrate legacy digest enrollment without accepting receipt-provided identity', async t => {
  policyText(t);
  const f = await fixture({reviewerDigest: 'd'.repeat(64)});
  const engine = {...SOURCE, sha: f.issue.reviewerSha, digest: f.trust.reviewer_digest};
  const oldTrust = {...f.trust, reviewer_digest: '0'.repeat(64)};
  const bundle = issueReceipt(f.issue);
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust: oldTrust}), /engine mismatch/);
  assert.equal(verifyReceipt(bundle, {...f.expected, trust: oldTrust, engine}).decision, 'auto_approve');
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust: oldTrust, engine: {...engine, sha: second}}), /engine mismatch/);
  assert.throws(() => verifyReceipt(bundle, {...f.expected, trust: oldTrust, engine: {...engine, repository: 'attacker/reviewer'}}), /engine mismatch/);
});



test('immutable historical engine evidence is text, never an executed or selected engine', t => {
  assert.deepEqual(engineEvidence('.clouseau-ci/src/policy.cjs', second), {relative: 'src/policy.cjs', ref: second});
  assert.deepEqual(engineEvidence(`.clouseau-ci/src/policy.cjs@${first}`, second), {relative: 'src/policy.cjs', ref: first});
  for (const [filename, revision] of [['src/policy.cjs', second], ['.clouseau-ci/src/policy.cjs', null],
    ['.clouseau-ci/../outside', second], ['.clouseau-ci/src/policy.cjs@main', second]]) assert.throws(() => engineEvidence(filename, revision));
  // The checkout's own file is replaced by its text, so the default-root read never happens.
  const localVersion = '.clouseau-ci/src/local-version.cjs';
  t.mock.method(fs, 'readFileSync', () => Buffer.from('function engineDigest() {}'));
  assert.match(readEngineEvidence(localVersion, second), /function engineDigest/);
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

// The cases below replace the real-git cases that moved to src/central-version.int.spec.cjs: Git answers come from a mock, so no
// external process runs and every checkout is a temporary directory. They precede the read-failure case below, whose doubled
// fs.readFileSync mock is not fully restored when it ends.
test('a checkout with uncommitted or untracked source cannot identify the frozen engine, and a clean one does (mocked Git)', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-dirty-'));
  try {
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/local-version.cjs'), "module.exports = {engineDigest: () => 'd'.repeat(64)};");
    let status = ' M src/local-version.cjs\n';
    t.mock.method(cp, 'execFileSync', (program, args) => {
      assert.equal(program, 'git');
      return args.includes('rev-parse') ? `${first}\n` : status;
    });
    assert.throws(() => identifyEngine(first, root), /Uncommitted or untracked/);
    status = '\n';
    assert.equal(identifyEngine(first, root).digest, 'd'.repeat(64));
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('identifying the engine without a root names this checkout, with its digest and Git answers supplied by mocks', t => {
  t.mock.method(require('./local-version.cjs'), 'engineDigest', () => 'e'.repeat(64));
  t.mock.method(cp, 'execFileSync', (program, args) => (args.includes('rev-parse') ? `${first}\n` : ''));
  t.mock.method(fs, 'existsSync', p => p === path.join(__dirname, '..', '.git'));
  assert.equal(identifyEngine(first).digest, 'e'.repeat(64));
});

test('engine evidence that names a directory is refused, never read as a file (mocked Git)', t => {
  t.mock.method(cp, 'execFileSync', (program, args) => (args.includes('-t') ? 'tree\n' : Buffer.alloc(0)));
  assert.throws(() => readEngineEvidence(`.clouseau-ci/src/policy.cjs@${first}`, second, '/fixture'), /Engine evidence must be a file/);
});

test('a checkout at another commit than the frozen engine is refused before any source is read (mocked Git)', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-head-'));
  try {
    fs.mkdirSync(path.join(root, '.git'));
    t.mock.method(cp, 'execFileSync', (program, args) => {
      assert.equal(program, 'git');
      return args.includes('rev-parse') ? `${second}\n` : '';
    });
    assert.throws(() => identifyEngine(first, root), /Checked-out source differs/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('a working-tree file missing from a checkout is absent only where the frozen commit lacks it (mocked Git)', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-missing-'));
  try {
    fs.mkdirSync(path.join(root, '.git'));
    const missing = Object.assign(new Error('no file'), {code: 'ENOENT'});
    t.mock.method(fs, 'readFileSync', () => {throw missing;});
    let committed = true;
    t.mock.method(cp, 'execFileSync', (program, args) => {
      assert.equal(program, 'git');
      if (args.includes('rev-parse')) return `${first}\n`;
      if (args.includes('status')) return '';
      if (committed) return 'blob\n';
      throw Object.assign(new Error('git failed'), {stderr: `fatal: path does not exist in ${first}`});
    });
    assert.throws(() => readEngineEvidence('.clouseau-ci/src/policy.cjs', first, root), /is in .* but missing from the checkout/);
    committed = false;
    assert.throws(() => readEngineEvidence('.clouseau-ci/src/policy.cjs', first, root), error => error.code === 'ENGINE_PATH_ABSENT');
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('a historical path that the frozen commit lacks is absent, never read as a file (mocked Git)', t => {
  t.mock.method(cp, 'execFileSync', (program, args) => {
    assert.equal(program, 'git');
    if (args.includes('-t')) throw Object.assign(new Error('git failed'), {stderr: `fatal: path 'x' does not exist in ${first}`});
    return Buffer.alloc(0);
  });
  assert.throws(() => readEngineEvidence(`.clouseau-ci/src/policy.cjs@${first}`, second, '/fixture'), error => error.code === 'ENGINE_PATH_ABSENT');
});

test('working-tree bytes that are not complete UTF-8, hold a NUL or are oversized are unavailable (mocked read)', t => {
  let bytes;
  t.mock.method(fs, 'readFileSync', () => bytes);
  for (const candidate of [Buffer.from([0x63, 0xff, 0xfe, 0x41]), Buffer.from('binary\0source'), Buffer.alloc(300001, 'x')]) {
    bytes = candidate;
    assert.throws(() => readEngineEvidence('.clouseau-ci/src/policy.cjs', second, '/fixture'),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
  }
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
