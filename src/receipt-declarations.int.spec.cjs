'use strict';
// Compatibility declarations under the protected local_review.binding "diff": compared by what they declare, not by their bytes.
// Kept apart from receipt-patch.test.cjs and local-receipt-binding.test.cjs so a change here does not resend those files as review evidence.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {ReceiptPatchMismatch, withoutDeclarations, verifyPatches} = require('./receipt-patch.cjs');
const {verifySources} = require('./local-receipt.cjs');

const HUNK = '@@ -1,2 +1,2 @@\n context\n-old\n+new';
const name = digit => `compat/declarations/${digit.repeat(64)}.json`;
const declaration = (decision, changes) => `${JSON.stringify({version: 1, decision, changes}, null, 2)}\n`;
const change = (file, sha = 'a', mode = 0) => ({path: file, mode, sha256: sha === null ? null : sha.repeat(64)});
// A file added whole, as GitHub reports it: one hunk whose every line is added.
const added = text => {
  const lines = text.replace(/\n$/, '').split('\n');
  return `@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}`;
};
const signedOf = (...files) => ({files: files.map(([file, status, patch]) => ({path: file, status, patch})), paths: files.map(([file]) => file).sort()});
const live = (filename, status, patch) => ({filename, status, patch});
const mismatch = (run, file) => assert.throws(run, error => error instanceof ReceiptPatchMismatch && error.path === file);
const SOURCE = ['src/policy.cjs', 'modified', HUNK];

test('end to end: verifySources keeps a re-declared receipt only under binding "diff", and the bytes of anything else still count', async () => {
  const {repository} = require('../test/local-git-fixture.cjs');
  const {git, collectLocal} = require('./local-git.cjs');
  await repository(async f => {
    fs.mkdirSync(path.join(f.directory, 'compat/declarations'), {recursive: true});
    const declared = declaration('compatible', [change('src/handler.js')]);
    fs.writeFileSync(path.join(f.directory, name('1')), declared);
    git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'chore(compat): declare']);
    const {snapshot} = collectLocal({...f, request: 'Reject missing input.', technical: {}});
    const serve = async args => {
      let text;
      try {text = git(f.directory, ['show', `${args.ref}:${args.path}`]);} catch {throw Object.assign(new Error('Not Found'), {status: 404});}
      return {data: {encoding: 'base64', content: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text)}};
    };
    const github = {rest: {repos: {getContent: serve}}};
    const files = require('../test/hosted-files.cjs').hostedFiles(snapshot);
    const pr = {changed_files: files.length, base: {sha: snapshot.base_sha}, head: {sha: snapshot.head_sha, repo: {owner: {login: 'example'}, name: 'local-fixture'}}};
    const config = {readme: 'README.md', repository_policy: 'AGENTS.md'};
    const options = {github, repo: {owner: 'example', repo: 'local-fixture'}, pr, files, snapshot, config};
    const diff = {...options, config: {...config, local_review: {binding: 'diff'}}};
    await verifySources(options);
    await verifySources(diff);
    // The merge of the base pinned new content: the declaration is replaced by one under a new name with a new digest.
    const redeclared = files.map(file => file.filename === name('1') ?
      live(name('2'), 'added', added(declaration('compatible', [change('src/handler.js', 'f')]))) : file);
    await verifySources({...diff, files: redeclared});
    // Without the binding nothing changed: the receipt covers the declaration's bytes, as before.
    await assert.rejects(verifySources({...options, files: redeclared}), /inventory/);
    // A forged verdict and a re-covered file void it under the binding too; so does any byte of the source.
    for (const changes of [[change('src/handler.js', 'f'), change('src/new.js')], []]) {
      const forged = files.map(file => file.filename === name('1') ? live(name('2'), 'added', added(declaration('compatible', changes.length ? changes : [change('src/other.js')]))) : file);
      await assert.rejects(verifySources({...diff, files: forged}), ReceiptPatchMismatch);
    }
    const flipped = files.map(file => file.filename === name('1') ? live(name('2'), 'added', added(declaration('incompatible', [change('src/handler.js', 'f')]))) : file);
    await assert.rejects(verifySources({...diff, files: flipped}), ReceiptPatchMismatch);
    const edited = redeclared.map(file => file.filename === 'src/handler.js' ? {...file, patch: `${file.patch}\n+// edited`} : file);
    await assert.rejects(verifySources({...diff, files: edited}), ReceiptPatchMismatch);
    // The pull request's own file count is still the whole list, declarations included.
    await assert.rejects(verifySources({...diff, files: redeclared, pr: {...pr, changed_files: files.length - 1}}), /inventory/);
  });
});
