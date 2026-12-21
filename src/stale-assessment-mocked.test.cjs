'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {newerConfirmation} = require('./stale-assessment.cjs');
test('confirmation freshness checks use only mocked GitHub responses', async () => {
  const pr = {state: 'open', draft: false, base: {ref: 'main', sha: 'base'}, head: {sha: 'head'}};
  const comments = [{id: 1, created_at: '2026-12-21T00:00:02Z', html_url: 'https://example.invalid/comment'}];
  const posted = [];
  let confirmation = {comment_id: 1};
  const options = {github: {rest: {pulls: {get: async () => ({data: pr})}, issues: {listComments() {}, createComment: async value => posted.push(value)}},
    paginate: async () => comments}, context: {repo: {owner: 'example', repo: 'test'}},
    legacy: {purposeConfirmation: async () => confirmation}, number: 1, baseBranch: 'main',
    assessment: {assessed_at: '2026-12-21T00:00:01Z', decision: 'review_incomplete', cause: 'receipt_protected_controls', head_sha: 'head', base_sha: 'base'}};
  const run = assessment => newerConfirmation({...options, assessment: {...options.assessment, ...assessment}});
  assert.equal(await run({assessed_at: null}), null);
  assert.equal(await run({decision: 'auto_approve'}), null);
  assert.equal(await run({cause: 'other'}), null);
  assert.equal(await run({assessed_at: 'invalid'}), null);
  for (const change of [{state: 'closed'}, {draft: true}, {base: {ref: 'other', sha: 'base'}}, {head: {sha: 'other'}}, {base: {ref: 'main', sha: 'other'}}]) {
    assert.equal(await newerConfirmation({...options, github: {...options.github, rest: {...options.github.rest, pulls: {get: async () => ({data: {...pr, ...change}})}}}}), null);
  }
  confirmation = null; assert.equal(await run({}), null);
  confirmation = {comment_id: 99}; assert.equal(await run({}), null);
  confirmation = {comment_id: 1}; assert.equal(await run({assessed_at: comments[0].created_at}), null);
  assert.match(await run({}), /assessment_predates_confirmation/);
  assert.equal(posted.length, 1);
});

test('stale notices are idempotent across a supplied or freshly mocked comment listing', async () => {
  const {noticeStale} = require('./stale-assessment.cjs');
  const head = 'a'.repeat(40); const comment = {id: 2, html_url: 'https://example.invalid/2'};
  const marker = `<!-- clouseau-stale-assessment:${head}:2 -->\n`;
  let comments = [{body: marker}, {body: marker, user: {login: 'human'}}]; let posted = 0;
  const github = {paginate: async () => comments, rest: {issues: {listComments() {}, createComment: async () => posted++}}};
  const options = {github, repo: {}, number: 1, head, comment};
  assert.equal(await noticeStale(options), true);
  comments = [{body: marker, user: {login: 'github-actions[bot]'}}];
  assert.equal(await noticeStale({...options, comments}), false);
  assert.equal(posted, 1);
});
