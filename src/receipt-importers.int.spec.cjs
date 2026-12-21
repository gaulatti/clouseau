'use strict';

// Integration: discovery runs against this repository's own layout and files, read from the checkout. No CI workflow runs it;
// the mocked unit tests of the same discovery are in receipt-importers.test.cjs. Run with: node --test src/receipt-importers.int.spec.cjs

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {approvalHold, coveringTests, isTestPath} = require('./acceptance.cjs');
const {supplyTests} = require('./acceptance-sources.cjs');

const root = path.join(__dirname, '..');
const HEAD = 'a'.repeat(40), BASE = 'b'.repeat(40);
function listing(directory) {
  return fs.readdirSync(path.join(root, directory)).filter(name => fs.statSync(path.join(root, directory, name)).isFile())
    .map(name => ({type: 'blob', path: `${directory}/${name}`, size: fs.statSync(path.join(root, directory, name)).size}));
}
const tree = [...listing('src'), ...listing('test')];
let reads = 0;
const github = {rest: {git: {getTree: async () => ({data: {truncated: false, tree}})}, repos: {getContent: async ({path: file}) => {
  reads++;
  const content = fs.readFileSync(path.join(root, file), 'utf8');
  return {data: {content: Buffer.from(content).toString('base64'), encoding: 'base64', size: content.length}};
}}}};
const repo = {owner: 'gaulatti', repo: 'clouseau'};

// What the local reviewer fetched: only the changed production files at the head revision.
function localSnapshot(changed) {
  const sources = Object.fromEntries(changed.map((file, index) => [`head:${file}`, {path: file, ref: HEAD, kind: 'source', authority: 'untrusted', content: fs.readFileSync(path.join(root, file), 'utf8')}]));
  sources['local-request'] = {path: 'local-request', ref: 'r', kind: 'requirement', authority: 'untrusted', content: 'x'};
  return {base_sha: BASE, head_sha: HEAD, head_repository: repo, sources, paths: changed,
    files: changed.map(file => ({path: file, status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b'}))};
}
const gates = {gates: [{name: 'test_integrity', state: 'satisfied'}, {name: 'review_completeness', state: 'satisfied'}]};

test("this repository's own CommonJS tests are found as importers for a signed local receipt (the #148 hold)", async () => {
  const changed = ['src/acceptance-controller.cjs', 'src/base-reconcile.cjs'];
  const local = localSnapshot(changed);
  assert.equal(approvalHold(gates, local), `no supplied test imports changed production code: ${changed.join(', ')}`, 'reproduced: the local snapshot alone holds');
  const discovered = structuredClone(local);
  await supplyTests({github, repo, snapshot: discovered, files: discovered.files.map(file => ({filename: file.path, status: file.status})), baseSha: BASE, headSha: HEAD});
  assert.equal(approvalHold(gates, discovered), null, 'with the shared discovery the receipt is held by the same rule as hosted CI, and passes');
  const covering = coveringTests(discovered);
  for (const file of changed) assert.ok(covering[file].length > 0 && covering[file].every(test => isTestPath(test)), `${file} is covered by ${covering[file]}`);
  assert.ok(reads < 120, `lazy and bounded: ${reads} reads`);
  assert.equal(local.test_imports, undefined, 'the signed record itself is not altered');
});
