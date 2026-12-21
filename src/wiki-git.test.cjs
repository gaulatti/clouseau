'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const temporaryDirectories = require('./temp-dirs.cjs');
const wiki = require('./wiki.cjs');

const revision = 'a'.repeat(40), base = 'b'.repeat(40);
const config = {version: 1, source_paths: ['README.md', 'src/', '.env.example'], deployment_workflow: 'deploy.yml', deployment_job: 'deploy', wiki_branch: 'master'};
const identity = {repository: 'example/upload', source_sha: revision, wiki_base_sha: base, deployment_run_id: 12};

// Git, GitHub, temporary directories and wiki planning are all mocked. Actual repository,
// publication and symlink checks are preserved in wiki-git.int.spec.cjs.
function fixture(t) {
  const calls = [], disposed = [], created = [], validated = [], planned = [];
  const state = {
    source: {'README.md': '# Upload\n', 'src/app.rs': 'fn accept() {}\n', '.env.example': 'PORT=8080\n', 'unselected.txt': 'ignored'},
    pages: {'Home.md': '[Guide](Guide)\n', 'Guide.md': 'Original guide.\n', 'AGENTS.md': 'excluded'},
    head: revision, status: '', fetched: base, fail: null,
    run: {head_sha: revision, head_branch: 'main', path: '.github/workflows/deploy.yml'},
    jobs: [{name: 'deploy', status: 'completed', conclusion: 'success'}]
  };
  t.mock.method(cp, 'execFileSync', (program, argv, options) => {
    assert.equal(program, 'git');
    assert.equal(argv[0], '-C');
    assert.equal(options.encoding, 'utf8');
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe']);
    const [directory, command, ...args] = argv.slice(1);
    calls.push({directory, command, args, ...options});
    if (command === state.fail) throw new Error('mock git failure');
    const files = directory === '/source' ? state.source : state.pages;
    if (command === 'rev-parse') return args[0] === 'FETCH_HEAD' ? state.fetched : directory === '/source' ? state.head : base;
    if (command === 'status') return state.status;
    if (command === 'ls-tree') return Object.keys(files).join('\0') + '\0';
    if (command === 'show') return files[args[0].slice(args[0].indexOf(':') + 1)];
    if (command === 'hash-object') return 'blob\n';
    if (command === 'write-tree') return 'tree\n';
    if (command === 'commit-tree') return 'commit\n';
    assert.ok(['fetch', 'read-tree', 'update-index', 'push'].includes(command), command);
    return '';
  });
  t.mock.method(temporaryDirectories, 'create', prefix => {created.push(prefix); return '/mock/index';});
  t.mock.method(temporaryDirectories, 'dispose', directory => disposed.push(directory));
  t.mock.method(wiki, 'validateConfig', value => {assert.equal(value, config);});
  t.mock.method(wiki, 'validateBundle', (bundle, id, pages) => {validated.push({bundle, identity: id, pages}); return bundle;});
  t.mock.method(wiki, 'planWiki', async options => {planned.push(options); return {planned: true};});
  const file = require.resolve('./wiki-git.cjs'), saved = require.cache[file];
  delete require.cache[file];
  const subject = require(file);
  t.after(() => {if (saved) require.cache[file] = saved; else delete require.cache[file];});
  const context = {repo: {owner: 'example', repo: 'upload'}, sha: revision, runId: 12};
  const apiCalls = [];
  const listJobsForWorkflowRun = () => assert.fail('pagination must use the API mock');
  const github = {rest: {actions: {
    getWorkflowRun: async args => {apiCalls.push(args); return {data: state.run};}, listJobsForWorkflowRun
  }}, paginate: async (method, args) => {
    assert.equal(method, listJobsForWorkflowRun);
    assert.deepEqual(args, {...context.repo, run_id: 12, filter: 'latest', per_page: 100});
    return state.jobs;
  }};
  const options = {sourceDirectory: '/source', wikiDirectory: '/wiki', config, repository: 'example/upload', revision, runId: 12};
  const input = {github, context, config, sourceDirectory: '/source', wikiDirectory: '/wiki'};
  const bundle = {version: 1, ...identity, updates: []};
  return {subject, state, calls, disposed, created, validated, planned, apiCalls, options, input, bundle};
}

