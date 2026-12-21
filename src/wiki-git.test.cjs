'use strict';
// Mocked unit tests for wiki-git.cjs. Git is faked in memory by replacing child_process.execFileSync and the sibling
// wiki.cjs exports, and the temporary index directory is mocked. wiki-git.cjs binds those functions when it loads, and
// test/load-sources.mjs has already loaded it, so this file drops it from the require cache and loads it again after the
// fakes are installed. No real Git, filesystem, network or GitHub call happens here. The real-Git contract lives in
// wiki-git.int.spec.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const temporaryDirectories = require('./temp-dirs.cjs');
const wikiModule = require('./wiki.cjs');

// Validation and planning are other modules' contracts, so their exports are replaced for every test in this file.
const hooks = {validateConfig() {}, validateBundle: bundle => bundle, planWiki: async () => ({planned: true})};
Object.assign(wikiModule, {
  validateConfig: (...args) => hooks.validateConfig(...args),
  validateBundle: (...args) => hooks.validateBundle(...args),
  planWiki: (...args) => hooks.planWiki(...args),
});

// The git dispatcher is installed once; each test sets the in-memory repository it answers from.
const active = {run: null};
cp.execFileSync = (...args) => active.run(...args);

delete require.cache[require.resolve('./wiki-git.cjs')];
const wiki = require('./wiki-git.cjs');

const SOURCE = '/virtual/source';
const WIKI = '/virtual/wiki';
const REPOSITORY = 'example/upload';
const META = '.clouseau-deployment.json';
const config = {version: 1, source_paths: ['README.md', 'src/', '.env.example'], deployment_workflow: 'deploy.yml', deployment_job: 'deploy', wiki_branch: 'master'};
const DEFAULT_SOURCE = {'README.md': '# Upload\n', 'src/app.rs': 'fn accept() {}\n', '.env.example': 'PORT=8080\n', 'unselected.txt': 'not evidence'};
const DEFAULT_WIKI = {'Home.md': '[Guide](Guide)\n', 'Guide.md': 'Original guide.\n', 'AGENTS.md': 'Fictional instructions.\n'};
const DEPLOYED_RUN = {head_branch: 'main', path: '.github/workflows/deploy.yml'};
const SUCCESS_JOB = {name: 'deploy', status: 'completed', conclusion: 'success'};

// An in-memory object store: commits, trees and blobs share one id space, and every id is a 40-digit hex string.
function world({sourceFiles = DEFAULT_SOURCE, wikiFiles = DEFAULT_WIKI, previous = null, failPush = false} = {}) {
  let sequence = 0;
  const objects = new Map();
  const put = value => {
    const id = (++sequence).toString(16).padStart(40, '0');
    objects.set(id, value);
    return id;
  };
  const sourceHead = put({files: {...sourceFiles}, parent: null});
  const wikiBase = put({files: {...wikiFiles, ...(previous ? {[META]: JSON.stringify(previous)} : {})}, parent: null});
  const state = {objects, put, sourceHead, wikiBase, failPush, source: {status: ''}, wiki: {status: ''},
    remote: {head: wikiBase}, fetchHead: null, indexes: new Map(), calls: []};
  const options = {sourceDirectory: SOURCE, wikiDirectory: WIKI, config, repository: REPOSITORY, revision: sourceHead, runId: 12};
  return {state, options, sourceHead, wikiBase};
}

