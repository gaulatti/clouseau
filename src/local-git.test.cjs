'use strict';
// Mocked unit tests for local-git.cjs. Every Git call goes through child_process.execFileSync, which this file replaces with an
// in-memory repository, so no real Git, filesystem or GitHub call happens. The engine module (central-version.cjs) is stubbed and
// the policy file read is answered from memory. The real-Git contract lives in local-git.int.spec.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const central = require('./central-version.cjs');
const {digest} = require('./acceptance.cjs');
const {LOCKFILE_PATCH} = require('./lockfile-summary.cjs');
const lockfixture = require('../test/fixtures/lockfiles.cjs');
const {git, readLocalConfig, githubRepository, collectLocal, assertUnchanged, SourceNotFound, gitContents} = require('./local-git.cjs');

const DIR = '/virtual/local-repository';
const ORIGIN = 'https://github.com/example/local-fixture.git';
const POLICY = path.join(__dirname, '../policy/change-acceptance.md');
const ENGINE = 'e'.repeat(40);
const LARGE = 2000001;
const NEW_HANDLER = 'module.exports = input => { if (!input) throw Error("Missing input"); return true; };\n';
const CONFIG = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['node', '--version']],
  coverage: {format: 'istanbul', report: 'coverage.json', source_directory: 'src'}};
const UNAVAILABLE = 'not available as complete text within the evidence budget';

// The in-memory repository. A commit is a 40-digit id that holds its complete tree: path to text or bytes.
const state = {commits: new Map(), next: 0, head: null, base: null, status: '', origin: ORIGIN, nameStatus: null, odd: new Set(), failures: []};
const id = number => number.toString(16).padStart(40, '0');
const bytes = content => (Buffer.isBuffer(content) ? content : Buffer.from(content));
const fatal = (message, status = 128) => Object.assign(new Error(message), {status});
const treeOf = revision => state.commits.get(revision)?.tree ?? null;

function commit(tree, subject = 'fix: reject missing input') {
  const revision = id(++state.next);
  state.commits.set(revision, {tree: {...tree}, subject});
  return revision;
}

function baseTree() {
  return {'README.md': 'Handle an accepted request and reject missing input.\n', 'AGENTS.md': 'Preserve purpose and meaningful tests.\n',
    '.gitignore': 'coverage.json\n', '.clouseau-local.json': JSON.stringify(CONFIG), 'src/handler.js': 'module.exports = input => Boolean(input);\n',
    'test/handler.test.js': "require('../src/handler.js');\n"};
}

// A tree with the given paths changed; a null content removes the path.
function revise(base, changes) {
  const out = {...base};
  for (const [name, content] of Object.entries(changes)) {
    if (content === null) delete out[name];
    else out[name] = content;
  }
  return out;
}

function repository({base = baseTree(), head = revise(base, {'src/handler.js': NEW_HANDLER, 'src/new.js': 'module.exports = 1;\n'}),
  status = '', origin = ORIGIN} = {}) {
  Object.assign(state, {commits: new Map(), next: 0, nameStatus: null, odd: new Set(), failures: [], status, origin});
  state.base = commit(base, 'feat: accept input');
  state.head = commit(head);
  Object.assign(engine, {seeds: [], files: new Map(), errors: new Map(), reads: []});
  return {directory: DIR, base: state.base, request: 'Reject missing input.', technical: {}};
}

// Output of one git call, delivered as the real execFileSync would: text when an encoding is given, bytes otherwise, and
// ENOBUFS past the caller's maxBuffer.
function reply(output, options) {
  const buffer = bytes(output);
  if (buffer.length > (options.maxBuffer ?? 1024 * 1024)) throw Object.assign(new Error('spawnSync git ENOBUFS'), {code: 'ENOBUFS'});
  return options.encoding === 'utf8' ? buffer.toString('utf8') : buffer;
}

