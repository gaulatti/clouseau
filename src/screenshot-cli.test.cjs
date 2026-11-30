'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const {repository} = require('../test/local-git-fixture.cjs');
const {initializeIdentity, main} = require('./local-cli.cjs');
const fixture = require('../test/fixtures/screenshots.cjs');
const {writeBase, commitHead} = require('../test/chunked-repo.cjs');
const {withLargeFile} = require('../test/chunked-measure.cjs');
const table = require('../test/fixtures/alcantara-02618a9.json');

const installed = () => ({sha: 'e'.repeat(40), digest: require('./local-version.cjs').engineDigest(), clean: true});
const protectedConfig = identity => ({...require('../test/fixtures/config.json'), version: 2, repository_policy: 'AGENTS.md', readme: 'README.md',
  acceptance: {examiner: 'deepseek-flash', challenger: 'deepseek-v4-pro', grader: 'routed', grading_model: 'deepseek-flash', repair_attempts: 2},
  local_review: {mode: 'required', reviewer_digest: 'e'.repeat(64), max_age_seconds: 3600, keys: [identity.public_identity], chunked: {force: true, params: {C: 20000, S: 10000}}}});

// Runs the first command of an agent review in a fresh state directory. Returns its result (or the error it threw), the cache
// entries it created, and the first frozen reviewer request it wrote.
async function firstStep({directory, base}, extra) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-screenshot-cli-'));
  try {
    const request = path.join(state, 'requirement.txt'); fs.writeFileSync(request, 'Document the visual example.');
    const argv = ['review', '--directory', directory, '--base', base, '--request-file', request, '--agent', 'claude', ...extra];
    const deps = {state, verify: () => ({fixture_execution_only: true}), installed};
    const result = await main(argv, deps).catch(error => ({error}));
    const frozen = result.request_file ? JSON.parse(fs.readFileSync(result.request_file)) : null;
    return {result, frozen, caches: fs.existsSync(path.join(state, 'reviews')) ? fs.readdirSync(path.join(state, 'reviews')) : []};
  } finally {fs.rmSync(state, {recursive: true, force: true});}
}
const addScreen = directory => {
  fs.writeFileSync(path.join(directory, 'screen.png'), fixture.png());
  git(directory, ['add', '.']); git(directory, ['commit', '-qm', 'docs: add visual evidence']);
};

test('--screenshots png-jpeg reviews a revision with a PNG, freezing the image into the reviewer request; without it the same revision is refused', () => repository(async f => {
  const before = await firstStep(f, []);
  assert.equal(before.result.error?.stack, undefined);
  assert.equal(before.result.status, 'awaiting_agent');
  assert.deepEqual(before.frozen.image_files ?? [], []);
  addScreen(f.directory);
  const plain = await firstStep(f, []);
  assert.match(plain.result.error?.message, /Binary or oversized local evidence/);
  assert.deepEqual(plain.caches.length, 1, 'the refused review leaves only its evidence entry');
  const shot = await firstStep(f, ['--screenshots', 'png-jpeg']);
  assert.equal(shot.result.error?.stack, undefined);
  assert.equal(shot.result.status, 'awaiting_agent');
  assert.equal(shot.caches.length, 1);
  assert.notEqual(shot.caches[0], plain.caches[0], 'the opt-in is part of the cache identity');
  assert.equal(shot.frozen.image_files.length, 1);
  assert.deepEqual(fs.existsSync(shot.frozen.image_files[0].file), false, 'the frozen image lives only in the removed state directory');
}));

test('screenshot evidence requires a single bounded review: forced chunking is refused, other reviews are unchanged', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-screenshot-force-'));
  try {
    const identity = initializeIdentity(state, 'fixture-author');
    await repository(async f => {
      // Without the opt-in the forced configuration chunks the review as before.
      const chunked = await firstStep(f, []);
      assert.equal(chunked.result.error?.stack, undefined);
      assert.equal(chunked.result.status, 'awaiting_agent');
      addScreen(f.directory);
      const forced = await firstStep(f, ['--screenshots', 'png-jpeg']);
      assert.match(forced.result.error?.message, /Screenshot evidence requires a single bounded review/);
      assert.deepEqual(forced.caches.length, 1, 'refused after the review evidence was prepared, before any collection');
      assert.equal(forced.result.request_file, undefined);
    }, directory => {
      fs.mkdirSync(path.join(directory, '.github'), {recursive: true});
      fs.writeFileSync(path.join(directory, '.github/clouseau.json'), JSON.stringify(protectedConfig(identity)));
    });
  } finally {fs.rmSync(state, {recursive: true, force: true});}
});

test('an oversized change with screenshots reports the bounded-collection failure instead of falling back to chunked review', () => {
  const rows = withLargeFile({files: table.files.slice(0, 3)}, 3000000);
  return repository(async f => {
    commitHead(f.directory, rows);
    const chunked = await firstStep(f, []);
    assert.equal(chunked.result.error?.stack, undefined, 'chunking is available by default for the same change without screenshots');
    assert.equal(chunked.result.status, 'awaiting_agent');
    addScreen(f.directory);
    const shot = await firstStep(f, ['--screenshots', 'png-jpeg']);
    assert.ok(shot.result.error instanceof Error);
    assert.equal(shot.result.status, undefined);
    assert.doesNotMatch(shot.result.error.message, /single bounded review/);
  }, directory => writeBase(directory, rows));
});
