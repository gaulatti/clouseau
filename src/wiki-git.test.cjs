'use strict';
// Unit tests for wiki-git.cjs with Git, the GitHub client, the wiki contract and temporary directories mocked.
// The end-to-end cases against real Git repositories live in wiki-git.int.spec.cjs, which the CI unit gate does not run.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const contract = require('./wiki.cjs');
const temporaryDirectories = require('./temp-dirs.cjs');
const {snapshot, verifyDeployment, prepareWiki, publishWiki} = require('./wiki-git.cjs');

const REVISION = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const COMMIT = 'c'.repeat(40);
const META = '.clouseau-deployment.json';
const config = {version: 1, source_paths: ['README.md', 'src/', '.env.example'], deployment_workflow: 'deploy.yml', deployment_job: 'deploy', wiki_branch: 'master'};
const context = {repo: {owner: 'example', repo: 'upload'}, sha: REVISION, runId: 12};
const receipt = (overrides = {}) => JSON.stringify({version: 1, repository: 'example/upload', source_sha: 'd'.repeat(40), deployment_run_id: 3, ...overrides});

// An in-memory pair of checkouts answering exactly the Git commands wiki-git.cjs issues.
function fakeGit(t, overrides = {}) {
  const state = {
    source: {head: REVISION, files: {'README.md': '# Upload\n', 'src/app.rs': 'fn accept() {}\n', '.env.example': 'PORT=8080\n', 'unselected.txt': 'x'}},
    wiki: {head: BASE, status: '', files: {'Home.md': '[Guide](Guide)\n', 'Guide.md': 'Original guide.\n', 'AGENTS.md': 'excluded\n', 'notes.txt': 'n'}},
    fetchHead: BASE, fail: null, calls: [], ...overrides};
  t.mock.method(cp, 'execFileSync', (program, [flag, directory, ...args], options) => {
    assert.equal(program, 'git');
    assert.equal(flag, '-C');
    state.calls.push({directory, args, options});
    if (args[0] === state.fail) throw new Error('git failed');
    const side = directory === '/source' ? state.source : state.wiki;
    switch (args[0]) {
      case 'rev-parse': return args[1] === 'FETCH_HEAD' ? `${state.fetchHead}\n` : `${side.head}\n`;
      case 'status': return side.status;
      case 'ls-tree': return Object.keys(side.files).map(name => `${name}\0`).join('');
      case 'show': return side.files[args[1].slice(args[1].indexOf(':') + 1)];
      case 'hash-object': return `blob-${options.input.length}\n`;
      case 'write-tree': return 'tree\n';
      case 'commit-tree': return `${COMMIT}\n`;
      default: return '';
    }
  });
  return state;
}

const directories = {sourceDirectory: '/source', wikiDirectory: '/wiki', config, repository: 'example/upload', revision: REVISION, runId: 12};

function github({run = {head_sha: REVISION, head_branch: 'main', path: '.github/workflows/deploy.yml'},
  jobs = [{name: 'deploy', status: 'completed', conclusion: 'success'}]} = {}) {
  return {rest: {actions: {getWorkflowRun: async () => ({data: run}), listJobsForWorkflowRun: 'list'}}, paginate: async () => jobs};
}

test('snapshot selects configured text sources and flat wiki pages, excluding instructions and secrets', t => {
  const state = fakeGit(t);
  const current = snapshot(directories);
  assert.deepEqual(current.identity, {repository: 'example/upload', source_sha: REVISION, wiki_base_sha: BASE, deployment_run_id: 12});
  assert.deepEqual(Object.keys(current.source).sort(), ['.env.example', 'README.md', 'src/app.rs']);
  assert.deepEqual(Object.keys(current.wiki).sort(), ['Guide.md', 'Home.md']);
  assert.equal(current.previous, null);
  assert.ok(state.calls.every(call => call.options.env === process.env && call.options.encoding === 'utf8'));
});

