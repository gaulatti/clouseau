'use strict';
// The proof that only `clouseau review` (and the refresh and attestation reviews built on it) acts on `"review_history":
// "pull_request"`: every other reader of `.clouseau-local.json` accepts the key and does exactly what it does without it,
// and none of them runs gh (a recording gh first on PATH stays silent, test/gh-recorder.cjs). The CI assessment and gate of a
// receipt whose accepted recipe carries the key are in acceptance-controller-ledger-matrix.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {readLocalConfig} = require('./local-git.cjs');
const {coverageParts, OPTIONAL_LOCAL_KEYS} = require('./coverage-plan.cjs');
const {digest} = require('./acceptance.cjs');
const {silentGh} = require('../test/gh-recorder.cjs');
const {fixture} = require('../test/bootstrap-cli-fixture.cjs');
const cli = require('./installation-cli.cjs');
const bootstrap = require('./installation-bootstrap.cjs');
const attestation = require('./verification-attestation.cjs');
const receipts = require('./local-receipt.cjs');

const KEY = {review_history: 'pull_request'};
const v1 = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['npm', 'test']],
  coverage: {format: 'istanbul', report: 'cov.json', source_directory: 'src'}};
const v2 = {...v1, version: 2, coverage: [v1.coverage]};

test('readLocalConfig and the coverage plan accept review_history only as "pull_request", under both recipe versions', () => {
  assert.ok(OPTIONAL_LOCAL_KEYS.includes('review_history'));
  for (const recipe of [v1, v2]) {
    assert.equal(readLocalConfig({...recipe, ...KEY}).review_history, 'pull_request');
    assert.deepEqual(coverageParts({...recipe, ...KEY}), coverageParts(recipe));
    assert.deepEqual(coverageParts({...recipe, ...KEY}, {allowUnsupported: true}), coverageParts(recipe, {allowUnsupported: true}));
    for (const value of ['local', 'pull-request', '', true, null, 1, ['pull_request']]) {
      assert.throws(() => readLocalConfig({...recipe, review_history: value}),
        error => error.message === 'Invalid local-only Clouseau configuration: review_history must be "pull_request" when set', JSON.stringify(value));
    }
  }
  // A near-miss name stays an unknown version 2 field.
  assert.throws(() => readLocalConfig({...v2, reviewhistory: 'pull_request'}), /Invalid local-only Clouseau coverage configuration/);
});

test('the installation readers accept review_history and act exactly as without it: candidate configuration, review and check', async () => {
  const outcomes = [];
  for (const localExtra of [{}, KEY]) {
    await silentGh(() => fixture(async f => {
      assert.deepEqual(f.local.review_history, localExtra.review_history);
      const candidate = bootstrap.candidateConfiguration(f.directory, f.head);
      assert.deepEqual(candidate.local, f.local);
      const reviewed = await cli.runReview(f.reviewArgs, f.reviewRuntime);
      const remote = await f.remote();
      const forbidden = () => {throw new Error('A read-only checker cannot execute contributor setup, AI or signing');};
      const checked = await cli.main(['installation-check', '--repository', f.manifest.repository, '--pull-request', '7'],
        {...remote.runtime, verify: forbidden, ask: forbidden, publish: forbidden, state: '/unavailable-private-identity-state'});
      const shas = text => text.replaceAll(f.head, 'HEAD').replaceAll(f.base, 'BASE');
      outcomes.push({review: reviewed.decision, verified: checked.installation_verified, owner: checked.manual_owner_acceptance_required,
        merge: checked.auto_merge_authorized, provider: checked.provider_api_calls,
        calls: remote.state.calls.map(call => `${call.method} ${shas(call.endpoint)}`)});
    }, {localExtra}));
  }
  assert.equal(outcomes[0].review, 'auto_approve');
  assert.equal(outcomes[0].verified, true);
  assert.ok(outcomes[0].calls.every(call => !/pulls\?head=/.test(call)));
  assert.deepEqual(outcomes[1], outcomes[0]);
});

test('verification attestation binds the accepted recipe by digest only: a recipe with review_history attests the same way', async t => {
  const BASE = 'b'.repeat(40);
  const pr = {number: 8, state: 'open', draft: false, base: {ref: 'main', sha: BASE}, head: {sha: 'a'.repeat(40)}};
  const config = {base_branch: 'main', local_review: {mode: 'optional', max_age_seconds: 3600, keys: []}};
  const github = {paginate: async () => [], rest: {pulls: {listFiles() {}}}};
  const verdict = async recipe => {
    const technical = {commands: [{argv: ['npm', 'test'], exit_code: 0}], verification_status: 'passed', local_config_digest: digest(recipe),
      coverage: {status: 'exact', passed: true, artifact_freshness: 'observed_current_run'}};
    technical.attestation = {version: 1, recipe: digest(recipe), commands: 1, coverage_mode: 'exact', gate: 'passed'};
    t.mock.method(receipts, 'screenReceipt', async () => ({ref: 'r'.repeat(40), bundle: {payload: {reviewer_sha: 'e'.repeat(40)}},
      verified: {record: {snapshot: {sources: {verification: {content: JSON.stringify(technical)},
        recipe: {path: '.clouseau-local.json', ref: BASE, content: JSON.stringify(recipe)}}}}}}));
    t.mock.method(receipts, 'screenSources', async () => null);
    return attestation.receiptAttests({github, repo: {owner: 'o', repo: 'r'}, pr, config, engine: null, explain: true});
  };
  await silentGh(async () => {
    const plain = await verdict(v2);
    assert.equal(plain.attests, true);
    assert.deepEqual(await verdict({...v2, ...KEY}), plain);
  });
  assert.notEqual(digest({...v2, ...KEY}), digest(v2), 'the recipe digest is the only difference');
});

test('the review_history key is read by exactly one engine module besides the configuration readers', () => {
  const root = path.join(__dirname, '..');
  const mentions = fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.cjs') && !name.endsWith('.test.cjs') && !name.endsWith('.int.spec.cjs'))
    .filter(name => fs.readFileSync(path.join(root, 'src', name), 'utf8').includes('review_history'));
  // incomplete.cjs only names the key in the receipt_history_changed notice; review-history.cjs only in its messages.
  assert.deepEqual(mentions.sort(), ['coverage-plan.cjs', 'incomplete.cjs', 'local-cli.cjs', 'local-git.cjs', 'review-history.cjs']);
  const readers = mentions.filter(name => /\.review_history\b|'review_history'/.test(fs.readFileSync(path.join(root, 'src', name), 'utf8')));
  assert.deepEqual(readers.sort(), ['coverage-plan.cjs', 'local-cli.cjs', 'local-git.cjs']);
  for (const name of [...fs.readdirSync(path.join(root, 'bin')).map(file => path.join('bin', file)), 'action.yml']) {
    assert.ok(!fs.readFileSync(path.join(root, name), 'utf8').includes('review_history'), name);
  }
});