// The git commands wiki-git.cjs issues, answered from the in-memory store. Anything else fails the test.
function gitFor(state) {
  const filesOf = revision => {
    const object = state.objects.get(revision);
    if (!object) throw new Error(`fatal: bad revision ${revision}`);
    return object.files;
  };
  return (file, args, options = {}) => {
    assert.equal(file, 'git');
    assert.equal(args[0], '-C');
    const [directory, command, ...rest] = args.slice(1);
    state.calls.push({directory, args: args.slice(2)});
    const repo = directory === SOURCE ? state.source : directory === WIKI ? state.wiki : null;
    if (!repo) throw new Error(`fatal: not a git repository: ${directory}`);
    const head = directory === SOURCE ? state.sourceHead : state.wikiBase;
    if (command === 'rev-parse') {
      if (rest[0] === 'HEAD') return `${head}\n`;
      if (rest[0] === 'FETCH_HEAD') return `${state.fetchHead}\n`;
      throw new Error(`unsupported rev-parse ${rest[0]}`);
    }
    if (command === 'status') return repo.status;
    if (command === 'ls-tree') return Object.keys(filesOf(rest[rest.length - 1])).join('\0');
    if (command === 'show') {
      const [revision, name] = rest[0].split(':');
      const files = filesOf(revision);
      if (!(name in files)) throw new Error(`fatal: path '${name}' does not exist`);
      return files[name];
    }
    if (command === 'fetch') {
      state.fetchHead = state.remote.head;
      return '';
    }
    if (command === 'read-tree') {
      state.indexes.set(options.env.GIT_INDEX_FILE, {...filesOf(rest[0])});
      return '';
    }
    if (command === 'hash-object') return state.put({blob: options.input});
    if (command === 'update-index') {
      const index = state.indexes.get(options.env.GIT_INDEX_FILE);
      const [, , , blob, name] = rest;
      index[name] = state.objects.get(blob).blob;
      return '';
    }
    if (command === 'write-tree') return state.put({files: {...state.indexes.get(options.env.GIT_INDEX_FILE)}});
    if (command === 'commit-tree') {
      const [tree, , parent] = rest;
      return state.put({files: filesOf(tree), parent, message: options.input});
    }
    if (command === 'push') {
      if (state.failPush) throw new Error('rejected by pre-receive hook');
      state.remote.head = rest[1].split(':')[0];
      return '';
    }
    throw new Error(`unsupported git ${command}`);
  };
}

// Installs the fake for one world. The dispatcher is reset when the test ends, so no state leaks between tests.
function useWorld(t, fixture) {
  active.run = gitFor(fixture.state);
  t.after(() => {active.run = null;});
  return fixture;
}

// The GitHub calls the deployment check makes, with the workflow run and job list each test chooses.
function github({run = DEPLOYED_RUN, jobs = [SUCCESS_JOB]} = {}) {
  const calls = {getWorkflowRun: [], listJobs: 0};
  const listJobsForWorkflowRun = () => {};
  return {
    calls,
    github: {
      rest: {actions: {getWorkflowRun: async args => {
        calls.getWorkflowRun.push(args);
        return {data: run};
      }, listJobsForWorkflowRun}},
      paginate: async (method, args) => {
        assert.equal(method, listJobsForWorkflowRun);
        assert.equal(args.filter, 'latest');
        calls.listJobs += 1;
        return jobs;
      },
    },
  };
}

const context = sha => ({repo: {owner: 'example', repo: 'upload'}, sha, runId: 12});
const deployedAt = sha => ({...DEPLOYED_RUN, head_sha: sha});

// Records a deployment receipt for the source revision as the wiki base already documents it.
function documented(f, sourceSha) {
  f.state.objects.get(f.wikiBase).files[META] = JSON.stringify({version: 1, source_sha: sourceSha, repository: REPOSITORY, deployment_run_id: 11});
}

test('snapshot selects configured source paths and excludes wiki agent instructions', t => {
  const f = useWorld(t, world());
  const result = wiki.snapshot(f.options);
  assert.deepEqual(Object.keys(result.source).sort(), ['.env.example', 'README.md', 'src/app.rs']);
  assert.equal(result.source['README.md'], '# Upload\n');
  assert.equal(result.wiki['AGENTS.md'], undefined);
  assert.equal(result.wiki['Guide.md'], 'Original guide.\n');
  assert.equal(result.previous, null);
  assert.deepEqual(result.identity, {repository: REPOSITORY, source_sha: f.sourceHead, wiki_base_sha: f.wikiBase, deployment_run_id: 12});
});

