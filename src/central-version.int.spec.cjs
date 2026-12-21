'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {SOURCE, resolverReference, centralSource, resolveCentral, identifyEngine, verifyEngine, environmentEngine, acceptsEngine, engineEvidence, readEngineEvidence, engineContext} = require('./central-version.cjs');
const {engineDigest} = require('./local-version.cjs');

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
