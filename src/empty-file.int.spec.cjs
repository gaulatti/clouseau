'use strict';

// Integration spec (empty-file.int.spec.cjs): it creates a real git repository in a temporary directory and collects it
// with the local collector, so it is named by the integration convention and no CI workflow or script runs it. The unit
// counterpart in empty-file.test.cjs mocks git and the filesystem for the rest of the empty-file behaviour.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {repository} = require('../test/local-git-fixture.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const {git, collectLocal} = require('./local-git.cjs');
const {verifySources} = require('./local-receipt.cjs');
const {ReceiptPatchMismatch} = require('./receipt-patch.cjs');

test('a signed local review of a real empty added file verifies against the hosted file list without a patch', () => repository(async f => {
  fs.mkdirSync(path.join(f.directory, 'pkg'));
  fs.writeFileSync(path.join(f.directory, 'pkg/__init__.py'), '');
  fs.writeFileSync(path.join(f.directory, 'pkg/mod.py'), 'x = 1\n');
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'feat: add package']);
  const {snapshot} = collectLocal({...f, request: 'Add the package.', technical: {}});
  const empty = snapshot.files.find(file => file.path === 'pkg/__init__.py');
  assert.equal(snapshot.sources[empty.head_source].content, '');
  assert.ok(!empty.patch.includes('@@'));
  const files = hostedFiles(snapshot);
  assert.equal(files.find(file => file.filename === 'pkg/__init__.py').patch, undefined, 'GitHub reports no patch for an empty added file');
  const blob = (ref, name) => git(f.directory, ['show', `${ref}:${name}`]);
  const github = {rest: {repos: {getContent: async ({path: name, ref}) => {
    const text = blob(ref, name);
    return {data: {type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64'), size: text.length}};
  }}}};
  const pr = {changed_files: files.length, base: {sha: snapshot.base_sha}, head: {sha: snapshot.head_sha, repo: {owner: {login: 'example'}, name: 'local-fixture'}}};
  const options = {github, repo: {owner: 'example', repo: 'local-fixture'}, pr, files, snapshot, config: {readme: 'README.md', repository_policy: 'AGENTS.md'}};
  await verifySources(options);
  const claimed = files.map(file => (file.filename === 'pkg/__init__.py' ? {...file, patch: '@@ -0,0 +1 @@\n+import os'} : file));
  await assert.rejects(verifySources({...options, files: claimed}), ReceiptPatchMismatch);
  fs.writeFileSync(path.join(f.directory, 'pkg/__init__.py'), 'import os\n');
  git(f.directory, ['commit', '-qam', 'feat: fill the package']);
  const filled = collectLocal({...f, request: 'Fill the package.', technical: {}}).snapshot;
  assert.ok(filled.files.find(file => file.path === 'pkg/__init__.py').patch.includes('@@'));
}));