test('snapshot reads a valid previous deployment receipt and rejects an invalid one', t => {
  const state = fakeGit(t);
  state.wiki.files[META] = receipt();
  assert.equal(snapshot(directories).previous.deployment_run_id, 3);
  for (const bad of [receipt({version: 2}), receipt({source_sha: 'short'}), receipt({repository: 'other/repo'}),
    receipt({deployment_run_id: 0}), receipt({deployment_run_id: 1.5})]) {
    state.wiki.files[META] = bad;
    assert.throws(() => snapshot(directories), /Invalid wiki deployment receipt/);
  }
});

test('snapshot refuses mismatched, dirty, empty, sensitive, binary and nested inputs', t => {
  const state = fakeGit(t);
  state.source.head = 'e'.repeat(40);
  assert.throws(() => snapshot(directories), /Source checkout does not match the deployment revision/);
  state.source.head = REVISION;
  state.wiki.status = ' M Home.md\n';
  assert.throws(() => snapshot(directories), /Wiki checkout is not clean/);
  state.wiki.status = '';
  assert.throws(() => snapshot({...directories, config: {...config, source_paths: ['missing.md']}}), /Invalid source snapshot size/);
  for (const name of ['src/AGENTS.md', 'src/.agents/rules.md', 'src/.git/config', 'src/.env.local']) {
    state.source.files = {[name]: 'secret'};
    assert.throws(() => snapshot(directories), /Refusing sensitive or instruction source paths/, name);
  }
  state.source.files = {'src/image.bin': 'a\0b'};
  assert.throws(() => snapshot(directories), /Documentation sources must be text/);
  state.source.files = {'README.md': '# Upload\n'};
  state.wiki.files = {'nested/Page.md': 'page'};
  assert.throws(() => snapshot(directories), /Only flat Markdown wiki pages are supported/);
  state.fail = 'ls-tree';
  assert.throws(() => snapshot(directories), /^Error: Wiki Git operation failed: ls-tree$/);
  assert.throws(() => snapshot({...directories, config: {...config, extra: true}}), /Invalid wiki configuration/);
});

test('verifyDeployment requires the expected successful main deployment run', async () => {
  await verifyDeployment({github: github(), context, config});
  for (const run of [{head_sha: BASE, head_branch: 'main', path: '.github/workflows/deploy.yml'},
    {head_sha: REVISION, head_branch: 'feature', path: '.github/workflows/deploy.yml'},
    {head_sha: REVISION, head_branch: 'main', path: '.github/workflows/other.yml'}]) {
    await assert.rejects(verifyDeployment({github: github({run}), context, config}), /expected main deployment workflow/);
  }
  for (const jobs of [[], [{name: 'deploy', status: 'in_progress', conclusion: null}], [{name: 'deploy', status: 'completed', conclusion: 'failure'}],
    [{name: 'deploy', status: 'completed', conclusion: 'success'}, {name: 'deploy', status: 'completed', conclusion: 'success'}]]) {
    await assert.rejects(verifyDeployment({github: github({jobs}), context, config}), /completed successful deployment job/);
  }
});

