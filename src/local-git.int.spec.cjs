'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {git, readLocalConfig, githubRepository, collectLocal, assertUnchanged, SourceNotFound} = require('./local-git.cjs');

const {repository} = require('../test/local-git-fixture.cjs');

test('local Git collection reads immutable base contracts, accounts for new files and preserves user index', () => repository(f => {
  const before = git(f.directory, ['status', '--porcelain']);
  const {snapshot, localConfig, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {exact: true}});
  assert.equal(snapshot.repository, 'example/local-fixture');
  assert.equal(snapshot.number, 0); assert.equal(localConfig.version, 1);
  assert.deepEqual(snapshot.paths, ['src/handler.js', 'src/new.js']);
  assert.equal(snapshot.files.find(file => file.path === 'src/new.js').base_source, undefined);
  assert.equal(snapshot.sources[`${f.base}:README.md`].authority, 'trusted');
  assert.equal(snapshot.sources['local-request'].authority, 'untrusted');
  assertUnchanged(f.directory, snapshot);
  assert.equal(git(f.directory, ['status', '--porcelain']), before);
  return addSources(['AGENTS.md']).then(async () => {
    await assert.rejects(addSources([]), /one to eight/);
    await assert.rejects(addSources(['../outside']), /Unsafe/);
    fs.writeFileSync(path.join(f.directory, 'src/new.js'), 'changed during review');
    assert.throws(() => assertUnchanged(f.directory, snapshot), /changed/);
    assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /Commit/);
  });
}));

test('local configuration is independent of CI and refuses missing commands or unsafe paths', () => {
  assert.throws(() => readLocalConfig(null), /Invalid local-only/);
  assert.throws(() => readLocalConfig({version: 1}), /Invalid local-only/);
});

const timed = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['npm', 'test'], ['npm', 'run', 'lint']],
  coverage: {format: 'istanbul', report: 'coverage.json', source_directory: 'src'}};

test('local configuration accepts timeout_seconds for a recipe command under both versions', () => {
  for (const recipe of [timed, {...timed, version: 2, coverage: [timed.coverage]}]) {
    for (const timeout_seconds of [{'0': 900}, {'0': 1, '1': 3600}, {}]) {
      const value = {...recipe, timeout_seconds};
      assert.equal(readLocalConfig(value), value, `v${recipe.version} ${JSON.stringify(timeout_seconds)}`);
    }
  }
});

for (const [name, values] of [
  ['a non-object', [null, [], [900], 900, '900', true, undefined]],
  ['an index at or beyond verification.length', [{'2': 900}, {'10': 900}]],
  ['a non-decimal key', [{first: 900}, {'01': 900}, {'-1': 900}, {'1.0': 900}, {'0x1': 900}, {' 1': 900}, {'': 900}]],
  ['a non-integer value', [{'0': 1.5}, {'0': '900'}, {'0': null}, {'0': true}]],
  ['a value of 0', [{'0': 0}]],
  ['a value of 3601', [{'0': 3601}]]
]) {
  test(`local configuration rejects timeout_seconds with ${name}`, () => {
    for (const timeout_seconds of values) {
      assert.throws(() => readLocalConfig({...timed, timeout_seconds}),
        /^Error: Invalid local-only Clouseau configuration: timeout_seconds /, JSON.stringify(timeout_seconds));
    }
  });
}

test('local provenance covers renames and deletions and refuses substituted origins or unsupported source', () => repository(async f => {
  git(f.directory, ['mv', 'src/handler.js', 'src/renamed.js']);
  fs.writeFileSync(path.join(f.directory, 'src/renamed.js'), git(f.directory, ['show', `${f.base}:src/handler.js`]));
  git(f.directory, ['rm', 'src/new.js']);
  git(f.directory, ['add', 'src/renamed.js']);
  git(f.directory, ['commit', '-qm', 'refactor: move fixture handler']);
  const {snapshot, addSources} = collectLocal({...f, request: 'Preserve the handler.', technical: {}});
  assert.equal(snapshot.files[0].status, 'renamed');
  assert.match(snapshot.files[0].base_source, /:src\/handler.js$/);
  await addSources(['README.md']);
  await addSources(['README.md']);
  await assert.rejects(addSources(['README.md', 'README.md']), /distinct/);
  git(f.directory, ['remote', 'set-url', 'origin', 'git@github.com:example/local-fixture.git']);
  assert.deepEqual(githubRepository(f.directory), {owner: 'example', repo: 'local-fixture'});
  git(f.directory, ['remote', 'set-url', 'origin', 'https://attacker.invalid/example/local-fixture']);
  assert.throws(() => githubRepository(f.directory), /GitHub origin/);
  git(f.directory, ['remote', 'set-url', 'origin', 'https://github.com/example/local-fixture']);
  const head = git(f.directory, ['rev-parse', 'HEAD']).trim();
  assert.throws(() => collectLocal({...f, base: head, request: 'a', technical: {}}), /nonempty/);
  git(f.directory, ['rm', 'src/renamed.js']);
  git(f.directory, ['commit', '-qm', 'test: remove fixture handler']);
  const removed = collectLocal({...f, request: 'a', technical: {}}).snapshot.files[0];
  assert.equal(removed.status, 'removed'); assert.equal(removed.head_source, undefined);
  assert.throws(() => assertUnchanged(f.directory, snapshot), /changed/);
  fs.mkdirSync(path.join(f.directory, 'src'), {recursive: true});
  fs.writeFileSync(path.join(f.directory, 'src/binary.js'), Buffer.from([0, 1]));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'test: binary fixture']);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /Binary or oversized/);
}));

