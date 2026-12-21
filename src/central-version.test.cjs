'use strict';
// Filesystem/process scenarios are preserved in central-version.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const path = require('node:path');

const {SOURCE, resolverReference, centralSource, resolveCentral, identifyEngine, verifyEngine, environmentEngine, acceptsEngine, engineEvidence, readEngineEvidence, engineContext} = require('./central-version.cjs');

const first = 'a'.repeat(40);

const second = 'b'.repeat(40);

test('central resolution freezes protected main once per call and observes advances only on the next call', async t => {
  let branch = {name: 'main', protected: true, commit: {sha: first}};
  const getBranch = t.mock.fn(async () => ({data: branch}));
  const github = {rest: {repos: {getBranch}}};

  const frozen = await resolveCentral(github);
  branch = {...branch, commit: {sha: second}};
  assert.equal(frozen, first);
  assert.equal(getBranch.mock.callCount(), 1);
  assert.equal(await resolveCentral(github), second);
  assert.equal(getBranch.mock.callCount(), 2);
  for (const call of getBranch.mock.calls) {
    assert.deepEqual(call.arguments, [{owner: 'gaulatti', repo: 'clouseau', branch: 'main'}]);
  }
});

test('central resolution rejects unprotected, wrong-branch and malformed commit responses', async t => {
  for (const data of [
    {name: 'other', protected: true, commit: {sha: first}},
    {name: 'main', protected: false, commit: {sha: first}},
    {name: 'main', commit: {sha: first}},
    {name: 'main', protected: true},
    {name: 'main', protected: true, commit: null},
    ...[undefined, null, 123, 'main', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40)]
      .map(sha => ({name: 'main', protected: true, commit: {sha}})),
  ]) {
    const getBranch = t.mock.fn(async () => ({data}));
    await assert.rejects(resolveCentral({rest: {repos: {getBranch}}}), /Cannot resolve protected/);
    assert.equal(getBranch.mock.callCount(), 1, 'an invalid response must not be retried');
  }
});

test('central resolution propagates API failure without retrying or selecting another source', async t => {
  const failure = new Error('GitHub unavailable');
  const getBranch = t.mock.fn(async () => {throw failure;});
  await assert.rejects(resolveCentral({rest: {repos: {getBranch}}}), error => error === failure);
  assert.equal(getBranch.mock.callCount(), 1);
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