function resolve(spec) {
  if (spec === 'HEAD') return state.head;
  if (spec.endsWith('^{commit}')) return state.commits.has(spec.slice(0, -9)) ? spec.slice(0, -9) : null;
  if (spec.endsWith('^{tree}')) return treeOf(spec.slice(0, -7)) ? `tree:${spec.slice(0, -7)}:` : null;
  const colon = spec.indexOf(':');
  if (colon > 0) {
    const revision = spec.slice(0, colon), name = spec.slice(colon + 1), files = treeOf(revision);
    if (!files) return null;
    if (name in files) return `blob:${revision}:${name}`;
    return Object.keys(files).some(file => file.startsWith(`${name}/`)) ? `tree:${revision}:${name}` : null;
  }
  return state.commits.has(spec) ? spec : null;
}

// Name-status output for base to head, with a removed and an added file of the same text reported as a rename.
function nameStatus(before, after) {
  if (state.nameStatus !== null) return state.nameStatus;
  const was = treeOf(before), now = treeOf(after);
  const names = [...new Set([...Object.keys(was), ...Object.keys(now)])].sort();
  const renamed = new Map(), targets = new Set();
  for (const old of names) {
    if (!(old in was) || old in now) continue;
    const match = names.find(name => !(name in was) && name in now && !targets.has(name) && bytes(now[name]).equals(bytes(was[old])));
    if (match) { renamed.set(old, match); targets.add(match); }
  }
  let out = '';
  for (const name of names) {
    if (renamed.has(name)) out += `R100\0${name}\0${renamed.get(name)}\0`;
    else if (targets.has(name)) continue;
    else if (name in was && name in now) { if (!bytes(was[name]).equals(bytes(now[name]))) out += `M\0${name}\0`; }
    else if (name in was) out += `D\0${name}\0`;
    else out += `A\0${name}\0`;
  }
  return out;
}

// A patch whose added-file hunk rebuilds exactly from the head text, as the compaction in collectLocal requires.
function patch(previous, name, was, now) {
  const header = `diff --git a/${previous} b/${name}\n`;
  if (state.odd.has(name)) return `${header}@@ -0,0 +1 @@\n+not what the head holds\n`;
  if (!(previous in was)) {
    const text = bytes(now[name]).toString('utf8');
    if (!text) return `${header}new file mode 100644\n`;
    const lines = text.split('\n'), final = lines.at(-1) === '';
    if (final) lines.pop();
    return `${header}new file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n` +
      (final ? '' : '\\ No newline at end of file\n');
  }
  if (!(name in now)) return `${header}deleted file mode 100644\n--- a/${previous}\n+++ /dev/null\n@@ -1 +0,0 @@\n-removed\n`;
  return `${header}--- a/${previous}\n+++ b/${name}\n@@ -1 +1 @@\n-before\n+after\n`;
}

// Every git call collectLocal, githubRepository, assertUnchanged and gitContents issue, answered from the in-memory repository.
function fakeExecFileSync(file, args, options = {}) {
  if (file !== 'git' || args[0] !== '-C') throw new Error(`unexpected command: ${file} ${args.join(' ')}`);
  const [, directory, ...rest] = args;
  for (const failure of state.failures) {
    const error = failure(rest);
    if (error) throw error;
  }
  if (directory !== DIR) throw fatal(`fatal: not a git repository: ${directory}`);
  const [command, ...params] = rest;
  switch (command) {
    case 'rev-parse': {
      if (params[0] === 'HEAD') return reply(`${state.head}\n`, options);
      const revision = resolve(params.at(-1));
      if (revision === null) throw fatal(`fatal: ambiguous argument ${params.at(-1)}`, params.includes('--quiet') ? 1 : 128);
      return reply(`${revision}\n`, options);
    }
    case 'status': return reply(state.status, options);
    case 'remote': return reply(`${state.origin}\n`, options);
    case 'log': {
      if (params.includes('-1')) return reply(`${state.commits.get(state.head).subject}\n`, options);
      const revision = params.find(param => state.commits.has(param));
      return reply(`${revision} ${state.commits.get(revision).subject}\n`, options);
    }
    case 'ls-tree': {
      if (params.includes('-r')) {
        const files = treeOf(params.at(-1).split(':')[1]);
        return reply(Object.entries(files).map(([name, content]) => `100644 blob ${id(0)} ${String(bytes(content).length).padStart(7)}\t${name}\0`).join(''), options);
      }
      const found = resolve(`${params[0]}:${params.at(-1)}`);
      return reply(found ? `100644 ${found.split(':')[0]} ${found}\t${params.at(-1)}\n` : '', options);
    }
    case 'diff': {
      if (params.includes('--name-status')) return reply(nameStatus(params.at(-2), params.at(-1)), options);
      const [before, after] = params.filter(param => state.commits.has(param));
      return reply(patch(params[params.indexOf('--') + 1], params.at(-1), treeOf(before), treeOf(after)), options);
    }
    case 'show': {
      const spec = params[0], colon = spec.indexOf(':');
      const files = treeOf(spec.slice(0, colon)), name = spec.slice(colon + 1);
      if (!files || !(name in files)) throw fatal(`fatal: path '${name}' does not exist`);
      return reply(files[name], options);
    }
    case 'cat-file': {
      const [flag, object] = params;
      const [kind, revision, ...name] = object.split(':');
      if (flag === '-t') return reply(`${kind}\n`, options);
      return reply(`${bytes(treeOf(revision)[name.join(':')]).length}\n`, options);
    }
    default: throw new Error(`unsupported git command: ${command}`);
  }
}
cp.execFileSync = fakeExecFileSync;