test('snapshot selects exact and prefix paths and excludes sensitive wiki instructions and non-Markdown', t => {
  const f = fixture(t);
  Object.assign(f.state.pages, {'image.png': 'binary', '.env.md': 'secret', '.env.example': 'example', '.git/secret.md': 'secret'});
  const result = f.subject.snapshot(f.options);
  assert.deepEqual(result, {identity, source: {'README.md': '# Upload\n', 'src/app.rs': 'fn accept() {}\n', '.env.example': 'PORT=8080\n'},
    wiki: {'Home.md': '[Guide](Guide)\n', 'Guide.md': 'Original guide.\n'}, previous: null});
  assert.equal(f.calls.find(call => call.command === 'show').env, process.env);
});

test('snapshot fails closed on wrong revision, dirty wiki, empty/oversized, sensitive or binary source and failed Git', t => {
  const f = fixture(t), read = () => f.subject.snapshot(f.options);
  f.state.head = base; assert.throws(read, /deployment revision/); f.state.head = revision;
  f.state.status = ' M Guide.md'; assert.throws(read, /not clean/); f.state.status = '';
  f.state.source = {}; assert.throws(read, /snapshot size/);
  f.state.source = Object.fromEntries(Array.from({length: 301}, (_, i) => [`src/${i}`, 'x']));
  assert.throws(read, /snapshot size/);
  for (const name of ['src/.git/config', 'src/.agents/rules', 'src/AGENTS.md', 'src/.env', 'src/.env.local']) {
    f.state.source = {[name]: 'private'}; assert.throws(read, /sensitive/);
  }
  f.state.source = {'src/binary': 'a\0b'}; assert.throws(read, /must be text/);
  f.state.fail = 'rev-parse'; assert.throws(read, /Wiki Git operation failed: rev-parse/);
});

test('snapshot rejects nested wiki pages and invalid receipts and accepts valid previous deployment', t => {
  const f = fixture(t), read = () => f.subject.snapshot(f.options);
  f.state.pages['folder/Nested.md'] = 'nested'; assert.throws(read, /flat Markdown/); delete f.state.pages['folder/Nested.md'];
  for (const value of [{version: 2}, {version: 1, source_sha: 'bad'},
    {version: 1, source_sha: revision, repository: 'wrong/repo'},
    {version: 1, source_sha: revision, repository: 'example/upload', deployment_run_id: 1.5},
    {version: 1, source_sha: revision, repository: 'example/upload', deployment_run_id: 0}]) {
    f.state.pages['.clouseau-deployment.json'] = JSON.stringify(value); assert.throws(read, /receipt/);
  }
  f.state.pages['.clouseau-deployment.json'] = 'not JSON'; assert.throws(read, SyntaxError);
  const receipt = {version: 1, repository: 'example/upload', source_sha: revision, deployment_run_id: 12};
  f.state.pages['.clouseau-deployment.json'] = JSON.stringify(receipt);
  assert.deepEqual(read().previous, receipt);
});

test('only the exact successful main workflow and single completed deployment job permit publication', async t => {
  const f = fixture(t), check = () => f.subject.verifyDeployment(f.input);
  await check();
  assert.deepEqual(f.apiCalls, [{owner: 'example', repo: 'upload', run_id: 12}]);
  for (const change of [{head_sha: base}, {head_branch: 'feature'}, {path: '.github/workflows/other.yml'}]) {
    const original = f.state.run; f.state.run = {...original, ...change};
    await assert.rejects(check(), /expected main/); f.state.run = original;
  }
  const job = f.state.jobs[0];
  for (const jobs of [[], [{...job, name: 'other'}], [job, job], [{...job, status: 'in_progress'}], [{...job, conclusion: 'failure'}]]) {
    f.state.jobs = jobs; await assert.rejects(check(), /successful deployment/);
  }
});

test('prepare verifies deployment, forwards planning callbacks, supports explicit drafts and skips repeated revisions', async t => {
  const f = fixture(t);
  const complete = () => {}, report = () => {}, diagnostic = () => {};
  assert.deepEqual(await f.subject.prepareWiki({...f.input, complete, report, diagnostic}), {planned: true});
  assert.equal(f.planned[0].complete, complete); assert.equal(f.planned[0].report, report); assert.equal(f.planned[0].diagnostic, diagnostic);
  assert.deepEqual(f.planned[0].identity, identity);
  f.state.jobs = [];
  await assert.rejects(f.subject.prepareWiki(f.input), /successful deployment/);
  const apiCount = f.apiCalls.length;
  assert.deepEqual(await f.subject.prepareWiki({...f.input, draft: true}), {planned: true});
  f.state.pages['.clouseau-deployment.json'] = JSON.stringify({version: 1, repository: 'example/upload', source_sha: base, deployment_run_id: 11});
  await f.subject.prepareWiki({...f.input, draft: true});
  f.state.pages['.clouseau-deployment.json'] = JSON.stringify({version: 1, repository: 'example/upload', source_sha: revision, deployment_run_id: 11});
  assert.deepEqual(await f.subject.prepareWiki({...f.input, draft: true}), f.bundle);
  assert.equal(f.planned.length, 3); assert.equal(f.apiCalls.length, apiCount);
  assert.deepEqual(f.validated.at(-1).identity, identity);
});