test('a changed source kind is rejected rather than followed as evidence', () => repository(f => {
  fs.unlinkSync(path.join(f.directory, 'src/handler.js'));
  fs.symlinkSync('../README.md', path.join(f.directory, 'src/handler.js'));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'test: unsupported source kind']);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /Unsupported or unsafe/);
}));

test('config command, report and policy boundaries fail before execution', () => repository(f => {
  const valid = JSON.parse(fs.readFileSync(path.join(f.directory, '.clouseau-local.json')));
  for (const value of [{...valid, verification: []}, {...valid, verification: [[]]},
    {...valid, verification: [['node', '']]}, {...valid, coverage: null},
    {...valid, coverage: {...valid.coverage, report: '../report.json'}},
    {...valid, coverage: {...valid.coverage, source_directory: '/outside'}},
    {...valid, readme: '../README.md'}, {...valid, repository_policy: '/policy'}]) {
    assert.throws(() => readLocalConfig(value), /Invalid local-only/);
  }
  fs.writeFileSync(path.join(f.directory, 'src/handler.js'), 'x'.repeat(300001));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'test: oversized fixture']);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /Binary or oversized local evidence/);
}));

module.exports = {repository};

test('local evidence can inspect the frozen public engine without a consumer CI checkout', t => repository(async f => {
  const collected = collectLocal({directory: f.directory, base: f.base, request: 'Inspect the shared action.', technical: {fixture_only: true}, reviewerSha: 'e'.repeat(40)});
  await collected.addSources(['.clouseau-ci/src/config.cjs']);
  const source = Object.values(collected.snapshot.sources).find(item => item.path === '.clouseau-ci/src/config.cjs');
  assert.equal(source.authority, 'untrusted'); assert.equal(source.kind, 'source');
  assert.equal(source.content, fs.readFileSync(path.join(__dirname, 'config.cjs'), 'utf8'));
  assert.equal(source.ref, 'e'.repeat(40));
  const missing = collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {}});
  await assert.rejects(missing.addSources(['.clouseau-ci/src/config.cjs']), /Frozen reviewer identity/);
  const read = fs.readFileSync;
  for (const content of ['binary\0source', 'x'.repeat(300001)]) {
    const unreadable = collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {}, reviewerSha: 'e'.repeat(40)});
    t.mock.method(fs, 'readFileSync', (filename, ...args) => filename === path.join(__dirname, 'config.cjs') ? Buffer.from(content) : read(filename, ...args));
    await unreadable.addSources(['.clouseau-ci/src/config.cjs']);
    t.mock.restoreAll();
    assert.deepEqual(unreadable.snapshot.omitted_sources, [{path: '.clouseau-ci/src/config.cjs', reason: UNAVAILABLE}]);
    assert.ok(!Object.values(unreadable.snapshot.sources).some(item => item.path === '.clouseau-ci/src/config.cjs'));
  }
}));

const UNAVAILABLE = 'not available as complete text within the evidence budget';

test('a requested engine file that is not valid UTF-8 is omitted, and a valid one is returned unchanged, on both engine routes', () => repository(async f => {
  const identity = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid'];
  fs.mkdirSync(path.join(f.directory, 'engine'));
  fs.writeFileSync(path.join(f.directory, 'engine/bad.cjs'), Buffer.from([0x63, 0xff, 0xfe, 0x41]));
  fs.writeFileSync(path.join(f.directory, 'engine/good.cjs'), 'valid text ✓');
  git(f.directory, ['add', '.']); git(f.directory, [...identity, 'commit', '-qm', 'test: engine evidence bytes']);
  const head = git(f.directory, ['rev-parse', 'HEAD']).trim();
  // Working-tree route: the reviewed revision is the checkout, which holds the invalid bytes.
  const working = collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {}, reviewerSha: head, engineRoot: f.directory});
  await working.addSources(['.clouseau-ci/engine/bad.cjs', '.clouseau-ci/engine/good.cjs']);
  assert.deepEqual(working.snapshot.omitted_sources, [{path: '.clouseau-ci/engine/bad.cjs', reason: UNAVAILABLE}]);
  assert.equal(Object.values(working.snapshot.sources).find(item => item.path === '.clouseau-ci/engine/good.cjs').content, 'valid text ✓');
  // Committed-blob route: the requested historical revision is `head`, while the reviewed revision is the base.
  const committed = collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {}, reviewerSha: f.base, engineRoot: f.directory});
  await committed.addSources([`.clouseau-ci/engine/bad.cjs@${head}`, `.clouseau-ci/engine/good.cjs@${head}`]);
  assert.deepEqual(committed.snapshot.omitted_sources, [{path: `.clouseau-ci/engine/bad.cjs@${head}`, reason: UNAVAILABLE}]);
  assert.equal(Object.values(committed.snapshot.sources).find(item => item.path === `.clouseau-ci/engine/good.cjs@${head}`).content, 'valid text ✓');
}));