// The policy file is answered from memory; every other read goes to the real filesystem.
const realReadFileSync = fs.readFileSync;
fs.readFileSync = (file, ...args) => (file === POLICY ? 'Policy: preserve the purpose of each change.\n' : realReadFileSync(file, ...args));

// The engine module is stubbed: its seeds, its engine files and its read errors are set per test.
const engine = {seeds: [], files: new Map(), errors: new Map(), reads: []};
const absent = filename => Object.assign(new Error(`Engine file ${filename} does not exist`), {code: 'ENGINE_PATH_ABSENT'});
Object.assign(central, {
  engineEvidence: (filename, reviewerSha) => ({relative: filename.slice('.clouseau-ci/'.length), ref: reviewerSha ?? 'r'.repeat(40)}),
  readEngineEvidence: (filename, reviewerSha, root) => {
    engine.reads.push({filename, reviewerSha, root});
    if (engine.errors.has(filename)) throw engine.errors.get(filename);
    if (!engine.files.has(filename)) throw absent(filename);
    return engine.files.get(filename);
  },
  engineContext: () => engine.seeds,
});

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


test('githubRepository reads an explicit GitHub origin in either form and refuses any other host', () => {
  repository();
  assert.deepEqual(githubRepository(DIR), {owner: 'example', repo: 'local-fixture'});
  state.origin = 'git@github.com:example/local-fixture.git';
  assert.deepEqual(githubRepository(DIR), {owner: 'example', repo: 'local-fixture'});
  state.origin = 'https://github.com/example/local-fixture';
  assert.deepEqual(githubRepository(DIR), {owner: 'example', repo: 'local-fixture'});
  state.origin = 'https://attacker.invalid/example/local-fixture';
  assert.throws(() => githubRepository(DIR), /GitHub origin/);
});

test('git runs one command in the repository and returns its text, and refuses another directory', () => {
  repository();
  assert.equal(git(DIR, ['status', '--porcelain']), '');
  assert.equal(git(DIR, ['rev-parse', 'HEAD']).trim(), state.head);
  assert.throws(() => git('/virtual/elsewhere', ['status']), /not a git repository/);
});

test('SourceNotFound names the path and the structured reason', () => {
  const error = new SourceNotFound('x/y.js');
  assert.equal(error.reason, 'source_not_found'); assert.equal(error.path, 'x/y.js');
  assert.equal(error.message, 'Path not found at the reviewed head: x/y.js');
});

test('assertUnchanged issues no receipt when the head moved or the checkout is dirty', () => {
  const f = repository();
  const {snapshot} = collectLocal({...f});
  assertUnchanged(DIR, snapshot);
  state.head = state.base;
  assert.throws(() => assertUnchanged(DIR, snapshot), /changed/);
  state.head = snapshot.head_sha; state.status = ' M src/handler.js\n';
  assert.throws(() => assertUnchanged(DIR, snapshot), /changed/);
});