test('prepareWiki plans from the snapshot, skipping the deployment check only for drafts', async t => {
  const state = fakeGit(t);
  const planned = [];
  t.mock.method(contract, 'planWiki', async input => {planned.push(input); return {plan: true};});
  const complete = () => {};
  assert.deepEqual(await prepareWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki', complete}), {plan: true});
  assert.equal(planned[0].complete, complete);
  assert.equal(planned[0].identity.source_sha, REVISION);
  const refused = github({jobs: []});
  await assert.rejects(prepareWiki({github: refused, context, config, sourceDirectory: '/source', wikiDirectory: '/wiki'}), /deployment job/);
  assert.deepEqual(await prepareWiki({github: refused, context, config, sourceDirectory: '/source', wikiDirectory: '/wiki', draft: true}), {plan: true});
  state.wiki.files[META] = receipt();
  assert.deepEqual(await prepareWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki'}), {plan: true});
  assert.equal(planned.length, 3);
});

test('prepareWiki returns an empty validated bundle when the wiki already documents this revision', async t => {
  const state = fakeGit(t);
  state.wiki.files[META] = receipt({source_sha: REVISION});
  t.mock.method(contract, 'planWiki', async () => assert.fail('must not plan'));
  t.mock.method(contract, 'validateBundle', (bundle, identity, wiki) => ({bundle, identity, pages: Object.keys(wiki)}));
  const result = await prepareWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki'});
  assert.deepEqual(result.bundle, {version: 1, ...result.identity, updates: []});
  assert.deepEqual(result.pages.sort(), ['Guide.md', 'Home.md']);
});

test('publishWiki commits only changed pages plus the receipt in one push from a temporary index', async t => {
  const state = fakeGit(t);
  const validated = [];
  t.mock.method(contract, 'validateBundle', (...args) => validated.push(args));
  t.mock.method(temporaryDirectories, 'create', () => '/tmp/clouseau-wiki-index-x');
  const disposed = [];
  t.mock.method(temporaryDirectories, 'dispose', directory => disposed.push(directory));
  const bundle = {wiki_base_sha: BASE, updates: [{path: 'Guide.md', content: 'New guide.\n'}, {path: 'Home.md', content: '[Guide](Guide)\n'}]};
  const result = await publishWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki', bundle});
  assert.deepEqual(result, {commit: COMMIT, changedPages: 1, alreadyDocumented: false});
  assert.equal(validated.length, 1);
  assert.deepEqual(disposed, ['/tmp/clouseau-wiki-index-x']);
  const indexed = state.calls.filter(call => call.args[0] === 'update-index').map(call => call.args.at(-1));
  assert.deepEqual(indexed, ['Guide.md', META]);
  const written = state.calls.filter(call => call.args[0] === 'hash-object').map(call => call.options.input);
  assert.deepEqual(JSON.parse(written[1]), {version: 1, repository: 'example/upload', source_sha: REVISION, deployment_run_id: 12});
  const commit = state.calls.find(call => call.args[0] === 'commit-tree');
  assert.deepEqual(commit.args, ['commit-tree', 'tree', '-p', BASE]);
  assert.equal(commit.options.input, `docs: update wiki for ${REVISION.slice(0, 12)}\n`);
  assert.equal(commit.options.env.GIT_INDEX_FILE, '/tmp/clouseau-wiki-index-x/index');
  assert.equal(commit.options.env.GIT_AUTHOR_NAME, 'github-actions[bot]');
  const push = state.calls.find(call => call.args[0] === 'push');
  assert.deepEqual(push.args, ['push', 'origin', `${COMMIT}:refs/heads/master`]);
});

test('publishWiki disposes the temporary index when a Git step fails', async t => {
  const state = fakeGit(t, {fail: 'push'});
  t.mock.method(contract, 'validateBundle', () => {});
  t.mock.method(temporaryDirectories, 'create', () => '/tmp/clouseau-wiki-index-y');
  const disposed = [];
  t.mock.method(temporaryDirectories, 'dispose', directory => disposed.push(directory));
  await assert.rejects(publishWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki',
    bundle: {wiki_base_sha: BASE, updates: []}}), /Wiki Git operation failed: push/);
  assert.deepEqual(disposed, ['/tmp/clouseau-wiki-index-y']);
  assert.ok(state.calls.some(call => call.args[0] === 'commit-tree'));
});

test('publishWiki refuses a moved wiki and reports an already documented revision without writing', async t => {
  const state = fakeGit(t);
  t.mock.method(contract, 'validateBundle', () => {});
  t.mock.method(temporaryDirectories, 'create', () => assert.fail('must not create an index'));
  const bundle = {wiki_base_sha: BASE, updates: []};
  state.fetchHead = 'f'.repeat(40);
  await assert.rejects(publishWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki', bundle}),
    /Wiki changed while documentation was generated/);
  state.fetchHead = BASE;
  state.wiki.files[META] = receipt({source_sha: REVISION});
  assert.deepEqual(await publishWiki({github: github(), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki', bundle}),
    {commit: BASE, changedPages: 0, alreadyDocumented: true});
  assert.ok(!state.calls.some(call => call.args[0] === 'push'));
  await assert.rejects(publishWiki({github: github({jobs: []}), context, config, sourceDirectory: '/source', wikiDirectory: '/wiki', bundle}),
    /deployment job/);
});