for (const [name, content] of [['a 300,001-byte file', 'x'.repeat(300001)], ['a file containing a NUL byte', 'binary\0source']]) {
  test(`a requested source that is ${name} is recorded as omitted and the rest of the request is still read`, () => repository(async f => {
    const {snapshot, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {}});
    assert.ok(!snapshot.paths.includes('vendor.js'));
    await addSources(['vendor.js', 'test/handler.test.js']);
    assert.deepEqual(snapshot.omitted_sources, [{path: 'vendor.js', reason: UNAVAILABLE}]);
    assert.ok(!Object.values(snapshot.sources).some(source => source.path === 'vendor.js'));
    assert.ok(snapshot.sources[`${snapshot.head_sha}:test/handler.test.js`]);
    await assert.rejects(addSources(['../outside']), /Unsafe local evidence path/);
  }, directory => fs.writeFileSync(path.join(directory, 'vendor.js'), content)));
}

// A requested blob over the 2,000,000-byte read buffer is omitted with the same reason, not a raw ENOBUFS that aborts the review.
test('a requested repository source over the 2,000,000-byte read buffer is recorded as omitted, and the digest stays valid', () => repository(async f => {
  const {refresh} = require('./acceptance-sources.cjs');
  const {snapshot, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {}});
  await addSources(['vendor.js', 'test/handler.test.js']);
  assert.deepEqual(snapshot.omitted_sources, [{path: 'vendor.js', reason: UNAVAILABLE}]);
  assert.ok(!Object.values(snapshot.sources).some(source => source.path === 'vendor.js'));
  assert.ok(snapshot.sources[`${snapshot.head_sha}:test/handler.test.js`]);
  assert.equal(snapshot.digest, refresh(structuredClone(snapshot)).digest);
}, directory => fs.writeFileSync(path.join(directory, 'vendor.js'), 'x'.repeat(2000001))));

// A changed file over the read buffer fails closed: it is never omitted. Binary content keeps the diff small, so the failing read
// is the source read itself (the collectLocal catch rethrows it).
test('a changed file over the 2,000,000-byte read buffer still fails closed', () => repository(f => {
  fs.writeFileSync(path.join(f.directory, 'src/huge.bin'), Buffer.concat([Buffer.from([0]), Buffer.alloc(2000001, 'x')]));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'feat: huge changed file']);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), error => error.code === 'ENOBUFS');
}));

test('a requested historical engine file over the read buffer is recorded as omitted, not a raw ENOBUFS', () => repository(async f => {
  const engine = engineRepository();
  try {
    fs.writeFileSync(path.join(engine.root, 'large.cjs'), 'x'.repeat(300001));
    const historical = engine.commit('historical engine');
    fs.writeFileSync(path.join(engine.root, 'large.cjs'), 'small now');
    const current = engine.commit('current engine');
    const {snapshot, addSources} = collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {fixture_only: true}, reviewerSha: current, engineRoot: engine.root});
    const requested = `.clouseau-ci/large.cjs@${historical}`;
    await addSources([requested]);
    assert.deepEqual(snapshot.omitted_sources, [{path: requested, reason: UNAVAILABLE}]);
    assert.ok(!Object.keys(snapshot.sources).some(id => id.includes('large.cjs')));
  } finally { fs.rmSync(engine.root, {recursive: true, force: true}); }
}));

test('a requested engine file the checkout lacks is an omitted source only from the expected engine checkout', t => repository(async f => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'engine-absent-'));
  try {
    fs.writeFileSync(path.join(root, 'present.cjs'), 'present');
    fs.mkdirSync(path.join(root, 'sparse')); fs.writeFileSync(path.join(root, 'sparse/tracked.cjs'), 'tracked');
    git(root, ['init', '-q']); git(root, ['add', '.']);
    git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'engine']);
    const current = git(root, ['rev-parse', 'HEAD']).trim();
    const collect = (reviewerSha, engineRoot) => collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {fixture_only: true}, reviewerSha, engineRoot});
    // The engine has no root package.json at its own revision: that is an omitted source, not a failed review.
    const collected = collect(current, root);
    await collected.addSources(['.clouseau-ci/package.json']);
    assert.deepEqual(collected.snapshot.omitted_sources, [{path: '.clouseau-ci/package.json', reason: 'not found at the engine revision'}]);
    // ENOENT is not evidence of absence: a root without Git metadata or at a different revision fails closed.
    await assert.rejects(collect(current, path.join(root, 'no-such-checkout')).addSources(['.clouseau-ci/package.json']), /no Git metadata/);
    await assert.rejects(collect('e'.repeat(40), root).addSources(['.clouseau-ci/package.json']), /Checked-out source differs/);
    // A file the commit tracks but a clean sparse checkout left out is unreadable, never recorded as absent.
    git(root, ['sparse-checkout', 'set', '--no-cone', '/present.cjs']);
    const sparse = collect(current, root);
    await assert.rejects(sparse.addSources(['.clouseau-ci/sparse/tracked.cjs']), /is in .* but missing from the checkout/);
    assert.equal(sparse.snapshot.omitted_sources, undefined);
    git(root, ['sparse-checkout', 'disable']);
    // Any other read error still fails the review closed.
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (filename, ...args) => {
      if (filename === path.join(root, 'package.json')) throw Object.assign(new Error('EACCES: permission denied'), {code: 'EACCES'});
      return read(filename, ...args);
    });
    await assert.rejects(collect(current, root).addSources(['.clouseau-ci/package.json']), /EACCES/);
    t.mock.restoreAll();
  } finally {fs.rmSync(root, {recursive: true, force: true});}
}));