test('snapshot refuses a revision other than the deployment and a dirty wiki checkout', t => {
  const f = useWorld(t, world());
  assert.throws(() => wiki.snapshot({...f.options, revision: 'a'.repeat(40)}), /deployment revision/);
  f.state.wiki.status = '?? human edit\n';
  assert.throws(() => wiki.snapshot(f.options), /not clean/);
});

test('snapshot reports a failing Git command under a stable message without the raw error', t => {
  const f = useWorld(t, world());
  assert.throws(() => wiki.snapshot({...f.options, sourceDirectory: '/not/a/checkout'}), {message: 'Wiki Git operation failed: rev-parse'});
});

test('snapshot fails closed on an empty, oversized, sensitive or binary source selection', t => {
  const f = useWorld(t, world());
  assert.throws(() => wiki.snapshot({...f.options, config: {...config, source_paths: ['missing/']}}), /snapshot size/);
  const many = Object.fromEntries(Array.from({length: 301}, (_, index) => [`many/${index}`, 'x']));
  const large = useWorld(t, world({sourceFiles: many}));
  assert.throws(() => wiki.snapshot({...large.options, config: {...config, source_paths: ['many/']}}), /snapshot size/);
  for (const name of ['.env', 'AGENTS.md']) {
    const sensitive = useWorld(t, world({sourceFiles: {[name]: 'fictional private fixture'}}));
    assert.throws(() => wiki.snapshot({...sensitive.options, config: {...config, source_paths: [name]}}), /sensitive/);
  }
  const binary = useWorld(t, world({sourceFiles: {'src/binary': 'bytes\0here'}}));
  assert.throws(() => wiki.snapshot({...binary.options, config: {...config, source_paths: ['src/']}}), /must be text/);
});

test('wiki snapshot keeps flat Markdown pages and drops agent, environment and non-Markdown files', t => {
  const f = useWorld(t, world({wikiFiles: {...DEFAULT_WIKI, 'Notes.txt': 'not a page', '.agents/Rules.md': 'excluded', '.env.md': 'excluded'}}));
  const pages = wiki.snapshot(f.options).wiki;
  assert.equal(pages['Notes.txt'], undefined);
  assert.equal(pages['.agents/Rules.md'], undefined);
  assert.equal(pages['.env.md'], undefined);
  assert.equal(pages['Home.md'], '[Guide](Guide)\n');
  const nested = useWorld(t, world({wikiFiles: {...DEFAULT_WIKI, 'folder/Nested.md': 'nested'}}));
  assert.throws(() => wiki.snapshot(nested.options), /flat Markdown/);
});

test('wiki snapshot validates an existing deployment receipt and returns it when valid', t => {
  const invalid = [{version: 2}, {version: 1, source_sha: 'bad'}, {version: 1, source_sha: '0'.repeat(40), repository: 'wrong/repo'},
    {version: 1, source_sha: '0'.repeat(40), repository: REPOSITORY, deployment_run_id: 0}];
  for (const value of invalid) {
    const f = useWorld(t, world({previous: value}));
    assert.throws(() => wiki.snapshot(f.options), /receipt/);
  }
  const notJson = useWorld(t, world({wikiFiles: {...DEFAULT_WIKI, [META]: 'not JSON'}}));
  assert.throws(() => wiki.snapshot(notJson.options));
  const accepted = useWorld(t, world({previous: {version: 1, source_sha: '0'.repeat(40), repository: REPOSITORY, deployment_run_id: 12}}));
  assert.equal(wiki.snapshot(accepted.options).previous.deployment_run_id, 12);
});