test('gitContents answers the discovery calls from the commit, with GitHub 404 and listing shapes', async () => {
  const f = repository({base: {...baseTree(), 'docs/guide.md': 'Guide\n', 'vendor.bin': 'x'.repeat(1048577)}});
  const contents = gitContents(DIR);
  const {data} = await contents.rest.git.getTree({tree_sha: f.base});
  assert.equal(data.truncated, false);
  assert.ok(data.tree.some(entry => entry.path === 'README.md' && entry.type === 'blob' && entry.size === Buffer.byteLength(baseTree()['README.md'])));
  const readme = await contents.rest.repos.getContent({path: 'README.md', ref: f.base});
  assert.equal(readme.data.encoding, 'base64');
  assert.equal(Buffer.from(readme.data.content, 'base64').toString(), baseTree()['README.md']);
  assert.deepEqual((await contents.rest.repos.getContent({path: 'docs', ref: f.base})).data, []);
  assert.deepEqual((await contents.rest.repos.getContent({path: 'vendor.bin', ref: f.base})).data, {encoding: 'none', content: '', size: 1048577});
  await assert.rejects(contents.rest.repos.getContent({path: 'missing.md', ref: f.base}), error => error.status === 404);
  await assert.rejects(contents.rest.repos.getContent({path: 'README.md', ref: 'f'.repeat(40)}), error => error.status === 404);
  state.failures.push(rest => (rest[0] === 'rev-parse' && rest.at(-1) === 'boom^{tree}' ? fatal('fatal: bad object boom', 128) : null));
  await assert.rejects(contents.rest.git.getTree({tree_sha: 'boom'}), /bad object boom/);
});

test('collectLocal reads the immutable base contracts and the changed files, and leaves the checkout as it was', async () => {
  const f = repository();
  const {snapshot, localConfig, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {exact: true}});
  assert.equal(snapshot.repository, 'example/local-fixture');
  assert.equal(snapshot.number, 0); assert.equal(localConfig.version, 1);
  assert.deepEqual(snapshot.paths, ['src/handler.js', 'src/new.js']);
  assert.equal(snapshot.files.find(file => file.path === 'src/new.js').base_source, undefined);
  assert.equal(snapshot.sources[`${f.base}:README.md`].authority, 'trusted');
  assert.equal(snapshot.sources['local-request'].authority, 'untrusted');
  assert.equal(snapshot.claims.title, 'fix: reject missing input');
  assert.equal(snapshot.sources.verification.content, JSON.stringify({exact: true}));
  assertUnchanged(DIR, snapshot);
  await addSources(['AGENTS.md']);
  await addSources(['AGENTS.md']);
});

test('collectLocal takes the claimed title and the CI configuration when they are given', () => {
  const f = repository();
  const ciConfig = {...CONFIG, verification: [['node', '--check']]};
  const {snapshot} = collectLocal({...f, request: 'a', technical: {}, title: 'Reject missing input', ciConfig});
  assert.equal(snapshot.claims.title, 'Reject missing input');
  assert.equal(snapshot.config_digest, digest(ciConfig));
  assert.equal(snapshot.local_config_digest, digest(CONFIG));
});

test('addSources refuses an invalid request and records a path absent at the head', async () => {
  const f = repository();
  const {snapshot, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {}});
  await assert.rejects(addSources('README.md'), /one to eight/);
  await assert.rejects(addSources([]), /one to eight/);
  await assert.rejects(addSources(Array.from({length: 9}, (_, index) => `file${index}.md`)), /one to eight/);
  await assert.rejects(addSources(['README.md', 'README.md']), /one to eight/);
  await assert.rejects(addSources(['../outside']), /Unsafe local evidence path/);
  await addSources(['frontend/app/routes/radio-settings.test.tsx', 'README.md']);
  await addSources(['frontend/app/routes/radio-settings.test.tsx']);
  await addSources(['README.md']);
  assert.deepEqual(snapshot.omitted_sources, [{path: 'frontend/app/routes/radio-settings.test.tsx', reason: 'not found at the head revision'}]);
  assert.ok(snapshot.sources[`${state.head}:README.md`]);
});