test('resolver installation preloads its actual pinned bootstrap and the current engine as separate untrusted source', () => repository(f => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bootstrap-context-'));
  try {
    for (const entry of ['src', 'test', 'bin', 'skills', 'scripts']) fs.cpSync(path.join(__dirname, '..', entry), path.join(root, entry), {recursive: true});
    for (const filename of ['action.yml', 'src/central-version.cjs', 'scripts/resolve/action.yml']) {
      fs.mkdirSync(path.dirname(path.join(root, filename)), {recursive: true}); fs.writeFileSync(path.join(root, filename), `old ${filename}`);
    }
    git(root, ['init', '-q']); git(root, ['add', '.']);
    git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'old bootstrap']);
    const old = git(root, ['rev-parse', 'HEAD']).trim();
    fs.writeFileSync(path.join(root, 'src/central-version.cjs'), 'new runtime engine'); git(root, ['add', '.']);
    git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'new engine']);
    const current = git(root, ['rev-parse', 'HEAD']).trim();
    fs.mkdirSync(path.join(f.directory, '.github/workflows'), {recursive: true});
    fs.writeFileSync(path.join(f.directory, '.github/workflows/ci.yml'), `jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@${old}\n`);
    git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'ci: install automatic resolver']);
    const collected = collectLocal({...f, request: 'Install the reviewed bootstrap.', technical: {fixture_only: true}, reviewerSha: current, engineRoot: root});
    const sources = Object.values(collected.snapshot.sources).filter(source => source.path.startsWith('.clouseau-ci/'));
    assert.equal(sources.length, 27);
    assert.ok(sources.some(source => source.path === '.clouseau-ci/test/automatic-upgrade-contract.mjs'));
    assert.ok(sources.some(source => source.path === '.clouseau-ci/src/local-harness.cjs'));
    assert.ok(sources.some(source => source.path === '.clouseau-ci/src/private-owner-merge.cjs'));
    assert.equal(sources.find(source => source.path === '.clouseau-ci/src/central-version.cjs').content, 'new runtime engine');
    assert.equal(sources.find(source => source.path === `.clouseau-ci/src/central-version.cjs@${old}`).content, 'old src/central-version.cjs');
    assert.equal(sources.filter(source => source.ref === old).length, 2);
    assert.ok(sources.every(source => source.kind === 'source' && source.authority === 'untrusted'));
    assert.ok(collected.snapshot.paths.includes('.github/workflows/ci.yml'));
    assert.ok(!collected.snapshot.paths.some(filename => filename.startsWith('.clouseau-ci/')));
    assert.equal(git(root, ['rev-parse', 'HEAD']).trim(), current);
    assertUnchanged(f.directory, collected.snapshot);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
}));

test('an ordinary edit of an already pinned workflow collects no engine source, so a two-line change stays small', () => repository(f => {
  const pin = 'a'.repeat(40);
  const workflow = path.join(f.directory, '.github/workflows/ci.yml');
  fs.mkdirSync(path.dirname(workflow), {recursive: true});
  fs.writeFileSync(workflow, `jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@${pin}\n      - run: echo one\n`);
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'ci: install automatic resolver']);
  const base = git(f.directory, ['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(workflow, `jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@${pin}\n      - run: echo two\n`);
  git(f.directory, ['commit', '-qam', 'ci: change an unrelated step']);
  const {snapshot} = collectLocal({...f, base, request: 'Change one step.', technical: {fixture_only: true}, reviewerSha: 'b'.repeat(40)});
  assert.deepEqual(Object.values(snapshot.sources).filter(source => source.path.startsWith('.clouseau-ci/')), []);
  // Regression ceiling: this snapshot used to carry ~380 KB of engine source for any edit of a pinned workflow.
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 8000, 'a one-line workflow change keeps a small snapshot');
}));

