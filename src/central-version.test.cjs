'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {resolverReference, resolveCentral, identifyEngine, verifyEngine, environmentEngine, engineEvidence, readEngineEvidence, engineContext} = require('./central-version.cjs');
const {engineDigest} = require('./local-version.cjs');
const {digest} = require('./acceptance.cjs');

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);

// Stand-in for the Git checkout the frozen-engine checks read: HEAD, each commit's tree, and the files on disk compared with
// HEAD. It answers only the Git commands this module runs, from memory, so these unit tests start no process and write no .git.
function fakeCheckout(t, root) {
  const commits = new Map();
  let head = null;
  const onDisk = (directory = root, tree = {}) => {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) onDisk(full, tree); else tree[path.relative(root, full)] = fs.readFileSync(full);
    }
    return tree;
  };
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', file => file === path.join(root, '.git') ? head !== null : exists(file));
  const status = () => {
    const tree = commits.get(head) ?? {};
    const now = onDisk();
    return [...new Set([...Object.keys(tree), ...Object.keys(now)])].sort().flatMap(file => {
      if (!(file in tree)) return [`?? ${file}`];
      // A tracked file missing from disk is a sparse-checkout omission, which Git does not report as a change.
      if (!(file in now)) return [];
      return tree[file].equals(now[file]) ? [] : [` M ${file}`];
    }).join('\n');
  };
  const missing = () => Object.assign(new Error('git cat-file failed'), {stderr: 'fatal: Not a valid object name'});
  t.mock.method(cp, 'execFileSync', (program, args) => {
    assert.equal(program, 'git');
    const [flag, directory, command, ...rest] = args;
    assert.equal(flag, '-C');
    assert.equal(directory, root);
    if (command === 'rev-parse') {
      assert.deepEqual(rest, ['HEAD']);
      return `${head}\n`;
    }
    if (command === 'status') {
      assert.deepEqual(rest, ['--porcelain', '--untracked-files=all']);
      return status();
    }
    if (command === 'cat-file' && rest[0] === '-e') {
      if (!commits.has(rest[1].replace(/\^\{commit\}$/, ''))) throw missing();
      return '';
    }
    if (command === 'cat-file' && rest[0] === '-t') {
      const [ref, file] = rest[1].split(':');
      const tree = commits.get(ref);
      if (tree && file in tree) return 'blob\n';
      if (tree && Object.keys(tree).some(name => name.startsWith(`${file}/`))) return 'tree\n';
      throw Object.assign(new Error('git cat-file failed'), {stderr: `fatal: path '${file}' does not exist in '${ref}'`});
    }
    if (command === 'show') {
      const [ref, file] = rest[0].split(':');
      return commits.get(ref)[file];
    }
    throw new Error(`The fake checkout has no answer for git ${args.join(' ')}`);
  });
  // Commits everything on disk, as `git add . && git commit` does, and returns the new HEAD.
  const commit = () => {
    head = (commits.size + 1).toString(16).padStart(40, '0');
    commits.set(head, onDisk());
    return head;
  };
  return {commit};
}

// The running checkout (this repository) answers as a clean checkout at `revision`; no process starts.
function cleanCheckout(t, revision) {
  t.mock.method(cp, 'execFileSync', (program, args) => {
    assert.equal(program, 'git');
    if (args.includes('rev-parse')) return `${revision}\n`;
    if (args.includes('status')) return '';
    throw new Error(`The clean checkout has no answer for git ${args.join(' ')}`);
  });
  return revision;
}

