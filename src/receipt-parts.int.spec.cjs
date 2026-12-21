'use strict';
// Integration spec: it publishes a receipt into real git repositories in a temporary directory, so it is named by the
// integration convention and no CI workflow or script runs it. The CI unit cases of receipt parts stay in
// src/receipt-parts.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {partName, splitRecord} = require('./receipt-parts.cjs');
const {publishReceipt} = require('./local-cli.cjs');

test('publishing stores the envelope and every part as files of one commit, byte for byte', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-parts-'));
  try {
    const git = (directory, ...args) => cp.execFileSync('git', ['-C', directory, ...args], {encoding: 'utf8', input: undefined});
    const bare = path.join(state, 'artifacts.git'); cp.execFileSync('git', ['init', '-q', '--bare', bare]);
    const work = path.join(state, 'work'); fs.mkdirSync(work);
    git(work, 'init', '-q'); git(work, 'config', 'user.email', 'a@b'); git(work, 'config', 'user.name', 'n');
    git(work, 'remote', 'add', 'origin', bare);
    fs.writeFileSync(path.join(work, 'f.txt'), 'x\n'); git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'one');
    const head = git(work, 'rev-parse', 'HEAD').trim();
    const record = {snapshot: {head_sha: head, base_sha: head, paths: ['f.txt']}, padding: 'é'.repeat(3000)};
    const {root, parts} = splitRecord(record, 2000);
    const bundle = {payload: {nonce: 'f'.repeat(64), record: root}, signature: 'sig', parts: parts.map(part => part.toString('base64'))};
    const receipt = path.join(state, 'receipt.json'); fs.writeFileSync(receipt, JSON.stringify(bundle));
    const published = publishReceipt({directory: work, receipt});
    const listing = git(bare, 'ls-tree', '--name-only', published.artifact_commit).trim().split('\n');
    assert.deepEqual(listing, ['clouseau-review.json', ...parts.map((_, index) => partName(index))]);
    assert.deepEqual(JSON.parse(git(bare, 'show', `${published.artifact_commit}:clouseau-review.json`)), {payload: bundle.payload, signature: 'sig'});
    parts.forEach((part, index) => assert.ok(cp.execFileSync('git', ['-C', bare, 'cat-file', 'blob', `${published.artifact_commit}:${partName(index)}`]).equals(part)));
    assert.match(published.marker, /clouseau-local-review:v1/);
    // A single receipt publishes exactly as it always did: one file, the bundle as written.
    const single = {payload: {nonce: 'e'.repeat(64), record}, signature: 'sig'}; fs.writeFileSync(receipt, JSON.stringify(single));
    const one = publishReceipt({directory: work, receipt});
    assert.equal(git(bare, 'ls-tree', '--name-only', one.artifact_commit).trim(), 'clouseau-review.json');
    assert.equal(git(bare, 'show', `${one.artifact_commit}:clouseau-review.json`), JSON.stringify(single) + '\n');
  } finally {fs.rmSync(state, {recursive: true, force: true});}
});