test('a seeded engine file that a pinned legacy revision never had is skipped, while other seed failures still stop the review', () => repository(f => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'legacy-context-'));
  try {
    for (const entry of ['src', 'test', 'bin', 'skills', 'scripts']) fs.cpSync(path.join(__dirname, '..', entry), path.join(root, entry), {recursive: true});
    git(root, ['init', '-q']);
    const commit = message => { git(root, ['add', '-A']); git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]); return git(root, ['rev-parse', 'HEAD']).trim(); };
    for (const filename of ['src/config.cjs', 'src/policy.cjs', 'src/local-receipt.cjs']) fs.rmSync(path.join(root, filename));
    fs.writeFileSync(path.join(root, 'action.yml'), 'old action');
    fs.mkdirSync(path.join(root, 'scripts/resolve'), {recursive: true}); fs.writeFileSync(path.join(root, 'scripts/resolve/action.yml'), 'old bootstrap');
    const old = commit('legacy engine without receipt, config or policy sources');
    for (const filename of ['src/config.cjs', 'src/policy.cjs', 'src/local-receipt.cjs']) fs.cpSync(path.join(__dirname, '..', filename), path.join(root, filename));
    const current = commit('current engine');
    fs.mkdirSync(path.join(f.directory, '.github/workflows'), {recursive: true});
    fs.writeFileSync(path.join(f.directory, '.github/workflows/ci.yml'),
      `jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@${old}\n      - uses: gaulatti/clouseau@${old}\n`);
    git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'ci: migrate from the legacy pin']);
    const collected = collectLocal({...f, request: 'Migrate the legacy pin.', technical: {fixture_only: true}, reviewerSha: current, engineRoot: root});
    const paths = Object.values(collected.snapshot.sources).map(source => source.path);
    assert.ok(paths.includes(`.clouseau-ci/action.yml@${old}`), 'files the legacy revision had are still seeded');
    assert.ok(!paths.includes(`.clouseau-ci/src/local-receipt.cjs@${old}`), 'a file it never had is not evidence');
    fs.writeFileSync(path.join(root, 'src/policy.cjs'), 'binary\0source'); commit('corrupt current seed');
    assert.throws(() => collectLocal({...f, request: 'Migrate the legacy pin.', technical: {fixture_only: true}, reviewerSha: git(root, ['rev-parse', 'HEAD']).trim(), engineRoot: root}), /Binary or oversized/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
}));

// ---- Dependency lockfiles (issue 65): the local review summarizes with the same code as the hosted review.

const lockfixture = require('../test/fixtures/lockfiles.cjs');
const {LOCKFILE_PATCH} = require('./lockfile-summary.cjs');

const commitLockfile = (f, name, text) => {
  fs.mkdirSync(path.dirname(path.join(f.directory, name)), {recursive: true});
  fs.writeFileSync(path.join(f.directory, name), text);
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', `chore: update ${name}`]);
};

test('local collection replaces a changed lockfile with its derived summary and keeps package.json as source', () => repository(f => {
  commitLockfile(f, 'package.json', '{"name":"fictional"}\n');
  commitLockfile(f, 'package-lock.json', lockfixture.npmHead());
  const {snapshot} = collectLocal({...f, request: 'Update dependencies.', technical: {}});
  const item = snapshot.files.find(file => file.path === 'package-lock.json');
  const [id, source] = Object.entries(snapshot.sources).find(([, candidate]) => candidate.kind === 'lockfile-summary');
  assert.deepEqual([item.lockfile, item.patch, item.head_source, item.base_source], [true, LOCKFILE_PATCH, id, undefined]);
  assert.equal(source.authority, 'derived'); assert.equal(source.ref, snapshot.head_sha);
  assert.match(source.content, /^base: absent$/m);
  assert.equal(Object.values(snapshot.sources).filter(candidate => candidate.path === 'package-lock.json').length, 1);
  assert.equal(snapshot.files.find(file => file.path === 'package.json').head_source.endsWith(':package.json'), true);
}, directory => fs.writeFileSync(path.join(directory, 'package.json'), '{"name":"before"}\n')));

test('local collection summarizes modified, removed and renamed lockfiles from exact blob bytes', () => repository(f => {
  commitLockfile(f, 'package-lock.json', lockfixture.npmHead());
  fs.renameSync(path.join(f.directory, 'uv.lock'), path.join(f.directory, 'tools/uv.lock'));
  git(f.directory, ['rm', '-q', '--cached', 'uv.lock']); fs.rmSync(path.join(f.directory, 'go.sum'));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'chore: move lockfiles']);
  const {snapshot} = collectLocal({...f, request: 'Move lockfiles.', technical: {}});
  const summaries = Object.values(snapshot.sources).filter(source => source.kind === 'lockfile-summary');
  assert.deepEqual(summaries.map(source => source.path).sort(), ['go.sum', 'package-lock.json', 'tools/uv.lock']);
  const removed = snapshot.files.find(file => file.path === 'go.sum');
  assert.deepEqual([removed.head_source, snapshot.sources[removed.base_source].ref], [undefined, snapshot.base_sha]);
  assert.equal(snapshot.files.find(file => file.path === 'tools/uv.lock').status, 'renamed');
  assert.match(summaries.find(source => source.path === 'package-lock.json').content, /RISK\[downgrade\] CHANGED semver/);
}, directory => {
  fs.mkdirSync(path.join(directory, 'tools'));
  fs.writeFileSync(path.join(directory, 'package-lock.json'), lockfixture.npmBase());
  fs.writeFileSync(path.join(directory, 'uv.lock'), lockfixture.uvBase());
  fs.writeFileSync(path.join(directory, 'go.sum'), 'example.com/mod v1.0.0 h1:abc=\n');
}));

test('a lockfile that cannot be summarized locally keeps raw evidence, and an unreadable one fails with the specific reason', () => repository(f => {
  commitLockfile(f, 'Cargo.lock', 'version = 2\n');
  const {snapshot} = collectLocal({...f, request: 'a', technical: {}});
  assert.deepEqual(snapshot.lockfile_failures, [{path: 'Cargo.lock', reason: 'unsupported_version'}]);
  assert.equal(snapshot.files.find(file => file.path === 'Cargo.lock').lockfile, undefined);
  assert.equal(snapshot.sources[`${snapshot.head_sha}:Cargo.lock`].content, 'version = 2\n');
  commitLockfile(f, 'Cargo.lock', `version = 2\n${'#'.repeat(310000)}\n`);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), error => error.lockfile?.reason === 'unsupported_version' && /Cargo\.lock/.test(error.message));
}, directory => fs.writeFileSync(path.join(directory, 'Cargo.lock'), 'version = 3\n')));

