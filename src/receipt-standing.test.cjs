'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {githubReader, RECEIPT_RESPONSE_LIMIT} = require('./receipt-standing.cjs');
const {MAX_RECEIPT_BYTES} = require('./local-receipt.cjs');

// An `execute` that answers `gh api` like a process would: the git blob response whose base64 content has `size` bytes, wrapped
// every 60 characters as GitHub does, failing with ENOBUFS when the output exceeds the caller's maxBuffer. No process runs;
// the real-process variant is receipt-standing.int.spec.cjs.
function fakeGh(size) {
  const content = Buffer.alloc(size, 7).toString('base64').replace(/(.{60})/g, '$1\n');
  const output = JSON.stringify({sha: 'b'.repeat(40), size, encoding: 'base64', content});
  return (program, argv, options) => {
    assert.equal(program, 'gh');
    if (Buffer.byteLength(output) > options.maxBuffer) throw Object.assign(new Error('spawnSync gh ENOBUFS'), {code: 'ENOBUFS'});
    return output;
  };
}

const blob = reader => reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'b'.repeat(40)});

test('the read limit covers the largest receipt blob GitHub can return, base64 and line wrapping included', () => {
  const wrapped = Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + Math.ceil(Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 / 60) * 2;
  assert.ok(RECEIPT_RESPONSE_LIMIT > wrapped && RECEIPT_RESPONSE_LIMIT > 1024 * 1024);
});

test('a receipt blob larger than the default 1 MiB gh output buffer is read through the gh reader', async () => {
  const {data} = await blob(githubReader(fakeGh(1200000)));
  assert.equal(Buffer.from(data.content, 'base64').length, 1200000);
});

test('a receipt blob at the receipt size cap is read in full', async () => {
  const {data} = await blob(githubReader(fakeGh(MAX_RECEIPT_BYTES)));
  assert.equal(Buffer.from(data.content, 'base64').length, MAX_RECEIPT_BYTES);
});

test('a response over the limit fails naming the limit, without a fallback or a status', async t => {
  await assert.rejects(blob(githubReader(fakeGh(MAX_RECEIPT_BYTES + 200000))), error => error.status === undefined &&
    error.message.includes(`${RECEIPT_RESPONSE_LIMIT}-byte`) && error.message.includes(`${MAX_RECEIPT_BYTES}-byte receipt size cap`) &&
    !/spawnSync gh ENOBUFS/.test(error.message));
});
