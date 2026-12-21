'use strict';

// Receipt verification under the protected local_review.binding setting. Kept apart from local-receipt.test.cjs so a change here does not resend that file as review evidence.
const {test} = require('node:test');

const assert = require('node:assert/strict');
const {fixture} = require('../test/local-review-fixture.cjs');
const {issueReceipt, verifyReceipt, validateTrust, verifySources, screenSources} = require('./local-receipt.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const path = require('node:path');

test('binding "diff": the signed revisions stand in for the live ones, full-file sources are not compared, and the diff decides', async () => {
  const f = await fixture();
  assert.doesNotThrow(() => validateTrust({...f.trust, binding: 'diff'}));
  for (const binding of ['tree', '', null, true]) assert.throws(() => validateTrust({...f.trust, binding}), /binding must be "diff"/);
  const trust = {...f.trust, binding: 'diff'};
  const bundle = issueReceipt(f.issue);
  const moved = {...f.expected, trust, headSha: 'd'.repeat(40), baseSha: 'e'.repeat(40)};
  assert.equal(verifyReceipt(bundle, moved).decision, 'auto_approve');
  // Without the binding the same move is today's refusal.
  assert.throws(() => verifyReceipt(bundle, {...moved, trust: f.trust}), error => error.reason === 'revision_head');
  // The signed revisions must still be commit ids, and every other binding still holds.
  const forged = structuredClone(bundle.payload); forged.record.snapshot.head_sha = 'not-a-sha';
  assert.throws(() => verifyReceipt({...bundle, payload: forged}, moved), /signature|changed/);
  for (const [name, value] of Object.entries({repository: 'example/other', configDigest: '0'.repeat(64), policyDigest: '0'.repeat(64), author: 'someone-else'})) {
    assert.throws(() => verifyReceipt(bundle, {...moved, [name]: value}), /changed|PR author/, name);
  }
  const files = hostedFiles(f.snapshot);
  const reads = [];
  // The live base serves the repository's contracts; `liveContract` replaces one of them to model a base that changed it.
  const signedContract = path => Object.values(f.snapshot.sources).find(source => source.kind === 'contract' && source.path === path).content;
  let liveContract = {};
  const github = {rest: {repos: {getContent: async args => {
    reads.push(args);
    if (args.ref === 'e'.repeat(40)) {
      const text = liveContract[args.path] ?? signedContract(args.path);
      return {data: {encoding: 'base64', content: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text)}};
    }
    return f.github.rest.repos.getContent(args);
  }}}};
  const pr = {changed_files: 1, base: {sha: 'e'.repeat(40)}, head: {sha: 'd'.repeat(40), repo: {owner: {login: f.repo.owner}, name: f.repo.repo}}};
  const options = {github, repo: f.repo, pr, files, snapshot: f.snapshot, config: {readme: 'README.md', repository_policy: '.github/clouseau.md', local_review: {binding: 'diff'}}};
  await verifySources(options);
  assert.deepEqual(reads.map(item => `${item.ref}:${item.path}`).sort(), [`${'e'.repeat(40)}:.github/clouseau.md`, `${'e'.repeat(40)}:README.md`],
    'only the repository contracts are read, at the live base; no other signed full-file source is fetched');
  // A base that changed either contract voids the receipt and names the file.
  for (const changed of ['README.md', '.github/clouseau.md']) {
    liveContract = {[changed]: `${signedContract(changed)}\nA rule added on the base.\n`};
    await assert.rejects(verifySources(options), error => error.reason === 'source' && error.detail?.file === changed && /contract changed on the live base/.test(error.message), changed);
    // The screen CI and refresh use names it to the caller, so the notice says which contract changed (#243).
    const named = [];
    assert.equal(await screenSources({...options, note: file => named.push(file)}), 'source', changed);
    assert.deepEqual(named, [changed]);
  }
  liveContract = {'README.md': {symlink: true}};
  github.rest.repos.getContent = async args => {
    reads.push(args);
    if (args.ref === 'e'.repeat(40) && args.path === 'README.md') return {data: {type: 'symlink', target: signedContract('README.md')}};
    if (args.ref === 'e'.repeat(40)) return {data: {encoding: 'base64', content: Buffer.from(signedContract(args.path)).toString('base64')}};
    return f.github.rest.repos.getContent(args);
  };
  await verifySources(options);
  liveContract = {};
  // Today the same live revisions refuse the signed sources.
  await assert.rejects(verifySources({...options, config: {...options.config, local_review: {}}}), /outside exact repository revisions|evidence omitted/);
  // The diff still decides, and the evidence must still be bound to the signed revisions.
  await assert.rejects(verifySources({...options, files: [{...files[0], patch: `${files[0].patch}\n+extra`}]}), error => error.code === 'RECEIPT_PATCH_MISMATCH');
  const verification = structuredClone(f.snapshot); verification.sources.verification.ref = 'd'.repeat(40);
  await assert.rejects(verifySources({...options, snapshot: verification}), /execution receipt/);
  const foreign = structuredClone(f.snapshot); const key = Object.keys(foreign.sources).find(id => id.endsWith(':src/upload.test.js')); foreign.sources[key].ref = 'd'.repeat(40);
  await assert.rejects(verifySources({...options, snapshot: foreign}), /outside exact repository revisions/);
  const substituted = structuredClone(f.snapshot); substituted.files[0].head_source = substituted.files[0].base_source;
  await assert.rejects(verifySources({...options, snapshot: substituted}), /substituted/);
  // An installation receipt is never diff-bound.
  await assert.rejects(verifySources({...options, installation: {comment_id: 1}}), /./);
});