test('collectLocal refuses a dirty checkout, an empty change, an unsafe path and an unsupported change status', () => {
  let f = repository({status: ' M README.md\n'});
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /Commit the complete change/);
  f = repository();
  assert.throws(() => collectLocal({...f, base: state.head, request: 'a', technical: {}}), /nonempty/);
  for (const [output, pattern] of [['M\0../evil\0', /Unsupported or unsafe/], ['R100\0src/handler.js\0../x\0', /Unsupported or unsafe/],
    ['C100\0src/handler.js\0src/copy.js\0', /Unsupported or unsafe/], ['M\0.git/config\0', /Unsupported or unsafe/]]) {
    state.nameStatus = output;
    assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), pattern, output);
  }
});

test('collectLocal records a renamed and a removed file with the base text they came from', () => {
  const base = {...baseTree(), 'src/gone.js': 'module.exports = 0;\n'};
  const head = revise(base, {'src/handler.js': null, 'src/renamed.js': base['src/handler.js'], 'src/gone.js': null, 'src/new.js': null});
  const f = repository({base, head});
  const {snapshot} = collectLocal({...f, request: 'Move the handler.', technical: {}});
  const renamed = snapshot.files.find(file => file.path === 'src/renamed.js');
  assert.equal(renamed.status, 'renamed');
  assert.equal(snapshot.sources[renamed.base_source].path, 'src/handler.js');
  assert.equal(snapshot.history.find(item => item.path === 'src/renamed.js').commits, `${f.base} feat: accept input`);
  const removed = snapshot.files.find(file => file.path === 'src/gone.js');
  assert.equal(removed.status, 'removed'); assert.equal(removed.head_source, undefined);
  assert.equal(snapshot.sources[removed.base_source].content, 'module.exports = 0;\n');
});

test('a README changed at the head is evidence, and a manifest of a resolver installation is read at the head', () => {
  const f = repository({head: revise(baseTree(), {'README.md': 'Changed readme.\n', 'src/handler.js': NEW_HANDLER})});
  const {snapshot} = collectLocal({...f, request: 'a', technical: {}});
  assert.equal(snapshot.sources[`${state.head}:README.md`].authority, 'untrusted');
  assert.equal(snapshot.sources[`${state.head}:README.md`].kind, 'source');
  const base = baseTree();
  delete base['AGENTS.md'];
  const installed = repository({base});
  const installation = {manifest: {files: [{path: 'src/handler.js'}, {path: 'README.md'}]}, comment_id: 9};
  const result = collectLocal({...installed, request: 'Install.', technical: {}, installation});
  assert.equal(result.snapshot.sources['installation-authorization'].path, `commits/${state.head}/comments/9`);
  assert.equal(result.snapshot.sources[`${state.head}:src/handler.js`].authority, 'untrusted');
  assert.equal(result.snapshot.sources[`${state.head}:README.md`].authority, 'trusted');
  assert.equal(result.snapshot.sources[`${installed.base}:README.md`].authority, 'trusted');
  assert.ok(!Object.values(result.snapshot.sources).some(source => source.path === 'AGENTS.md'));
});

test('local collection replaces a changed lockfile with its derived summary and keeps the manifest as source', () => {
  const base = {...baseTree(), 'package.json': '{"name":"before"}\n', 'package-lock.json': lockfixture.npmBase()};
  const f = repository({base, head: revise(base, {'package.json': '{"name":"fictional"}\n', 'package-lock.json': lockfixture.npmHead()})});
  const {snapshot} = collectLocal({...f, request: 'Update dependencies.', technical: {}});
  const item = snapshot.files.find(file => file.path === 'package-lock.json');
  const [id, source] = Object.entries(snapshot.sources).find(([, candidate]) => candidate.kind === 'lockfile-summary');
  assert.deepEqual([item.lockfile, item.patch, item.head_source, item.base_source], [true, LOCKFILE_PATCH, id, id]);
  assert.equal(source.authority, 'derived'); assert.equal(source.ref, snapshot.head_sha);
  assert.equal(snapshot.files.find(file => file.path === 'package.json').head_source.endsWith(':package.json'), true);
});