test('only the exact successful main deployment job permits wiki publication', async t => {
  const f = useWorld(t, world());
  const check = (run, jobs) => {
    const fake = github({run, jobs});
    return {fake, promise: wiki.verifyDeployment({github: fake.github, context: context(f.sourceHead), config})};
  };
  const ok = check(deployedAt(f.sourceHead));
  await ok.promise;
  assert.deepEqual(ok.fake.calls.getWorkflowRun, [{owner: 'example', repo: 'upload', run_id: 12}]);
  assert.equal(ok.fake.calls.listJobs, 1);
  for (const change of [{head_sha: 'a'.repeat(40)}, {head_branch: 'feature'}, {path: '.github/workflows/other.yml'}]) {
    await assert.rejects(check({...deployedAt(f.sourceHead), ...change}).promise, /expected main/);
  }
  for (const jobs of [[], [SUCCESS_JOB, SUCCESS_JOB], [{...SUCCESS_JOB, status: 'in_progress', conclusion: null}], [{...SUCCESS_JOB, conclusion: 'failure'}]]) {
    await assert.rejects(check(deployedAt(f.sourceHead), jobs).promise, /successful deployment/);
  }
});

test('draft preparation skips deployment verification; normal preparation requires it and plans the wiki', async t => {
  const f = useWorld(t, world());
  const planned = [];
  hooks.planWiki = async args => {planned.push(args); return {planned: true};};
  t.after(() => {hooks.planWiki = async () => ({planned: true});});
  const fake = github({run: deployedAt(f.sourceHead)});
  const options = {github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI,
    complete: async () => ({}), report: () => {}, diagnostic: () => {}};
  assert.deepEqual(await wiki.prepareWiki(options), {planned: true});
  assert.equal(fake.calls.listJobs, 1);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].identity.source_sha, f.sourceHead);
  const draft = github();
  assert.deepEqual(await wiki.prepareWiki({...options, github: draft.github, draft: true}), {planned: true});
  assert.equal(draft.calls.listJobs, 0);
  assert.equal(planned.length, 2);
  const failing = github({run: deployedAt(f.sourceHead), jobs: []});
  await assert.rejects(wiki.prepareWiki({...options, github: failing.github}), /successful deployment/);
});

test('a source revision already documented is validated as an empty bundle without planning', async t => {
  const f = useWorld(t, world());
  documented(f, f.sourceHead);
  const validated = [];
  hooks.validateBundle = (bundle, identity, pages) => {validated.push({bundle, identity, pages}); return bundle;};
  t.after(() => {hooks.validateBundle = bundle => bundle;});
  const fake = github({run: deployedAt(f.sourceHead)});
  const bundle = await wiki.prepareWiki({github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI,
    complete: () => assert.fail('no model call for a documented revision')});
  assert.deepEqual(bundle, {version: 1, ...validated[0].identity, updates: []});
  assert.equal(validated.length, 1);
  assert.equal(validated[0].identity.source_sha, f.sourceHead);
});

test('publication commits only changed pages with a deployment receipt, then pushes without force', async t => {
  const f = useWorld(t, world());
  const fake = github({run: deployedAt(f.sourceHead)});
  const created = [];
  t.mock.method(temporaryDirectories, 'create', prefix => {created.push(prefix); return '/virtual/tmp/index';});
  const disposed = [];
  t.mock.method(temporaryDirectories, 'dispose', directory => disposed.push(directory));
  const bundle = {version: 1, repository: REPOSITORY, source_sha: f.sourceHead, wiki_base_sha: f.wikiBase, deployment_run_id: 12,
    updates: [{path: 'Guide.md', content: 'Original guide.\n'}, {path: 'Home.md', content: 'Updated home.\n'}, {path: 'New.md', content: 'New docs.\n'}]};
  const result = await wiki.publishWiki({github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI, bundle});
  assert.deepEqual(result, {commit: f.state.remote.head, changedPages: 2, alreadyDocumented: false});
  const commit = f.state.objects.get(result.commit);
  assert.equal(commit.parent, f.wikiBase);
  assert.equal(commit.message, `docs: update wiki for ${f.sourceHead.slice(0, 12)}\n`);
  assert.equal(commit.files['Home.md'], 'Updated home.\n');
  assert.equal(commit.files['New.md'], 'New docs.\n');
  assert.equal(commit.files['Guide.md'], 'Original guide.\n');
  assert.deepEqual(JSON.parse(commit.files[META]), {version: 1, repository: REPOSITORY, source_sha: f.sourceHead, deployment_run_id: 12});
  assert.deepEqual(f.state.calls.find(call => call.args[0] === 'push').args, ['push', 'origin', `${result.commit}:refs/heads/master`]);
  assert.deepEqual(created, ['clouseau-wiki-index-']);
  assert.deepEqual(disposed, ['/virtual/tmp/index']);
});

