'use strict';
// Real-Git cases moved out of the CI unit gate (src/*.test.cjs). Integration-convention file: no CI workflow runs it.

// Receipt verification under the protected local_review.binding setting. Kept apart from local-receipt.test.cjs so a change here does not resend that file as review evidence.
const {test} = require('node:test');

const assert = require('node:assert/strict');
const {fixture} = require('../test/local-review-fixture.cjs');
const {verifySources} = require('./local-receipt.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const fs = require('node:fs');
const path = require('node:path');

test('binding "diff": the live lockfile summary must equal the signed one whatever revision it names, and a substituted summary is still rejected', async () => {
  const fs = require('node:fs'); const path = require('node:path');
  const {repository} = require('../test/local-git-fixture.cjs');
  const {git, collectLocal} = require('./local-git.cjs');
  const lockfixture = require('../test/fixtures/lockfiles.cjs');
  await repository(async f => {
    fs.writeFileSync(path.join(f.directory, 'package-lock.json'), lockfixture.npmHead());
    fs.rmSync(path.join(f.directory, 'go.sum'));
    fs.writeFileSync(path.join(f.directory, 'Pipfile.lock'), '{"_meta":{},"default":{"tool":{"version":"==1.0.0","hashes":["sha256:a"]}}}\n');
    git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'chore: dependencies']);
    const {snapshot} = collectLocal({...f, request: 'Update dependencies.', technical: {}});
    const live = {};
    const serve = async args => {
      const key = `${args.ref}:${args.path}`;
      if (live[key] !== undefined) return live[key];
      let text;
      try { text = git(f.directory, ['show', key]); } catch { throw Object.assign(new Error('Not Found'), {status: 404}); }
      return {data: {encoding: 'base64', content: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text)}};
    };
    const github = {rest: {repos: {getContent: serve}}};
    const repo = {owner: 'example', repo: 'local-fixture'};
    const pr = {changed_files: snapshot.files.length, base: {sha: snapshot.base_sha},
      head: {sha: snapshot.head_sha, repo: {owner: {login: 'example'}, name: 'local-fixture'}}};
    const files = require('../test/hosted-files.cjs').hostedFiles(snapshot).map(file => /(?:package-lock\.json|Pipfile\.lock|go\.sum)$/.test(file.filename) ? {...file, patch: undefined} : file);
    const options = {github, repo, pr, files, snapshot, config: {readme: 'README.md', repository_policy: 'AGENTS.md'}};
    await verifySources(options);
    // Under binding "diff" the summary of the live change must equal the signed one, whatever revision it names: an
    // update that leaves the lockfiles unchanged keeps it, and the same recomputation still rejects a substituted summary.
    git(f.directory, ['commit', '-q', '--allow-empty', '-m', 'chore: an update that changes no file']);
    const moved = {...pr, head: {...pr.head, sha: git(f.directory, ['rev-parse', 'HEAD']).trim()}};
    const diffBound = {...options, pr: moved, config: {...options.config, local_review: {binding: 'diff'}}};
    await verifySources(diffBound);
    await assert.rejects(verifySources({...options, pr: moved}), /execution receipt/);
    const [id, source] = Object.entries(snapshot.sources).find(([, item]) => item.kind === 'lockfile-summary' && item.path === 'package-lock.json');
    const removedId = Object.entries(snapshot.sources).find(([, item]) => item.kind === 'lockfile-summary' && item.path === 'go.sum')[0];
    assert.ok(removedId);
    const mutate = change => { const copy = structuredClone(snapshot); change(copy, copy.sources[id]); return copy; };
    // A fabricated summary that hides a dependency swap is not the summary of the repository bytes.
    await assert.rejects(verifySources({...diffBound, snapshot: mutate((copy, item) => { item.content = item.content.replaceAll('RISK[', 'info['); })}), /differs from the repository lockfiles/);
  }, directory => {
    fs.writeFileSync(path.join(directory, 'package-lock.json'), lockfixture.npmBase());
    fs.writeFileSync(path.join(directory, 'go.sum'), 'example.com/mod v1.0.0 h1:abc=\n');
  });
});