test('local lockfile bytes over the bound or not UTF-8 fail closed with specific reasons', () => repository(f => {
  commitLockfile(f, 'yarn.lock', `# yarn lockfile v1\n${'#'.repeat(1100000)}\n`);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), error => error.lockfile?.reason === 'too_large');
  commitLockfile(f, 'yarn.lock', Buffer.from([0x23, 0xff, 0xfe, 0x0a]));
  assert.deepEqual(collectLocal({...f, request: 'a', technical: {}}).snapshot.lockfile_failures, [{path: 'yarn.lock', reason: 'not_text'}]);
}, directory => fs.writeFileSync(path.join(directory, 'yarn.lock'), '# yarn lockfile v1\n')));

test('a git failure while reading a lockfile blob is not mistaken for a lockfile problem', () => repository(f => {
  commitLockfile(f, 'go.sum', 'example.com/mod v1.0.0 h1:abc=\n');
  const real = require('node:child_process').execFileSync;
  const cp = require('node:child_process');
  cp.execFileSync = (command, args, options) => {
    if (args.includes('show') && String(args.at(-1)).endsWith(':go.sum')) throw Object.assign(new Error('git exploded'), {code: 'EIO'});
    return real(command, args, options);
  };
  try { assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /git exploded/); } finally { cp.execFileSync = real; }
}, directory => fs.writeFileSync(path.join(directory, 'go.sum'), '')));