test('a source mutation during digest calculation cannot be published with the frozen commit', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-mutating-digest-'));
  try {
    const checkout = fakeCheckout(t, root);
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/local-version.cjs'), `module.exports = {engineDigest(root) {
      require('node:fs').writeFileSync(require('node:path').join(root, 'src/injected.cjs'), 'changed during hashing');
      return 'd'.repeat(64);
    }};`);
    const revision = checkout.commit();
    assert.throws(() => identifyEngine(revision, root), /Uncommitted or untracked/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('protected central main resolves once; a branch advance cannot change frozen outputs and the next run advances', async t => {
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
    const checkout = fakeCheckout(t, root);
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
    const actual = checkout.commit();
    assert.throws(() => identifyEngine(first, root), /source differs/);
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

test('the bootstrap uses the frozen release digest implementation so algorithm releases need no consumer pin update', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'central-new-algorithm-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    const filename = path.join(root, 'src/local-version.cjs');
    fs.writeFileSync(filename, "module.exports = {engineDigest: () => 'd'.repeat(64)};");
    assert.equal(identifyEngine(first, root).digest, 'd'.repeat(64));
    delete require.cache[require.resolve(filename)];
    fs.writeFileSync(filename, "module.exports = {engineDigest: () => 'invalid'};");
    assert.throws(() => identifyEngine(second, root), /invalid source digest/);
    const actual = cleanCheckout(t, 'e'.repeat(40));
    assert.equal(identifyEngine(actual).digest, engineDigest());
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});


test('run environment is verified against actual engine source; local-only mode needs no CI environment', t => {
  const saved = [process.env.CLOUSEAU_ENGINE_SHA, process.env.CLOUSEAU_ENGINE_DIGEST];
  try {
    delete process.env.CLOUSEAU_ENGINE_SHA; delete process.env.CLOUSEAU_ENGINE_DIGEST;
    assert.equal(environmentEngine(), null);
    process.env.CLOUSEAU_ENGINE_DIGEST = engineDigest();
    assert.throws(() => environmentEngine(), /differs/);
    const revision = cleanCheckout(t, 'e'.repeat(40));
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

test('engine evidence that is not valid UTF-8 is unavailable on the working-tree and committed-blob routes', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-utf8-'));
  try {
    const checkout = fakeCheckout(t, root);
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, 'scripts/bad.cjs'), Buffer.from([0x63, 0xff, 0xfe, 0x41]));
    const invalid = checkout.commit();
    fs.writeFileSync(path.join(root, 'scripts/bad.cjs'), 'valid text');
    const valid = checkout.commit();
    fs.writeFileSync(path.join(root, 'scripts/bad.cjs'), Buffer.from([0x63, 0xff, 0xfe, 0x41]));
    // Working-tree route: the checkout is the reviewed revision and holds invalid bytes.
    const current = checkout.commit();
    assert.throws(() => readEngineEvidence('.clouseau-ci/scripts/bad.cjs', current, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    // Committed-blob route: the requested historical revision holds invalid bytes while the reviewed one is valid.
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/bad.cjs@${invalid}`, valid, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    assert.equal(readEngineEvidence(`.clouseau-ci/scripts/bad.cjs@${valid}`, current, root), 'valid text');
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('historical engine evidence names its path and commit, refuses other forms, and is unavailable when binary, oversized, a directory or unreadable', t => {
  assert.deepEqual(engineEvidence('.clouseau-ci/src/policy.cjs', second), {relative: 'src/policy.cjs', ref: second});
  for (const [filename, revision] of [['src/policy.cjs', second], ['.clouseau-ci/src/policy.cjs', null],
    ['.clouseau-ci/../outside', second], ['.clouseau-ci/src/policy.cjs@main', second]]) assert.throws(() => engineEvidence(filename, revision));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-evidence-'));
  try {
    const checkout = fakeCheckout(t, root);
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, 'scripts/bootstrap.cjs'), 'current source');
    const old = checkout.commit();
    fs.mkdirSync(path.join(root, 'scripts/dir.cjs'));
    fs.writeFileSync(path.join(root, 'scripts/dir.cjs/inner.cjs'), 'nested');
    fs.writeFileSync(path.join(root, 'scripts/bin.cjs'), Buffer.from('binary\0source'));
    fs.writeFileSync(path.join(root, 'scripts/big.cjs'), Buffer.alloc(300001, 'x'));
    const current = checkout.commit();
    // A historical ref differs from the reviewed one, so these read the committed object rather than the working tree.
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/dir.cjs@${current}`, old, root), /must be a file/);
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/missing.cjs@${old}`, current, root),
      error => error.code === 'ENGINE_PATH_ABSENT' && /does not exist at/.test(error.message));
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/bin.cjs@${current}`, old, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    assert.throws(() => readEngineEvidence(`.clouseau-ci/scripts/big.cjs@${current}`, old, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    assert.throws(() => readEngineEvidence('.clouseau-ci/scripts/big.cjs', current, root),
      error => error.unavailable === true && error.message === 'Binary or oversized engine evidence');
    // A working-tree read that fails for a reason other than absence is surfaced unchanged (a directory is not readable as a file).
    assert.throws(() => readEngineEvidence('.clouseau-ci/scripts/dir.cjs', current, root), error => error.code === 'EISDIR');
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('a clean checkout that omits a committed engine file is not absent; only the frozen commit decides absence, and no metadata fails closed', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-absence-'));
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-absence-copy-'));
  try {
    const checkout = fakeCheckout(t, root);
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, 'scripts/bootstrap.cjs'), 'current source');
    const current = checkout.commit();
    // A sparse checkout omits the tracked file: the frozen commit still has it, so its absence is not established.
    fs.rmSync(path.join(root, 'scripts'), {recursive: true});
    assert.throws(() => readEngineEvidence('.clouseau-ci/scripts/bootstrap.cjs', current, root),
      error => error.code !== 'ENGINE_PATH_ABSENT' && /is in .* but missing from the checkout/.test(error.message));
    assert.throws(() => readEngineEvidence('.clouseau-ci/package.json', current, root),
      error => error.code === 'ENGINE_PATH_ABSENT' && /does not exist at/.test(error.message));
    // A copy without Git metadata cannot establish absence from any commit.
    assert.throws(() => readEngineEvidence('.clouseau-ci/package.json', current, copy),
      error => error.code !== 'ENGINE_PATH_ABSENT' && /no Git metadata, so the absence .* cannot be established/.test(error.message));
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
    fs.rmSync(copy, {recursive: true, force: true});
  }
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
