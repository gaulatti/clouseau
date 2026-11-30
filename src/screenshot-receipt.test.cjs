'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {repository} = require('../test/local-git-fixture.cjs');
const fixture = require('../test/fixtures/screenshots.cjs');
const {git, collectLocal, gitContents} = require('./local-git.cjs');
const {imageSource} = require('./screenshot-evidence.cjs');
const {verifySources} = require('./local-receipt.cjs');
const {verifyPatches, ReceiptPatchMismatch} = require('./receipt-patch.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');

const REPO = {owner: 'example', repo: 'local-fixture'};
const blue = fixture.png({raw: Buffer.concat(Array.from({length: 16}, () => Buffer.from([0, ...Array.from({length: 48}, (_, col) => col % 3 === 2 ? 255 : 0)])))});

// A screenshot that exists at the base and is replaced at the head: the signed snapshot holds an image source at each revision.
const withReplacedScreen = run => repository(async f => {
  fs.writeFileSync(path.join(f.directory, 'screen.png'), blue);
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'docs: replace visual evidence']);
  const {snapshot} = collectLocal({...f, request: 'Replace the visual example.', technical: {}, screenshots: true});
  await run({f, snapshot});
}, directory => {
  fs.writeFileSync(path.join(directory, 'screen.png'), fixture.png());
});

const prFor = snapshot => ({changed_files: snapshot.files.length, base: {sha: snapshot.base_sha},
  head: {sha: snapshot.head_sha, repo: {owner: {login: REPO.owner}, name: REPO.repo}}});
const pictured = files => files.map(file => file.filename === 'screen.png' ? {...file, patch: undefined} : file);

test('a replaced screenshot signs the base and head image and verification reads each from its own revision', () => withReplacedScreen(async ({f, snapshot}) => {
  const base = snapshot.sources[`${snapshot.base_sha}:screen.png`]; const head = snapshot.sources[`${snapshot.head_sha}:screen.png`];
  assert.equal(base.kind, 'image'); assert.equal(head.kind, 'image');
  assert.notEqual(base.image.blob_sha, head.image.blob_sha);
  const github = gitContents(f.directory);
  const files = pictured(hostedFiles(snapshot));
  const options = {github, repo: REPO, pr: prFor(snapshot), files, snapshot, config: {readme: 'README.md', repository_policy: 'AGENTS.md'}};
  await verifySources(options);
  // The base image is read at the live base commit, in the base repository, never from the head.
  const reads = [];
  const serve = github.rest.repos.getContent;
  github.rest.repos.getContent = async args => {if (args.path === 'screen.png') reads.push(args.ref); return serve(args);};
  await verifySources(options);
  assert.deepEqual(reads.sort(), [snapshot.base_sha, snapshot.head_sha].sort());
  // Serving the head's pixels for the base revision must be refused: the signed base image is not the repository's.
  github.rest.repos.getContent = async args => args.path === 'screen.png' && args.ref === snapshot.base_sha ?
    serve({...args, ref: snapshot.head_sha}) : serve(args);
  await assert.rejects(verifySources(options), /signed screenshot differs from repository bytes/);
  // The same bytes attributed to a revision that is neither the base nor the head are refused as misattributed.
  const mislabeled = structuredClone(snapshot);
  mislabeled.sources[`${snapshot.base_sha}:screen.png`].ref = 'c'.repeat(40);
  await assert.rejects(verifySources({...options, github: gitContents(f.directory), snapshot: mislabeled}), /invalid screenshot source attribution/);
}));

test('a signed screenshot is bound to the live file status and shows no live text', () => withReplacedScreen(async ({snapshot}) => {
  const files = pictured(hostedFiles(snapshot));
  assert.doesNotThrow(() => verifyPatches({snapshot, files}));
  assert.doesNotThrow(() => verifyPatches({snapshot, files, binding: 'diff'}));
  // GitHub reporting the image under a different status than the one signed is a mismatch.
  const renamed = files.map(file => file.filename === 'screen.png' ? {...file, status: 'removed'} : file);
  assert.throws(() => verifyPatches({snapshot, files: renamed}), ReceiptPatchMismatch);
  // A text patch where the signed evidence is a picture means the live change is not the one that was signed.
  const invented = files.map(file => file.filename === 'screen.png' ? {...file, patch: '@@ -1 +1 @@\n-a\n+b'} : file);
  assert.throws(() => verifyPatches({snapshot, files: invented}), ReceiptPatchMismatch);
  assert.throws(() => verifyPatches({snapshot, files: invented, binding: 'diff'}), ReceiptPatchMismatch);
}));
