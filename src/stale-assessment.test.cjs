'use strict';
// When an assessment last listed the pull request's comments, on GitHub's clock, as the packaged assess step records it.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {watchCommentReads} = require('./stale-assessment.cjs');

function client() {
  const after = [];
  return {hook: {after: (name, fn) => {assert.equal(name, 'request'); after.push(fn);}},
    send: (options, date) => after.forEach(fn => fn({headers: date === undefined ? {} : {date}}, options))};
}

test('the stamp is GitHub\'s date for the first response of the last comment listing, and nothing else moves it', () => {
  const c = client(); const read = watchCommentReads(c);
  assert.equal(read(), null, 'no listing yet');
  c.send({method: 'GET', url: '/repos/{owner}/{repo}/issues/{issue_number}/comments', issue_number: 3}, 'Thu, 12 Nov 2026 14:00:01 GMT');
  assert.equal(read(), '2026-11-12T14:00:01.000Z');
  // Later pages of the same listing, other endpoints and writes do not move it.
  c.send({method: 'GET', url: 'https://api.github.com/repositories/1/issues/3/comments?per_page=100&page=2'}, 'Thu, 12 Nov 2026 14:00:09 GMT');
  c.send({method: 'GET', url: '/repos/{owner}/{repo}/issues/{issue_number}/comments', page: 3}, 'Thu, 12 Nov 2026 14:00:09 GMT');
  c.send({method: 'GET', url: '/repos/{owner}/{repo}/pulls/{pull_number}'}, 'Thu, 12 Nov 2026 14:00:09 GMT');
  c.send({method: 'POST', url: '/repos/{owner}/{repo}/issues/{issue_number}/comments'}, 'Thu, 12 Nov 2026 14:00:09 GMT');
  c.send({method: 'GET', url: '/repos/{owner}/{repo}/issues/{issue_number}/comments-other'}, 'Thu, 12 Nov 2026 14:00:09 GMT');
  assert.equal(read(), '2026-11-12T14:00:01.000Z');
  // A later listing (another attempt of assessWhenReady) is what the result decided on.
  c.send({method: 'get', url: 'https://api.github.com/repos/o/r/issues/3/comments?per_page=100'}, 'Thu, 12 Nov 2026 14:02:00 GMT');
  assert.equal(read(), '2026-11-12T14:02:00.000Z');
  // A last listing without a usable date leaves no stamp: the gate then never calls an assessment stale.
  c.send({method: 'GET', url: '/repos/{owner}/{repo}/issues/{issue_number}/comments'});
  assert.equal(read(), null);
  c.send({method: 'GET', url: '/repos/{owner}/{repo}/issues/{issue_number}/comments'}, 'not a date');
  assert.equal(read(), null);
});

test('a newer owner confirmation invalidates only the matching live receipt hold', async () => {
  const {newerConfirmation} = require('./stale-assessment.cjs');
  const assessment = {assessed_at: '2026-01-01T00:00:00Z', decision: 'review_incomplete', cause: 'receipt_protected_controls', head_sha: 'h', base_sha: 'b'};
  const pr = {state: 'open', draft: false, base: {ref: 'main', sha: 'b'}, head: {sha: 'h'}};
  let current = pr, confirmation = {comment_id: 1}, comments = [{id: 1, created_at: '2026-01-01T00:00:01Z', html_url: 'https://example.invalid/comment'}];
  const posted = [];
  const github = {rest: {pulls: {get: async () => ({data: current})}, issues: {listComments() {}, createComment: async args => posted.push(args)}}, paginate: async () => comments};
  const options = {github, context: {repo: {owner: 'o', repo: 'r'}}, assessment, legacy: {purposeConfirmation: async () => confirmation}, number: 1, baseBranch: 'main'};
  const run = value => newerConfirmation({...options, assessment: value ?? assessment});
  for (const extra of [{assessed_at: null}, {assessed_at: 'bad'}, {decision: 'auto_approve'}, {cause: 'other'}]) assert.equal(await run({...assessment, ...extra}), null);
  for (const extra of [{state: 'closed'}, {draft: true}, {base: {ref: 'other', sha: 'b'}}, {head: {sha: 'other'}}, {base: {ref: 'main', sha: 'other'}}]) {
    current = {...pr, ...extra}; assert.equal(await run(), null);
  }
  current = pr; confirmation = null; assert.equal(await run(), null);
  confirmation = {comment_id: 2}; assert.equal(await run(), null);
  confirmation = {comment_id: 1}; comments[0].created_at = assessment.assessed_at; assert.equal(await run(), null);
  comments[0].created_at = '2026-01-01T00:00:01Z';
  assert.match(await run(), /Re-run failed jobs/); assert.equal(posted.length, 1);
  assert.match(posted[0].body, /assessment predates your confirmation/);
});

test('stale notices list comments when needed and deduplicate only bot markers', async () => {
  const {noticeStale, MARKER} = require('./stale-assessment.cjs');
  const posted = [], comment = {id: 7, html_url: 'https://example.invalid/7'};
  let comments = [{body: 'unrelated'}, {user: {login: 'human'}, body: 'unrelated'}];
  const github = {rest: {issues: {listComments() {}, createComment: async args => posted.push(args)}}, paginate: async () => comments};
  const options = {github, repo: {owner: 'o', repo: 'r'}, number: 1, head: 'head', comment};
  assert.equal(await noticeStale(options), true);
  assert.equal(posted.length, 1);
  comments = [{user: {login: 'github-actions[bot]'}, body: `<!-- ${MARKER}:head:7 -->\nexisting`}];
  assert.equal(await noticeStale(options), false);
  assert.equal(posted.length, 1);
});