test('publication of an already documented source revision records no new commit', async t => {
  const f = useWorld(t, world());
  documented(f, f.sourceHead);
  const fake = github({run: deployedAt(f.sourceHead)});
  const created = [];
  t.mock.method(temporaryDirectories, 'create', () => {created.push(true); return '/virtual/tmp/index';});
  const bundle = {version: 1, repository: REPOSITORY, source_sha: f.sourceHead, wiki_base_sha: f.wikiBase, deployment_run_id: 12, updates: []};
  const result = await wiki.publishWiki({github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI, bundle});
  assert.deepEqual(result, {commit: f.wikiBase, changedPages: 0, alreadyDocumented: true});
  assert.equal(created.length, 0);
  assert.equal(f.state.remote.head, f.wikiBase);
});

test('publication refuses a wiki that changed after generation before writing anything', async t => {
  const f = useWorld(t, world());
  const fake = github({run: deployedAt(f.sourceHead)});
  const created = [];
  t.mock.method(temporaryDirectories, 'create', () => {created.push(true); return '/virtual/tmp/index';});
  // A concurrent human edit moved the remote head after the bundle was generated.
  f.state.remote.head = f.state.put({files: {...f.state.objects.get(f.wikiBase).files, 'Guide.md': 'Human correction.\n'}, parent: f.wikiBase});
  const bundle = {version: 1, repository: REPOSITORY, source_sha: f.sourceHead, wiki_base_sha: f.wikiBase, deployment_run_id: 12,
    updates: [{path: 'Guide.md', content: 'generated'}]};
  await assert.rejects(wiki.publishWiki({github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI, bundle}), /Wiki changed/);
  assert.equal(created.length, 0);
});

test('a rejected push publishes no page and still removes the private index', async t => {
  const f = useWorld(t, world({failPush: true}));
  const fake = github({run: deployedAt(f.sourceHead)});
  const disposed = [];
  t.mock.method(temporaryDirectories, 'create', () => '/virtual/tmp/index');
  t.mock.method(temporaryDirectories, 'dispose', directory => disposed.push(directory));
  const bundle = {version: 1, repository: REPOSITORY, source_sha: f.sourceHead, wiki_base_sha: f.wikiBase, deployment_run_id: 12,
    updates: [{path: 'Guide.md', content: 'new page text\n'}]};
  await assert.rejects(wiki.publishWiki({github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI, bundle}),
    {message: 'Wiki Git operation failed: push'});
  assert.equal(f.state.remote.head, f.wikiBase);
  assert.deepEqual(disposed, ['/virtual/tmp/index']);
});

test('publication stops at a bundle whose identity fails validation', async t => {
  const f = useWorld(t, world());
  const fake = github({run: deployedAt(f.sourceHead)});
  hooks.validateBundle = () => {throw new Error('Wiki bundle identity does not match');};
  t.after(() => {hooks.validateBundle = bundle => bundle;});
  const bundle = {version: 1, repository: 'wrong/repo', source_sha: f.sourceHead, wiki_base_sha: f.wikiBase, deployment_run_id: 12, updates: []};
  await assert.rejects(wiki.publishWiki({github: fake.github, context: context(f.sourceHead), config, sourceDirectory: SOURCE, wikiDirectory: WIKI, bundle}), /identity/);
});