test('local collection summarizes a removed and a renamed lockfile from their exact blob bytes', () => {
  const base = {...baseTree(), 'package-lock.json': lockfixture.npmBase(), 'uv.lock': lockfixture.uvBase(), 'go.sum': 'example.com/mod v1.0.0 h1:abc=\n'};
  const f = repository({base, head: revise(base, {'package-lock.json': lockfixture.npmHead(), 'uv.lock': null, 'tools/uv.lock': lockfixture.uvBase(), 'go.sum': null})});
  const {snapshot} = collectLocal({...f, request: 'Move lockfiles.', technical: {}});
  const summaries = Object.values(snapshot.sources).filter(source => source.kind === 'lockfile-summary').map(source => source.path).sort();
  assert.deepEqual(summaries, ['go.sum', 'package-lock.json', 'tools/uv.lock']);
  const removed = snapshot.files.find(file => file.path === 'go.sum');
  assert.deepEqual([removed.head_source, snapshot.sources[removed.base_source].ref], [undefined, f.base]);
  assert.equal(snapshot.files.find(file => file.path === 'tools/uv.lock').status, 'renamed');
});

test('a lockfile that cannot be summarized keeps its raw evidence, and an unreadable one fails with the specific reason', () => {
  const f = repository({head: revise(baseTree(), {'Cargo.lock': 'version = 2\n'})});
  const {snapshot} = collectLocal({...f, request: 'a', technical: {}});
  assert.deepEqual(snapshot.lockfile_failures, [{path: 'Cargo.lock', reason: 'unsupported_version'}]);
  assert.equal(snapshot.files.find(file => file.path === 'Cargo.lock').lockfile, undefined);
  assert.equal(snapshot.sources[`${state.head}:Cargo.lock`].content, 'version = 2\n');
  const huge = repository({head: revise(baseTree(), {'yarn.lock': `# yarn lockfile v1\n${'#'.repeat(1100000)}\n`})});
  assert.throws(() => collectLocal({...huge, request: 'a', technical: {}}), error => error.lockfile?.reason === 'too_large');
  const invalid = repository({head: revise(baseTree(), {'yarn.lock': Buffer.from([0x23, 0xff, 0xfe, 0x0a])})});
  assert.deepEqual(collectLocal({...invalid, request: 'a', technical: {}}).snapshot.lockfile_failures, [{path: 'yarn.lock', reason: 'not_text'}]);
});

test('a lockfile failure followed by a raw read that cannot be used reports the lockfile reason', () => {
  const oversized = repository({head: revise(baseTree(), {'Cargo.lock': `version = 3\n${'#'.repeat(LARGE)}\n`})});
  assert.throws(() => collectLocal({...oversized, request: 'a', technical: {}}), error => error.lockfile?.reason === 'too_large');
  const binary = repository({head: revise(baseTree(), {'Cargo.lock': 'version = 3\n\0'})});
  assert.throws(() => collectLocal({...binary, request: 'a', technical: {}}), error => error.lockfile?.reason === 'not_text');
  const unrelated = repository({head: revise(baseTree(), {'Cargo.lock': 'version = 2\n'})});
  state.failures.push(rest => (rest[0] === 'diff' && rest.at(-1) === 'Cargo.lock' ? Object.assign(new Error('diff exploded'), {code: 'EIO'}) : null));
  assert.throws(() => collectLocal({...unrelated, request: 'a', technical: {}}), /diff exploded/);
});

test('a git failure while reading a lockfile blob is not mistaken for a lockfile problem', () => {
  const f = repository({base: {...baseTree(), 'go.sum': 'example.com/mod v1.0.0 h1:abc=\n'}, head: revise(baseTree(), {'go.sum': 'example.com/mod v1.0.1 h1:abc=\n'})});
  state.failures.push(rest => (rest[0] === 'show' && rest[1].endsWith(':go.sum') ? Object.assign(new Error('git exploded'), {code: 'EIO'}) : null));
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), /git exploded/);
});

test('an added file is compacted only when its patch rebuilds from the head text', () => {
  let f = repository();
  let {snapshot} = collectLocal({...f, request: 'a', technical: {}});
  assert.equal(snapshot.files.find(file => file.path === 'src/new.js').patch_body, 'head_source');
  f = repository();
  state.odd.add('src/new.js');
  ({snapshot} = collectLocal({...f, request: 'a', technical: {}}));
  assert.equal(snapshot.files.find(file => file.path === 'src/new.js').patch_body, undefined);
  f = repository({head: revise(baseTree(), {'src/empty.js': ''})});
  ({snapshot} = collectLocal({...f, request: 'a', technical: {}}));
  assert.equal(snapshot.files.find(file => file.path === 'src/empty.js').patch_body, undefined);
});