// The shape of the Alcantara song-similarity change that stopped at "Complete review evidence exceeds the
// source budget": 30 files (17 added, 13 modified, one of them a workflow carrying a Clouseau pin), about
// 150 KB of diff, 48 KB of contracts and an 11 KB verification record. Source sizes follow the real files.
test('a large, mostly new change with a pinned workflow fits the evidence budget with every changed file complete', () => repository(f => {
  const {evidenceSize, BUDGET, refresh} = require('./acceptance-sources.cjs');
  const {patchOf} = require('./acceptance.cjs');
  const text = (size, seed) => {
    let out = ''; for (let i = 0; out.length < size; i++) out += `export const value${seed}_${i} = compute(${i}, '${seed}', { retries: ${i % 7}, label: "item-${i}" });\n`;
    return out.slice(0, size - 1) + '\n';
  };
  const pin = 'a'.repeat(40);
  const added = [2300, 19000, 24000, 9000, 10000, 12000, 7000, 4000, 5000, 2000, 8000, 2000, 250, 1900, 6000, 3000];
  const modified = [63000, 45000, 23000, 20000, 15000, 12000, 10000, 9000, 8000, 7000, 6000, 5000];
  const write = (name, content) => { fs.mkdirSync(path.dirname(path.join(f.directory, name)), {recursive: true}); fs.writeFileSync(path.join(f.directory, name), content); };
  const commit = message => { git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', message]); };
  modified.forEach((size, i) => write(`backend/m${i}.ts`, text(size, `m${i}`)));
  write('AGENTS.md', text(26000, 'agents')); write('README.md', text(22000, 'readme'));
  write('.github/workflows/ci.yml', `steps:\n  - uses: gaulatti/clouseau/scripts/resolve@${'b'.repeat(40)}\n    image: postgres:17\n`);
  commit('chore: base');
  const base = git(f.directory, ['rev-parse', 'HEAD']).trim();
  modified.forEach((size, i) => write(`backend/m${i}.ts`, text(size, `m${i}`).replace('value', 'changed')));
  write('.github/workflows/ci.yml', `steps:\n  - uses: gaulatti/clouseau/scripts/resolve@${pin}\n    image: pgvector\n`);
  added.forEach((size, i) => write(`backend/a${i}.ts`, text(size, `a${i}`)));
  write('backend/no-newline.ts', 'export const last = 1;');
  write('backend/empty.ts', '');
  commit('feat: add similarity');
  const files = git(f.directory, ['diff', '--name-only', base, 'HEAD']).trim().split('\n');
  assert.ok(files.length >= 30);
  const technical = {pad: 'x'.repeat(11000)};
  // The same change collected the way the engine did before: whole patches and an unbounded seed.
  const collected = collectLocal({directory: f.directory, base, request: 'Add song similarity.', technical, reviewerSha: pin});
  const snapshot = collected.snapshot;
  assert.ok(evidenceSize(snapshot) <= BUDGET);
  const elided = snapshot.files.filter(file => file.patch_body === 'head_source');
  assert.equal(elided.length, added.length + 1);
  const restored = elided.reduce((sum, file) => sum + patchOf(snapshot, file).length - file.patch.length, 0);
  assert.ok(evidenceSize(snapshot) + restored > BUDGET - 150000, 'without the compact patches this change leaves no room for the seed');
  // Every changed file keeps its patch, head source and base source: nothing a reviewer judges is dropped.
  for (const file of snapshot.files) {
    assert.ok(file.patch.length > 0);
    if (file.status !== 'removed') assert.ok(snapshot.sources[file.head_source].content.length >= 0);
    if (file.status !== 'added') assert.ok(snapshot.sources[file.base_source].content.length > 0);
  }
  const empty = snapshot.files.find(file => file.path === 'backend/empty.ts');
  assert.equal(empty.patch_body, undefined);
  const lone = snapshot.files.find(file => file.path === 'backend/no-newline.ts');
  assert.equal(lone.patch_body, 'head_source');
  assert.equal(patchOf(snapshot, lone), git(f.directory, ['diff', '--no-ext-diff', '--no-textconv', base, 'HEAD', '--', 'backend/no-newline.ts']));
  const whole = snapshot.files.find(file => file.path === 'backend/a0.ts');
  assert.equal(patchOf(snapshot, whole), git(f.directory, ['diff', '--no-ext-diff', '--no-textconv', base, 'HEAD', '--', 'backend/a0.ts']));
  const modifiedFile = snapshot.files.find(file => file.path === 'backend/m0.ts');
  assert.equal(patchOf(snapshot, modifiedFile), modifiedFile.patch);
  // The optional engine seed beyond the reserve is stated as omitted instead of failing the review.
  assert.ok(snapshot.omitted_sources.length > 0);
  assert.ok(snapshot.omitted_sources.every(item => item.path.startsWith('.clouseau-ci/') && /evidence budget/.test(item.reason)));
  // A reviewer's later request still fits the room that was kept.
  return collected.addSources(['backend/a1.ts']).then(() => refresh(snapshot));
}));

test('an unbounded collection reads files and patches of any size whole, and the default collection still refuses them', () => repository(f => {
  const {evidenceSize, BUDGET, refresh} = require('./acceptance-sources.cjs');
  const {patchOf} = require('./acceptance.cjs');
  const lines = size => Array.from({length: size}, (_, index) => `export const value${index} = ${index};`).join('\n') + '\n';
  fs.writeFileSync(path.join(f.directory, 'src/huge.js'), lines(40000));
  fs.writeFileSync(path.join(f.directory, 'src/handler.js'), lines(100000));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'feat: very large files']);
  // A file of about 1.4 MB: far over the 300,000 byte file bound and the 2,000,000 byte patch bound together.
  assert.ok(fs.statSync(path.join(f.directory, 'src/handler.js')).size > 3000000);
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /oversized|ENOBUFS/);
  const {snapshot, addSources} = collectLocal({...f, request: 'Large.', technical: {}, unbounded: true});
  const huge = snapshot.files.find(file => file.path === 'src/huge.js');
  assert.equal(snapshot.sources[huge.head_source].content, lines(40000));
  assert.equal(patchOf(snapshot, huge), git(f.directory, ['diff', '--no-ext-diff', '--no-textconv', f.base, 'HEAD', '--', 'src/huge.js'], undefined, Infinity));
  const handler = snapshot.files.find(file => file.path === 'src/handler.js');
  assert.ok(handler.patch.length > 2000000);
  assert.ok(evidenceSize(snapshot) > BUDGET, 'the combined snapshot is not capped');
  assert.equal(snapshot.digest, refresh(structuredClone(snapshot), Number.MAX_SAFE_INTEGER).digest);
  // A request for more sources is not capped either; binary evidence still fails closed.
  return addSources(['AGENTS.md']).then(() => {
    fs.writeFileSync(path.join(f.directory, 'src/binary.js'), Buffer.from([0, 1]));
    git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'test: binary fixture']);
    assert.throws(() => collectLocal({...f, request: 'a', technical: {}, unbounded: true}), /Binary or oversized/);
  });
}));

test('an unbounded collection keeps the optional engine seed whatever the size of the change', () => repository(f => {
  fs.writeFileSync(path.join(f.directory, 'src/handler.js'), `${'x'.repeat(1000000)}\n`);
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'feat: large']);
  const {snapshot} = collectLocal({...f, request: 'a', technical: {}, unbounded: true, reviewerSha: 'e'.repeat(40)});
  assert.equal(snapshot.omitted_sources, undefined);
}));

test('a requested path absent at the head is recorded as omitted evidence, not a git failure', () => repository(async f => {
  const {snapshot, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {}});
  await addSources(['frontend/app/routes/radio-settings.test.tsx', 'README.md']);
  await addSources(['frontend/app/routes/radio-settings.test.tsx']);
  assert.deepEqual(snapshot.omitted_sources, [{path: 'frontend/app/routes/radio-settings.test.tsx', reason: 'not found at the head revision'}]);
  assert.ok(Object.keys(snapshot.sources).some(id => id.endsWith(':README.md')));
  const error = new SourceNotFound('x/y.js');
  assert.equal(error.reason, 'source_not_found'); assert.equal(error.path, 'x/y.js');
}));

// ---- Engine absence (clouseau#273): what the engine commit lacks is answered from the commit, never the working tree.

const engineRepository = () => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'engine-commits-'));
  git(root, ['init', '-q']);
  const commit = message => {
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]);
    return git(root, ['rev-parse', 'HEAD']).trim();
  };
  return {root, commit};
};

