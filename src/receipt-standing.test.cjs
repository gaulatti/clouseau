'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const {githubReader, RECEIPT_RESPONSE_LIMIT, receiptStanding} = require('./receipt-standing.cjs');
const {MAX_RECEIPT_BYTES} = require('./local-receipt.cjs');
const receipts = require('./local-receipt.cjs');
const config = require('./config.cjs');

const blob = reader => reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'b'.repeat(40)});

test('the read limit covers the largest receipt blob GitHub can return, base64 and line wrapping included', () => {
  const wrapped = Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + Math.ceil(Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 / 60) * 2;
  assert.ok(RECEIPT_RESPONSE_LIMIT > wrapped && RECEIPT_RESPONSE_LIMIT > 1024 * 1024);
});

test('GitHub reader uses bounded gh calls and distinguishes missing, oversized and other failures', async t => {
  const seen = [];
  t.mock.method(cp, 'execFileSync', (program, args, options) => {
    seen.push({program, args, options});
    if (args[1].includes('missing')) throw Object.assign(new Error('x'), {stderr: 'HTTP 404'});
    if (args[1].includes('broken')) throw Object.assign(new Error('x'), {stderr: 'HTTP 500'});
    if (args[1].includes('large')) { const error = new Error('large'); error.code = 'ENOBUFS'; throw error; }
    return JSON.stringify({size: 2});
  });
  const reader = githubReader(cp.execFileSync);
  assert.deepEqual(await reader.rest.repos.getContent({owner: 'o', repo: 'r', ref: 'a'.repeat(40), path: 'receipt'}), {data: {size: 2}});
  assert.deepEqual(await blob(reader), {data: {size: 2}});
  assert.equal(seen[0].options.maxBuffer, RECEIPT_RESPONSE_LIMIT);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'missing'}), error => error.status === 404);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'broken'}), error => error.status === undefined);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'large'}), error => error.message.includes(`${MAX_RECEIPT_BYTES}-byte receipt size cap`));
});

test('receipt standing follows protected config and returns receipt screening outcomes', async t => {
  const trust = {human_review: 'signed', binding: 'diff'};
  const protectedConfig = {local_review: trust};
  const reviewer = {sha: 'e'.repeat(40), digest: 'd'.repeat(64)};
  const screened = {ref: 'r'.repeat(40), verified: {human_review: true, record: {snapshot: {}}}, bundle: {payload: {reviewer_sha: reviewer.sha}}};
  const gitCalls = [];
  t.mock.method(cp, 'execFileSync', (_program, args) => {
    gitCalls.push(args);
    return args.includes('ls-tree') ? '100644 blob a\t.github/clouseau.json\n' : JSON.stringify(protectedConfig);
  });
  t.mock.method(fs, 'readFileSync', () => 'policy');
  t.mock.method(config, 'validateConfig', value => value);
  t.mock.method(receipts, 'screenReceipt', async () => screened);
  t.mock.method(receipts, 'screenSources', async () => null);
  const args = {directory: '/repo', base: 'base', repo: {owner: 'o', repo: 'r'},
    pull: {number: 7, author: 'author', body: 'body', head: 'h'.repeat(40), base_sha: 'b'.repeat(40), changed_files: 1},
    execute: () => JSON.stringify([]), installed: () => reviewer};
  assert.deepEqual(await receiptStanding(args), {applicable: true, usable: true, binding: 'diff', human_review: true});
  assert.equal(gitCalls.length, 2);
  t.mock.method(receipts, 'screenSources', async () => 'source');
  assert.equal((await receiptStanding(args)).cause, 'receipt_source');
  protectedConfig.local_review.binding = 'head';
  t.mock.method(receipts, 'screenReceipt', async () => ({ref: 'r'.repeat(40), verified: {human_review: false}}));
  assert.deepEqual(await receiptStanding({...args, pull: {...args.pull, changed_files: 0}}), {applicable: true, usable: true});
  t.mock.method(receipts, 'screenReceipt', async () => ({rejected: 'absent'}));
  assert.equal((await receiptStanding({...args, pull: {...args.pull, changed_files: 0}})).usable, false);
});

test('receipt standing is inapplicable without protected receipt configuration', async t => {
  t.mock.method(cp, 'execFileSync', (_program, args) => args.includes('ls-tree') ? 'entry' : '{}');
  t.mock.method(config, 'validateConfig', value => value);
  assert.deepEqual(await receiptStanding({directory: '/repo', base: 'base'}), {applicable: false});
});

test('receipt standing is inapplicable when the base carries no .github/clouseau.json', async t => {
  const gitCalls = [];
  t.mock.method(cp, 'execFileSync', (_program, args) => {gitCalls.push(args); return '\n';});
  assert.deepEqual(await receiptStanding({directory: '/repo', base: 'base'}), {applicable: false});
  assert.equal(gitCalls.length, 1);
  assert.ok(gitCalls[0].includes('ls-tree'));
});

test('a screening without a rejection cause or a ref reports the receipt as absent', async t => {
  t.mock.method(cp, 'execFileSync', (_program, args) => args.includes('ls-tree') ? 'entry' : JSON.stringify({local_review: {binding: 'head'}}));
  t.mock.method(fs, 'readFileSync', () => 'policy');
  t.mock.method(config, 'validateConfig', value => value);
  t.mock.method(receipts, 'screenReceipt', async () => ({}));
  const standing = await receiptStanding({directory: '/repo', base: 'base', repo: {owner: 'o', repo: 'r'},
    pull: {number: 7, author: 'a', body: '', head: 'h'.repeat(40), base_sha: 'b'.repeat(40)}, execute: () => '[]',
    installed: () => ({sha: 'e'.repeat(40), digest: 'd'.repeat(64)})});
  assert.equal(standing.usable, false);
  assert.equal(standing.cause, require('./receipt-rejection.cjs').describe('absent', {}).code);
});