test('publish builds a private index, filters unchanged pages and pushes one atomic commit with a receipt', async t => {
  const f = fixture(t);
  f.bundle.updates = [{path: 'Guide.md', content: f.state.pages['Guide.md']}, {path: 'New.md', content: 'New guide.\n'}];
  assert.deepEqual(await f.subject.publishWiki({...f.input, bundle: f.bundle}), {commit: 'commit', changedPages: 1, alreadyDocumented: false});
  assert.deepEqual(f.created, ['clouseau-wiki-index-']); assert.deepEqual(f.disposed, ['/mock/index']);
  assert.equal(f.validated[0].bundle, f.bundle);
  const writes = f.calls.filter(call => call.command === 'hash-object');
  assert.equal(writes.length, 2); assert.equal(writes[0].input, 'New guide.\n');
  assert.deepEqual(JSON.parse(writes[1].input), {version: 1, repository: 'example/upload', source_sha: revision, deployment_run_id: 12});
  const index = f.calls.filter(call => call.command === 'update-index');
  assert.deepEqual(index.map(call => call.args), [
    ['--add', '--cacheinfo', '100644', 'blob', 'New.md'],
    ['--add', '--cacheinfo', '100644', 'blob', '.clouseau-deployment.json']
  ]);
  for (const call of f.calls.filter(call => ['read-tree', 'hash-object', 'update-index', 'write-tree', 'commit-tree', 'push'].includes(call.command))) {
    assert.equal(call.env.GIT_INDEX_FILE, '/mock/index/index');
    assert.equal(call.env.GIT_AUTHOR_NAME, 'github-actions[bot]');
    assert.equal(call.env.GIT_COMMITTER_NAME, 'github-actions[bot]');
    assert.equal(call.env.GIT_AUTHOR_EMAIL, '41898282+github-actions[bot]@users.noreply.github.com');
    assert.equal(call.env.GIT_COMMITTER_EMAIL, call.env.GIT_AUTHOR_EMAIL);
  }
  assert.deepEqual(f.calls.find(call => call.command === 'read-tree').args, [base]);
  assert.deepEqual(f.calls.find(call => call.command === 'commit-tree').args, ['tree', '-p', base]);
  assert.equal(f.calls.find(call => call.command === 'commit-tree').input, `docs: update wiki for ${revision.slice(0, 12)}\n`);
  assert.deepEqual(f.calls.at(-1).args, ['origin', 'commit:refs/heads/master']);
});

test('publish revalidates previous receipts, is idempotent and refuses a concurrent wiki edit before writing', async t => {
  const f = fixture(t);
  f.state.fetched = 'c'.repeat(40);
  await assert.rejects(f.subject.publishWiki({...f.input, bundle: f.bundle}), /Wiki changed/);
  assert.deepEqual(f.created, []);
  f.state.fetched = base;
  f.state.pages['.clouseau-deployment.json'] = JSON.stringify({version: 1, repository: 'example/upload', source_sha: revision, deployment_run_id: 11});
  assert.deepEqual(await f.subject.publishWiki({...f.input, bundle: f.bundle}), {commit: base, changedPages: 0, alreadyDocumented: true});
  assert.equal(f.validated.length, 1); assert.deepEqual(f.created, []);
});

test('unchanged snapshots still publish an audit receipt and a rejected push always disposes the index', async t => {
  const f = fixture(t);
  assert.equal((await f.subject.publishWiki({...f.input, bundle: f.bundle})).changedPages, 0);
  assert.equal(f.calls.filter(call => call.command === 'hash-object').length, 1);
  f.state.fail = 'push';
  await assert.rejects(f.subject.publishWiki({...f.input, bundle: f.bundle}), /Git operation failed: push/);
  assert.deepEqual(f.disposed, ['/mock/index', '/mock/index']);
});
