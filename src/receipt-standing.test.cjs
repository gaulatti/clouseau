'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const local = require('./local-receipt.cjs');
const git = require('./local-git.cjs');
const configModule = require('./config.cjs');

test('receipt API reads use the bounded mocked executor and preserve failures', async () => {
  const {githubReader, RECEIPT_RESPONSE_LIMIT} = require('./receipt-standing.cjs');
  const calls = [];
  const reader = githubReader((command, args, options) => {
    calls.push(args[1]);
    assert.equal(command, 'gh');
    assert.deepEqual(options, {encoding: 'utf8', maxBuffer: RECEIPT_RESPONSE_LIMIT});
    return '{"value":1}';
  });
  assert.deepEqual(await reader.rest.repos.getContent({owner: 'o', repo: 'r', ref: 'sha', path: 'receipt.json'}), {data: {value: 1}});
  assert.deepEqual(await reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'blob'}), {data: {value: 1}});
  assert.deepEqual(calls, ['repos/o/r/contents/receipt.json?ref=sha', 'repos/o/r/git/blobs/blob']);
  for (const failure of [Object.assign(new Error('buffer'), {code: 'ENOBUFS'}), Object.assign(new Error('missing'), {stderr: 'HTTP 404'}), new Error('offline')]) {
    const broken = githubReader(() => {throw failure;});
    await assert.rejects(broken.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'blob'}), error => {
      if (failure.code === 'ENOBUFS') return error.message.includes(`${RECEIPT_RESPONSE_LIMIT}-byte`) && error.status === undefined;
      assert.equal(error, failure);
      assert.equal(error.status, failure.stderr ? 404 : undefined);
      return true;
    });
  }
});

test('receipt standing screens protected configuration and diff pages through mocked dependencies', async t => {
  let exists = true, config = {}, screened = {}, rejected = null;
  const calls = [], pages = [];
  t.mock.method(git, 'git', (_directory, args) => args[0] === 'ls-tree' ? (exists ? 'config' : '') : '{}');
  t.mock.method(configModule, 'validateConfig', () => config);
  t.mock.method(local, 'screenReceipt', async args => {calls.push(args); return screened;});
  t.mock.method(local, 'screenSources', async args => {pages.push(args.files); args.note('src/a.cjs'); return rejected;});
  delete require.cache[require.resolve('./receipt-standing.cjs')];
  const {receiptStanding} = require('./receipt-standing.cjs');
  t.mock.method(process.getBuiltinModule('fs'), 'readFileSync', () => 'mock policy');
  const options = {directory: '/mock/repo', base: 'base', repo: {owner: 'o', repo: 'r'},
    pull: {number: 12, author: 'owner', body: 'marker', head: 'head', base_sha: 'base', changed_files: 101},
    installed: () => ({sha: 'engine', digest: 'digest'}),
    execute: (_command, args) => JSON.stringify(args[1].endsWith('page=1') ? Array(100).fill({filename: 'a'}) : [{filename: 'b'}])};
  exists = false; assert.deepEqual(await receiptStanding(options), {applicable: false});
  exists = true; assert.deepEqual(await receiptStanding(options), {applicable: false});
  config = {local_review: {}};
  assert.equal((await receiptStanding(options)).cause, 'receipt_absent');
  screened = {rejected: 'expired', detail: {expires: '2026-01-01T00:00:00Z'}};
  assert.match((await receiptStanding(options)).sentence, /2026-01-01/);
  screened = {ref: 'ref', verified: {record: {snapshot: {}}, human_review: false}, bundle: {payload: {reviewer_sha: 'reviewer'}}};
  assert.deepEqual(await receiptStanding(options), {applicable: true, usable: true});
  config.local_review.human_review = 'signed'; screened.verified.human_review = true;
  assert.equal((await receiptStanding(options)).human_review, true);
  assert.equal(calls.at(-1).humanReview, true);
  config.local_review.binding = 'diff';
  assert.deepEqual(await receiptStanding(options), {applicable: true, usable: true, binding: 'diff', human_review: true});
  assert.equal(pages.at(-1).length, 101);
  rejected = 'source';
  const result = await receiptStanding(options);
  assert.equal(result.usable, false); assert.equal(result.cause, 'receipt_source'); assert.match(result.sentence, /src\/a.cjs/);
  screened.verified.human_review = false; rejected = null;
  assert.deepEqual(await receiptStanding(options), {applicable: true, usable: true, binding: 'diff'});
});
