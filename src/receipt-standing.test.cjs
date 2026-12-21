'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {githubReader, RECEIPT_RESPONSE_LIMIT} = require('./receipt-standing.cjs');
const {MAX_RECEIPT_BYTES} = require('./local-receipt.cjs');

// A stand-in for execFileSync running `gh api`: it returns a git blob response whose base64 content has `size` bytes, wrapped
// every 60 characters as GitHub does, and fails with ENOBUFS as Node does when the output exceeds the caller's maxBuffer.
function fakeGh(size) {
  const content = Buffer.alloc(size, 7).toString('base64').replace(/(.{60})/g, '$1\n');
  const output = JSON.stringify({sha: 'b'.repeat(40), size, encoding: 'base64', content});
  return (program, args, options) => {
    assert.equal(program, 'gh');
    assert.deepEqual(args, ['api', `repos/o/r/git/blobs/${'b'.repeat(40)}`]);
    if (Buffer.byteLength(output) > (options.maxBuffer ?? 1024 * 1024)) throw Object.assign(new Error('spawnSync gh ENOBUFS'), {code: 'ENOBUFS'});
    return output;
  };
}

const blob = reader => reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'b'.repeat(40)});

test('the read limit covers the largest receipt blob GitHub can return, base64 and line wrapping included', () => {
  const wrapped = Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + Math.ceil(Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 / 60) * 2;
  assert.ok(RECEIPT_RESPONSE_LIMIT > wrapped && RECEIPT_RESPONSE_LIMIT > 1024 * 1024);
});

test('a receipt blob larger than the default 1 MiB gh output buffer is read when the call states its own limit', async () => {
  const {data} = await blob(githubReader(fakeGh(1200000)));
  assert.equal(Buffer.from(data.content, 'base64').length, 1200000);
});

test('a receipt blob at the receipt size cap is read in full', async () => {
  const {data} = await blob(githubReader(fakeGh(MAX_RECEIPT_BYTES)));
  assert.equal(Buffer.from(data.content, 'base64').length, MAX_RECEIPT_BYTES);
});

test('a response over the limit fails naming the limit, without a fallback or a status', async () => {
  await assert.rejects(blob(githubReader(fakeGh(MAX_RECEIPT_BYTES + 200000))), error => error.status === undefined &&
    error.message.includes(`${RECEIPT_RESPONSE_LIMIT}-byte`) && error.message.includes(`${MAX_RECEIPT_BYTES}-byte receipt size cap`) &&
    !/spawnSync gh ENOBUFS/.test(error.message));
});

// receiptStanding with every dependency scripted: git (the protected configuration of the base) through a mocked
// child_process.execFileSync, gh through `execute`, and the receipt and source screening CI uses (local-receipt.cjs) through
// stubs bound into a fresh copy of the module. The same judgment on real signed receipts and real git is in
// pr-refresh*.int.spec.cjs.
const cp = require('node:child_process');
const localReceipt = require('./local-receipt.cjs');
const screens = {receipt: null, sources: null};
const standingModule = (() => {
  const original = {screenReceipt: localReceipt.screenReceipt, screenSources: localReceipt.screenSources};
  localReceipt.screenReceipt = given => screens.receipt(given);
  localReceipt.screenSources = given => screens.sources(given);
  delete require.cache[require.resolve('./receipt-standing.cjs')];
  try {return require('./receipt-standing.cjs');} finally {Object.assign(localReceipt, original);}
})();

