'use strict';
// The real-git case of installation-cli.cjs: publication through real git plumbing to a real local bare repository.
// Integration convention (*.int.spec.cjs): no CI workflow runs this file. src/installation-cli.test.cjs covers the same
// publication on the in-memory git of test/fake-git.cjs and the artifact remote of test/artifact-remote.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {realFixture} = require('../test/bootstrap-cli-fixture.cjs');
const {git} = require('./local-git.cjs');
const cli = require('./installation-cli.cjs');

test('default artifact publication writes a separate local bare-repository tag without changing the reviewed source', () => realFixture(async f => {
  const result = await cli.runReview(f.reviewArgs, f.reviewRuntime);
  const bare = path.join(f.temporary, 'artifacts.git');
  git(f.temporary, ['init', '-q', '--bare', bare]);
  git(f.directory, ['remote', 'set-url', '--push', 'origin', bare]);
  const published = await cli.main(['installation-publish', '--directory', f.directory, '--receipt', result.receipt], f.reviewRuntime);
  assert.match(published.artifact_commit, /^[a-f0-9]{40}$/);
  assert.equal(JSON.parse(git(bare, ['show', `${published.artifact_commit}:clouseau-review.json`])).payload.record.snapshot.head_sha, f.head);
  assert.equal(git(f.directory, ['rev-parse', 'HEAD']).trim(), f.head);
  assert.equal(git(f.directory, ['status', '--porcelain']), '');
}));
