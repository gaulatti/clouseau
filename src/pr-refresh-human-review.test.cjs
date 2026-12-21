'use strict';
// Refresh behavior under the protected local_review.human_review setting. Kept apart from pr-refresh.test.cjs so a change here does not resend that file as review evidence.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {git} = require('./local-git.cjs');
const MARKER = sha => `<!-- clouseau-local-review:v1 ${sha} -->`;
// Five lines: the pull request edits the third, the base may edit the fifth, and the fourth keeps the two apart.
// A pull request fixture: a bare "GitHub" origin, a working clone on the feature branch, and a second clone that moves main.
const stub = (extra = {}) => {
  const seen = {reviews: [], extras: [], publishes: [], standings: []};
  return {seen, standing: async given => {seen.standings.push(given); return extra.standing || {applicable: true, usable: true};}, installed, review: async (args, options) => {seen.reviews.push(args); seen.extras.push(options); return extra.result || {decision: 'auto_approve', receipt: '/receipt.json', head_sha: seen.reviews.length ? extra.head() : null};},
    publish: async args => {seen.publishes.push(args); return {marker: MARKER('1'.repeat(40)), artifact_commit: '1'.repeat(40)};}};
};
const unchanged = (f, before) => {assert.equal(f.head(), before); assert.equal(git(f.work, ['status', '--porcelain']), '');};

// A signed fixture: an enrolled identity, the protected configuration that trusts it, and a runtime with a counting reviewer.
test('under human_review "signed" the protected-controls warning names the owner-decision hold instead of an incomplete review', () => {
  const {controlWarnings} = require('./local-cli.cjs');
  const fixture = require('../test/fixtures/config.json');
  const base = {...fixture, version: 2, sensitive_paths: [...(fixture.sensitive_paths || []), 'src/guarded.js'], local_review: {mode: 'optional'}};
  const paths = ['src/guarded.js'];
  const [today] = controlWarnings(base, paths, {directory: process.cwd(), baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40)});
  assert.match(today, /and will report review_incomplete\./);
  const [held] = controlWarnings({...base, local_review: {mode: 'optional', human_review: 'signed'}}, paths, {directory: process.cwd(), baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40)});
  assert.match(held, /and will hold it as owner_decision until then\./);
  assert.doesNotMatch(held, /review_incomplete/);
});