test('receipt standing judges the marked receipt with the screening CI uses, on the protected configuration of the base (scripted)', async t => {
  let configured = null;
  const gitCalls = [];
  t.mock.method(cp, 'execFileSync', (program, args) => {
    assert.equal(program, 'git'); gitCalls.push(args.slice(2).join(' '));
    if (args[2] === 'ls-tree') return configured === null ? '' : '100644 blob 1111111111111111111111111111111111111111\t.github/clouseau.json\n';
    assert.deepEqual(args.slice(2), ['show', 'origin/main:.github/clouseau.json']);
    return JSON.stringify(configured);
  });
  t.mock.method(require('./config.cjs'), 'validateConfig', value => value);
  const pages = [];
  const execute = (program, args) => {
    assert.equal(program, 'gh');
    const page = Number(/page=(\d+)$/.exec(args[1])[1]);
    pages.push(args[1]);
    return JSON.stringify(page === 1 ? Array.from({length: 100}, (_, index) => ({filename: `src/${index}.js`})) : [{filename: 'src/last.js'}]);
  };
  const pull = {number: 7, author: 'fixture-author', body: 'Body.', head: 'a'.repeat(40), base_sha: 'b'.repeat(40), changed_files: 101};
  const repo = {owner: 'example', repo: 'local-fixture'};
  const installed = () => ({sha: 'e'.repeat(40), digest: 'e'.repeat(64), clean: true});
  const judge = () => standingModule.receiptStanding({directory: '/fictional-clouseau/work', base: 'origin/main', repo, pull, execute, installed});
  // No protected configuration, or one without local_review: there is no receipt to judge.
  assert.deepEqual(await judge(), {applicable: false});
  configured = {version: 2};
  assert.deepEqual(await judge(), {applicable: false});
  configured = {version: 2, local_review: {mode: 'required', keys: []}};
  const seen = [];
  screens.receipt = async given => {seen.push(given); return {ref: 'c'.repeat(40), verified: {human_review: false, record: {snapshot: {fixture: true}}}, bundle: {payload: {reviewer_sha: 'e'.repeat(40)}}};};
  assert.deepEqual(await judge(), {applicable: true, usable: true});
  assert.deepEqual(seen[0].pr, {number: 7, body: 'Body.', user: {login: 'fixture-author'}, head: {sha: 'a'.repeat(40)}, base: {sha: 'b'.repeat(40)}});
  assert.deepEqual(seen[0].engine.sha, 'e'.repeat(40)); assert.equal(seen[0].humanReview, false); assert.deepEqual(seen[0].trust, configured.local_review);
  // Under human_review "signed" a signed review that requires a human stands too.
  configured.local_review.human_review = 'signed';
  screens.receipt = async () => ({ref: 'c'.repeat(40), verified: {human_review: true}});
  assert.deepEqual(await judge(), {applicable: true, usable: true, human_review: true});
  // A receipt that does not verify is unusable with the cause CI shows, and a missing one is `absent`.
  screens.receipt = async () => ({rejected: 'expired', detail: {}});
  const expired = await judge();
  assert.equal(expired.usable, false); assert.equal(expired.cause, 'receipt_expired'); assert.equal(typeof expired.sentence, 'string');
  screens.receipt = async () => ({});
  assert.equal((await judge()).cause, 'receipt_absent');
  // Under binding "diff" the receipt's diff must equal the pull request's, read page by page from GitHub.
  configured.local_review.binding = 'diff';
  screens.receipt = async () => ({ref: 'c'.repeat(40), verified: {human_review: true, record: {snapshot: {fixture: true}}}, bundle: {payload: {reviewer_sha: 'e'.repeat(40)}}});
  const screened = [];
  screens.sources = async given => {screened.push(given); return null;};
  assert.deepEqual(await judge(), {applicable: true, usable: true, binding: 'diff', human_review: true});
  assert.deepEqual(pages, [1, 2].map(page => `repos/example/local-fixture/pulls/7/files?per_page=100&page=${page}`));
  assert.equal(screened[0].files.length, 101); assert.deepEqual(screened[0].snapshot, {fixture: true});
  assert.equal(screened[0].reviewerSha, 'e'.repeat(40));
  assert.deepEqual(screened[0].pr, {number: 7, changed_files: 101, head: {sha: 'a'.repeat(40), repo: {owner: {login: 'example'}, name: 'local-fixture'}}, base: {sha: 'b'.repeat(40)}});
  screens.sources = async given => {given.note('src/last.js'); return 'changed';};
  const changed = await judge();
  assert.equal(changed.usable, false); assert.equal(changed.cause, 'receipt_changed'); assert.match(changed.sentence, /src\/last\.js|changed/);
  screens.receipt = async () => ({ref: 'c'.repeat(40), verified: {human_review: false, record: {snapshot: {}}}, bundle: {payload: {reviewer_sha: 'e'.repeat(40)}}});
  screens.sources = async () => null;
  assert.deepEqual(await judge(), {applicable: true, usable: true, binding: 'diff'});
  assert.ok(gitCalls.every(call => /^(ls-tree origin\/main -- \.github\/clouseau\.json|show origin\/main:\.github\/clouseau\.json)$/.test(call)));
});
