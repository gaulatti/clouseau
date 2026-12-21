'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const temporary = require('./temp-dirs.cjs');
let execute;
const original = cp.execFileSync;
cp.execFileSync = (...args) => execute(...args);
delete require.cache[require.resolve('./wiki-git.cjs')];
let api;
try {api = require('./wiki-git.cjs');} finally {cp.execFileSync = original;}
const config = {version: 1, source_paths: ['README.md', 'src/'], deployment_workflow: 'deploy.yml', deployment_job: 'deploy', wiki_branch: 'master'};
const context = {repo: {owner: 'o', repo: 'r'}, sha: 'a'.repeat(40), runId: 1};
const base = 'b'.repeat(40);
function world(t, extra = {}) {
  const state = {sourceFiles: ['README.md', 'src/a.js', 'ignored'], wikiFiles: ['Home.md', 'AGENTS.md'], content: '# Guide\n', previous: null, calls: [], ...extra};
  execute = (_name, args, options) => {
    const [_, directory, op, ...rest] = args;
    state.calls.push({directory, op, rest, options});
    if (state.fail === op) throw new Error('failed');
    if (op === 'status') return state.dirty ? 'M Home.md' : '';
    if (op === 'rev-parse') return rest[0] === 'FETCH_HEAD' ? state.fetched ?? base : directory === '/source' ? state.revision ?? context.sha : base;
    if (op === 'ls-tree') return (directory === '/source' ? state.sourceFiles : state.wikiFiles).join('\0');
    if (op === 'show') return rest[0].endsWith(':.clouseau-deployment.json') ? JSON.stringify(state.previous) : state.content;
    return 'c'.repeat(40);
  };
  const github = {rest: {actions: {getWorkflowRun: async () => ({data: {head_sha: context.sha, head_branch: 'main', path: '.github/workflows/deploy.yml', ...state.run}}), listJobsForWorkflowRun() {}}},
    paginate: async () => state.jobs ?? [{name: 'deploy', status: 'completed', conclusion: 'success'}]};
  t.mock.method(temporary, 'create', () => '/virtual/index');
  t.mock.method(temporary, 'dispose', () => {});
  const options = {github, context, config, sourceDirectory: '/source', wikiDirectory: '/wiki'};
  const snapshot = () => api.snapshot({...options, repository: 'o/r', revision: context.sha, runId: 1});
  return {state, options, snapshot};
}
test('wiki snapshots reject unsafe or inconsistent mocked Git data', t => {
  const {state, snapshot} = world(t);
  assert.equal(snapshot().previous, null);
  assert.deepEqual(Object.keys(snapshot().source), ['README.md', 'src/a.js']);
  state.fail = 'rev-parse'; assert.throws(snapshot, /Wiki Git operation failed/); state.fail = null;
  state.revision = base; assert.throws(snapshot, /Source checkout/); state.revision = context.sha;
  state.dirty = true; assert.throws(snapshot, /not clean/); state.dirty = false;
  state.sourceFiles = []; assert.throws(snapshot, /snapshot size/);
  state.sourceFiles = ['README.md']; state.content = '\0'; assert.throws(snapshot, /must be text/); state.content = '# Guide\n';
  state.wikiFiles = ['nested/Page.md']; assert.throws(snapshot, /flat Markdown/);
  state.wikiFiles = ['Home.md', '.clouseau-deployment.json'];
  state.previous = {version: 2}; assert.throws(snapshot, /Invalid wiki deployment/);
  state.previous = {version: 1, source_sha: base, repository: 'o/r', deployment_run_id: 1};
  assert.equal(snapshot().previous.source_sha, base);
});
test('wiki publishing checks deployment, concurrency, idempotence and atomic Git operations with mocked dependencies', async t => {
  const {state, options, snapshot} = world(t);
  const bundle = () => ({version: 1, ...snapshot().identity, updates: [{path: 'Home.md', content: '# Updated\n'}]});
  state.run = {head_branch: 'feature'}; await assert.rejects(api.verifyDeployment(options), /expected main/); state.run = {};
  state.jobs = []; await assert.rejects(api.verifyDeployment(options), /successful deployment/); delete state.jobs;
  state.fetched = context.sha; await assert.rejects(api.publishWiki({...options, bundle: bundle()}), /Wiki changed/); delete state.fetched;
  const result = await api.publishWiki({...options, bundle: bundle()});
  assert.equal(result.changedPages, 1); assert.ok(state.calls.some(call => call.op === 'push'));
  state.content = '# Updated\n'; assert.equal((await api.publishWiki({...options, bundle: bundle()})).changedPages, 0);
  state.previous = {version: 1, source_sha: context.sha, repository: 'o/r', deployment_run_id: 1}; state.wikiFiles.push('.clouseau-deployment.json');
  assert.equal((await api.publishWiki({...options, bundle: bundle()})).alreadyDocumented, true);
  assert.deepEqual((await api.prepareWiki(options)).updates, []);
});

test('wiki preparation forwards only mocked model completions and rejects sensitive selected paths', async t => {
  const {state, options, snapshot} = world(t);
  await assert.rejects(api.prepareWiki({...options, draft: true, complete: async () => ({failure: true})}), /completion failed/);
  state.sourceFiles = ['src/.env.example']; assert.ok(snapshot().source['src/.env.example']);
  state.sourceFiles = ['src/.env.secret']; assert.throws(snapshot, /sensitive/);
});
