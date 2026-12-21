'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {fixture} = require('../test/local-review-fixture.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const {verifySources} = require('./local-receipt.cjs');
const {ReceiptPatchMismatch, hostedForm, verifyPatches} = require('./receipt-patch.cjs');
const {classify, NEXT_STEPS} = require('./incomplete.cjs');
const {ReceiptRejected} = require('./receipt-rejection.cjs');

const HUNK = '@@ -1,2 +1,2 @@\n context\n-old secret-free line\n+new line';
const GIT_HEADER = 'diff --git a/src/a.js b/src/a.js\nindex 1234567..89abcde 100644\n--- a/src/a.js\n+++ b/src/a.js\n';
const snapshotOf = (...files) => ({files: files.map(([path, status, patch]) => ({path, status, patch}))});
const live = (filename, status, patch, extra = {}) => ({filename, status, patch, ...extra});
const mismatch = (run, path) => assert.throws(run, error => error instanceof ReceiptPatchMismatch && error.code === 'RECEIPT_PATCH_MISMATCH' &&
  error.path === path && error.message.includes(path) && !error.message.includes('old secret-free'));

test('a patch changed after review fails while every signed source still matches the repository', async () => {
  const f = await fixture();
  const files = hostedFiles(f.snapshot);
  const pr = {changed_files: 1, base: {sha: f.snapshot.base_sha}, head: {sha: f.snapshot.head_sha, repo: {owner: {login: f.repo.owner}, name: f.repo.repo}}};
  const options = {github: f.github, repo: f.repo, pr, files, snapshot: f.snapshot, config: {readme: 'README.md', repository_policy: '.github/clouseau.md'}};
  await verifySources(options);
  const forged = structuredClone(f.snapshot); forged.files[0].patch = `${forged.files[0].patch}\n+import './harmless'`;
  await assert.rejects(verifySources({...options, snapshot: forged}), error => error.code === 'RECEIPT_PATCH_MISMATCH' && error.path === files[0].filename);
  const swapped = structuredClone(f.snapshot); swapped.files[0].patch = '@@ -1 +1 @@\n-a\n+b';
  await assert.rejects(verifySources({...options, snapshot: swapped}), ReceiptPatchMismatch);
  // The repository-side diff changing is the same disagreement seen from the other side.
  await assert.rejects(verifySources({...options, files: [{...files[0], patch: `${files[0].patch}\n+extra`}]}), ReceiptPatchMismatch);
  await assert.rejects(verifySources({...options, files: [{...files[0], patch: undefined}]}), /Changed-file evidence is incomplete/);
  await assert.rejects(verifySources({...options, files: [files[0], live('src/extra.js', 'added', HUNK)], pr: {...pr, changed_files: 2}}), /inventory/);
});

test('a verified chunked record holding a file added whole keeps its patch verification', async () => {
  const {chunkedFixture} = require('../test/chunked-fixture.cjs');
  const {issueReceipt, verifyReceipt} = require('./local-receipt.cjs');
  const compact = snapshot => {
    const file = snapshot.files.find(item => item.path === 'README.md');
    const lines = snapshot.sources[file.head_source].content.split('\n'); if (lines.at(-1) === '') lines.pop();
    Object.assign(file, {status: 'added', patch: `@@ -0,0 +1,${lines.length} @@\n`, patch_body: 'head_source'});
    delete file.base_source;
  };
  const f = await chunkedFixture({mutate: compact});
  const {record} = verifyReceipt(issueReceipt(f.issue), f.expected);
  assert.equal(record.snapshot.files.find(item => item.path === 'README.md').patch_body, 'head_source');
  const files = hostedFiles(record.snapshot);
  assert.ok(files.every(file => file.patch.length > 0));
  verifyPatches({snapshot: record.snapshot, files});
  const forged = structuredClone(record.snapshot);
  forged.sources[forged.files.find(item => item.path === 'README.md').head_source].content += 'extra line\n';
  mismatch(() => verifyPatches({snapshot: forged, files}), 'README.md');
});

test('a patch rejection names the changed file to the caller, never a path taken from the receipt', async () => {
  const f = await fixture();
  const files = hostedFiles(f.snapshot);
  const pr = {changed_files: 1, base: {sha: f.snapshot.base_sha}, head: {sha: f.snapshot.head_sha, repo: {owner: {login: f.repo.owner}, name: f.repo.repo}}};
  const options = {github: f.github, repo: f.repo, pr, files, snapshot: f.snapshot, config: {readme: 'README.md', repository_policy: '.github/clouseau.md'}};
  const {screenSources} = require('./local-receipt.cjs');
  const forged = structuredClone(f.snapshot); forged.files[0].patch = `${forged.files[0].patch}\n+import './harmless'`;
  const named = [];
  assert.equal(await screenSources({...options, snapshot: forged, note: path => named.push(path)}), 'source');
  assert.deepEqual(named, [files[0].filename]);
  assert.equal(await screenSources({...options, snapshot: forged}), 'source', 'the note is optional');
  const foreign = structuredClone(f.snapshot); foreign.files[0].path = 'secret/elsewhere.js';
  assert.equal(await screenSources({...options, snapshot: foreign, note: path => named.push(path)}), 'source');
  assert.deepEqual(named, [files[0].filename], 'a path that only the receipt names is not reported');
});

// Protected `local_review.binding: "diff"`: the change is bound, not the trees.
const {canonicalHunks, diffDigest} = require('./receipt-patch.cjs');
const DIFF = {binding: 'diff'};
const at = (old, now, text = '') => `@@ -${old},3 +${now},3 @@${text}\n a\n-b\n+B\n c`;