const pinWorkflow = f => {
  fs.mkdirSync(path.join(f.directory, '.github/workflows'), {recursive: true});
  fs.writeFileSync(path.join(f.directory, '.github/workflows/ci.yml'), 'jobs:\n  resolve:\n    steps:\n      - uses: gaulatti/clouseau/scripts/resolve@main\n');
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'ci: install automatic resolver']);
};

test('an explicit request at a historical engine revision records a path absent from that commit and reads one the commit has', () => repository(async f => {
  const engine = engineRepository();
  try {
    fs.writeFileSync(path.join(engine.root, 'shared.cjs'), 'shared at the historical revision');
    const historical = engine.commit('historical engine');
    fs.writeFileSync(path.join(engine.root, 'shared.cjs'), 'shared at the current revision');
    fs.writeFileSync(path.join(engine.root, 'added-later.cjs'), 'added after the historical revision');
    const current = engine.commit('current engine');
    const {snapshot, addSources} = collectLocal({directory: f.directory, base: f.base, request: 'Inspect.', technical: {fixture_only: true}, reviewerSha: current, engineRoot: engine.root});
    // The working tree holds added-later.cjs, but the historical commit does not: absence is answered from the commit.
    assert.ok(fs.existsSync(path.join(engine.root, 'added-later.cjs')));
    await addSources([`.clouseau-ci/added-later.cjs@${historical}`]);
    assert.deepEqual(snapshot.omitted_sources, [{path: `.clouseau-ci/added-later.cjs@${historical}`, reason: 'not found at the engine revision'}]);
    assert.ok(!Object.keys(snapshot.sources).some(id => id.includes('added-later.cjs')));
    // A path that IS in that commit is read at that commit, not omitted and not taken from the current revision.
    await addSources([`.clouseau-ci/shared.cjs@${historical}`]);
    const source = snapshot.sources[`engine:${historical}:shared.cjs`];
    assert.equal(source.content, 'shared at the historical revision');
    assert.equal(source.ref, historical); assert.equal(source.path, `.clouseau-ci/shared.cjs@${historical}`);
    assert.equal(snapshot.omitted_sources.length, 1);
    // The same added file requested at the current revision exists there, so it is read: the revision decides.
    await addSources(['.clouseau-ci/added-later.cjs']);
    assert.equal(snapshot.sources[`engine:${current}:added-later.cjs`].content, 'added after the historical revision');
    assert.equal(snapshot.omitted_sources.length, 1);
  } finally { fs.rmSync(engine.root, {recursive: true, force: true}); }
}));

test('a current-engine seed path absent from the commit is skipped as optional', () => repository(f => {
  const engine = engineRepository();
  try {
    fs.mkdirSync(path.join(engine.root, 'src'));
    fs.writeFileSync(path.join(engine.root, 'src/config.cjs'), 'seeded config');
    fs.writeFileSync(path.join(engine.root, 'action.yml'), 'seeded action');
    const current = engine.commit('current engine without a receipt source');
    pinWorkflow(f);
    const {snapshot} = collectLocal({directory: f.directory, base: f.base, request: 'Pin the resolver.', technical: {fixture_only: true}, reviewerSha: current, engineRoot: engine.root});
    const paths = Object.values(snapshot.sources).map(source => source.path);
    // Seed paths the commit has are read; the seed paths it lacks (src/local-receipt.cjs among them) are skipped, not failures.
    assert.deepEqual(paths.filter(filename => filename.startsWith('.clouseau-ci/')).sort(), ['.clouseau-ci/action.yml', '.clouseau-ci/src/config.cjs']);
    assert.equal(snapshot.sources[`engine:${current}:src/config.cjs`].content, 'seeded config');
    assert.ok(!paths.includes('.clouseau-ci/src/local-receipt.cjs'));
    assert.equal(snapshot.omitted_sources, undefined);
  } finally { fs.rmSync(engine.root, {recursive: true, force: true}); }
}));

test('a current-engine seed path the commit has but a sparse checkout lacks fails closed instead of being skipped', () => repository(f => {
  const engine = engineRepository();
  try {
    fs.mkdirSync(path.join(engine.root, 'src'));
    fs.writeFileSync(path.join(engine.root, 'src/config.cjs'), 'seeded config');
    fs.writeFileSync(path.join(engine.root, 'src/policy.cjs'), 'tracked but sparse');
    const current = engine.commit('current engine');
    git(engine.root, ['sparse-checkout', 'set', '--no-cone', '/*', '!/src/policy.cjs']);
    assert.ok(!fs.existsSync(path.join(engine.root, 'src/policy.cjs')), 'the sparse checkout left the tracked file out');
    assert.ok(git(engine.root, ['ls-tree', current, '--', 'src/policy.cjs']).includes('src/policy.cjs'), 'the commit still tracks it');
    assert.equal(git(engine.root, ['status', '--porcelain', '--untracked-files=all']).trim(), '');
    pinWorkflow(f);
    assert.throws(() => collectLocal({directory: f.directory, base: f.base, request: 'Pin the resolver.', technical: {fixture_only: true}, reviewerSha: current, engineRoot: engine.root}),
      error => error.code !== 'ENGINE_PATH_ABSENT' && /Engine file src\/policy\.cjs is in .* but missing from the checkout/.test(error.message));
  } finally { fs.rmSync(engine.root, {recursive: true, force: true}); }
}));