test('a changed file over the read buffer or a binary changed file fails closed, and a requested one is omitted with its reason', async () => {
  const large = repository({head: revise(baseTree(), {'src/huge.bin': 'x'.repeat(LARGE)})});
  assert.throws(() => collectLocal({...large, request: 'a', technical: {}}), error => error.code === 'ENOBUFS');
  const binary = repository({head: revise(baseTree(), {'src/bin.dat': 'a\0b'})});
  assert.throws(() => collectLocal({...binary, request: 'a', technical: {}}), /Binary or oversized/);
  const base = {...baseTree(), 'vendor.js': 'x'.repeat(300001), 'vendor.bin': 'a\0b', 'vendor.big': 'x'.repeat(LARGE)};
  const f = repository({base});
  const {snapshot, addSources} = collectLocal({...f, request: 'Reject missing input.', technical: {}});
  await addSources(['vendor.js', 'vendor.bin', 'vendor.big', 'test/handler.test.js']);
  assert.deepEqual(snapshot.omitted_sources, [{path: 'vendor.js', reason: UNAVAILABLE}, {path: 'vendor.bin', reason: UNAVAILABLE}, {path: 'vendor.big', reason: UNAVAILABLE}]);
  assert.ok(snapshot.sources[`${state.head}:test/handler.test.js`]);
  await assert.rejects(addSources(['../outside']), /Unsafe local evidence path/);
});

test('a requested source that would take the evidence past its budget is omitted, and a source already held is not counted twice', async () => {
  const big = 'x'.repeat(299900);
  const base = {...baseTree(), 'vendor.txt': big};
  const f = repository({base, head: revise(base, {'src/a.txt': big, 'src/b.txt': big})});
  const {snapshot, addSources} = collectLocal({...f, request: 'a', technical: {}});
  await addSources(['src/a.txt']);
  assert.equal(snapshot.omitted_sources, undefined);
  await addSources(['vendor.txt']);
  assert.deepEqual(snapshot.omitted_sources.map(item => item.path), ['vendor.txt']);
  assert.ok(!Object.values(snapshot.sources).some(source => source.path === 'vendor.txt'));
});

test('an unbounded collection keeps files and patches of any size, and the default collection still refuses them', async () => {
  const big = `${'x'.repeat(2100000)}\n`;
  const f = repository({head: revise(baseTree(), {'src/huge.js': big})});
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), error => error.code === 'ENOBUFS' || /oversized/.test(error.message));
  const {snapshot, addSources} = collectLocal({...f, request: 'Large.', technical: {}, unbounded: true});
  assert.equal(snapshot.sources[snapshot.files.find(file => file.path === 'src/huge.js').head_source].content, big);
  assert.ok(JSON.stringify(snapshot).length > 900000, 'the combined snapshot is not capped');
  await addSources(['README.md']);
  const binary = repository({head: revise(baseTree(), {'src/bin.dat': 'a\0b'})});
  assert.throws(() => collectLocal({...binary, request: 'a', technical: {}, unbounded: true}), /Binary or oversized/);
});

test('a requested engine file is read from the reviewed engine, and an absent or unreadable one is handled by its reason', async () => {
  const f = repository();
  engine.files.set('.clouseau-ci/src/config.cjs', 'engine config');
  engine.errors.set('.clouseau-ci/src/denied.cjs', Object.assign(new Error('EACCES: permission denied'), {code: 'EACCES'}));
  const {snapshot, addSources} = collectLocal({...f, request: 'Inspect.', technical: {fixture_only: true}, reviewerSha: ENGINE});
  await addSources(['.clouseau-ci/src/config.cjs', '.clouseau-ci/src/absent.cjs']);
  const source = snapshot.sources[`engine:${ENGINE}:src/config.cjs`];
  assert.deepEqual([source.content, source.authority, source.kind, source.path, source.ref], ['engine config', 'untrusted', 'source', '.clouseau-ci/src/config.cjs', ENGINE]);
  assert.deepEqual(snapshot.omitted_sources, [{path: '.clouseau-ci/src/absent.cjs', reason: 'not found at the engine revision'}]);
  await assert.rejects(addSources(['.clouseau-ci/src/denied.cjs']), /EACCES/);
  assert.equal(engine.reads[0].root, path.join(__dirname, '..'), 'the engine root defaults to this checkout');
});

