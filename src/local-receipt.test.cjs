'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {issueReceipt, verifyReceipt, validateTrust, reviewDecision, marker, loadReceipt, verifySources,
  screenReceipt, screenSources, attestable} = require('./local-receipt.cjs');
const {ChunkedRecordError} = require('./chunked-record.cjs');
const {digest} = require('./acceptance.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('unavailable, oversized, truncated and substituted receipt blobs fail closed within the bounded receipt limit', async () => {
  const bytes = Buffer.from('{"fixture_only":true}');
  const sha = crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  const validMetadata = {type: 'file', encoding: 'none', size: bytes.length, sha};
  const validBlob = {encoding: 'base64', content: bytes.toString('base64'), size: bytes.length, sha};
  let metadata; let blob; let reads = 0;
  const github = {rest: {repos: {getContent: async () => ({data: metadata})},
    git: {getBlob: async () => {reads++; return {data: blob};}}}};
  const options = {github, repo: {owner: 'fixture', repo: 'consumer'}, ref: 'c'.repeat(40)};
  for (const invalid of [{type: 'dir'}, {sha: 'main'}, {size: 0.5}, {size: -1}, {size: 3000001}]) {
    metadata = {...validMetadata, ...invalid}; reads = 0;
    await assert.rejects(loadReceipt(options), /artifact unavailable/); assert.equal(reads, 0);
  }
  metadata = validMetadata;
  for (const invalid of [{sha: 'd'.repeat(40)}, {size: bytes.length + 1}, {encoding: 'none'},
    {content: null}, {content: Buffer.from('short').toString('base64')},
    {content: Buffer.from('{"fixture_only":null}').toString('base64')}]) {
    blob = {...validBlob, ...invalid};
    await assert.rejects(loadReceipt(options), /receipt blob/);
  }
  github.rest.git.getBlob = async () => {throw new Error('GitHub blob unavailable');};
  await assert.rejects(loadReceipt(options), /GitHub blob unavailable/);
});

test('any local receipt claim must be one complete supported immutable marker', () => {
  const valid = `<!-- clouseau-local-review:v1 ${'a'.repeat(40)} -->`;
  const unknown = `<!-- clouseau-local-review:v2 ${'b'.repeat(40)} -->`;
  for (const body of ['clouseau-local-review:', `<!-- clouseau-local-review:v1 invalid -->`, unknown,
    `<!-- clouseau-local-review:v1 ${'a'.repeat(39)} -->`, valid.slice(0, -3), `${valid}\n${unknown}`]) {
    assert.throws(() => marker(body), /receipt|marker|claim/i);
  }
  assert.throws(() => marker(`${valid}\n${valid}`), /multiple receipt/);
  assert.throws(() => marker(`<!-- clouseau-installation-review:v2 invalid -->\n${valid}`), /installation-only/);
  assert.equal(marker('Ordinary PR with no receipt claim.'), null);
  assert.equal(marker(`Ready application change.\n${valid}`), 'a'.repeat(40));
});