test('engine seeds the revision lacks are skipped, those kept within the budget stay, and those beyond it are omitted', () => {
  const f = repository();
  engine.seeds = ['.clouseau-ci/src/absent.cjs', '.clouseau-ci/src/config.cjs'];
  engine.files.set('.clouseau-ci/src/config.cjs', 'seed config');
  const kept = collectLocal({...f, request: 'a', technical: {}, reviewerSha: ENGINE});
  assert.equal(kept.snapshot.omitted_sources, undefined);
  assert.equal(kept.snapshot.sources[`engine:${ENGINE}:src/config.cjs`].content, 'seed config');
  engine.seeds = ['.clouseau-ci/src/denied.cjs'];
  engine.errors.set('.clouseau-ci/src/denied.cjs', Object.assign(new Error('EACCES: permission denied'), {code: 'EACCES'}));
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}, reviewerSha: ENGINE}), /EACCES/);
  const big = 'x'.repeat(260000);
  const crowded = repository({head: revise(baseTree(), {'src/a.txt': big, 'src/b.txt': big, 'src/c.txt': big})});
  engine.seeds = ['.clouseau-ci/src/config.cjs', '.clouseau-ci/action.yml'];
  engine.files.set('.clouseau-ci/src/config.cjs', 'seed config');
  engine.files.set('.clouseau-ci/action.yml', 'seed action');
  const omitted = collectLocal({...crowded, request: 'a', technical: {}, reviewerSha: ENGINE});
  assert.deepEqual(omitted.snapshot.omitted_sources.map(item => item.path), ['.clouseau-ci/src/config.cjs', '.clouseau-ci/action.yml']);
  const unbounded = collectLocal({...crowded, request: 'a', technical: {}, reviewerSha: ENGINE, unbounded: true});
  assert.equal(unbounded.snapshot.omitted_sources, undefined);
});

test('a requested engine file the reviewed revision holds absent is recorded as omitted, not read from another revision', async () => {
  const f = repository();
  const {snapshot, addSources} = collectLocal({...f, request: 'Inspect.', technical: {}, reviewerSha: ENGINE});
  await addSources(['.clouseau-ci/src/new-later.cjs']);
  assert.deepEqual(snapshot.omitted_sources, [{path: '.clouseau-ci/src/new-later.cjs', reason: 'not found at the engine revision'}]);
});

test('a lockfile whose bytes cannot be read within the limit fails closed for the raw file too', () => {
  const f = repository({head: revise(baseTree(), {'Cargo.lock': `version = 3\n${'#'.repeat(LARGE)}\n`})});
  assert.throws(() => collectLocal({...f, request: 'a', technical: {}}), error => error.lockfile?.reason === 'too_large');
});

// ---- Mocked branches of the remaining helpers.

test('readLocalConfig accepts the opt-in review settings only in their named forms', () => {
  for (const value of [{...timed, review_reuse: 'outcome'}, {...timed, review_history: 'pull_request'}]) assert.equal(readLocalConfig(value), value);
  assert.throws(() => readLocalConfig({...timed, review_reuse: true}), /review_reuse must be "outcome"/);
  assert.throws(() => readLocalConfig({...timed, review_history: 'other'}), /review_history must be "pull_request"/);
});

test('readLocalConfig refuses malformed recipes and paths before any command runs', () => {
  for (const value of [{...timed, version: 3}, {...timed, base_branch: 'main; rm'}, {...timed, readme: '/README.md'}, {...timed, repository_policy: '../AGENTS.md'},
    {...timed, verification: 'npm test'}, {...timed, verification: []}, {...timed, verification: ['npm test']}, {...timed, verification: [[]]},
    {...timed, verification: [['npm', 1]]}, {...timed, verification: [['npm', '']]}, {...timed, coverage: null}]) {
    assert.throws(() => readLocalConfig(value), /Invalid local-only/, JSON.stringify(value.verification));
  }
});
