'use strict';
// Integration spec: the cases below run real Git in temporary repositories or otherwise need real files, so they are named by
// the integration convention and no CI workflow or script runs them. The CI unit counterparts stay in src/engine-pin.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const pinning = require('./engine-pin.cjs');

const {write, installedCache} = require('../test/engine-cache-fixture.cjs');

test('only an unmodified checkout the installer made from its own source, with the recorded bytes, is runnable', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-pin-cache-'));
  try {
    const {cache, checkout, pin, origin} = installedCache(root);
    assert.equal(pinning.verifiedRevision(cache, pin), checkout);
    assert.throws(() => pinning.verifiedRevision(cache, {...pin, reviewer_sha: 'c'.repeat(40)}), /not in the local cache.*--engine latest/);
    assert.throws(() => pinning.verifiedRevision(cache, {...pin, reviewer_digest: 'd'.repeat(64)}), /different from the verified engine bytes/);
    // A checkout that is not a worktree of the cached source is refused even if it is clean and the right revision.
    const sha = pin.reviewer_sha;
    fs.rmSync(checkout, {recursive: true}); git(root, ['clone', '-q', origin, checkout]);
    assert.throws(() => pinning.verifiedRevision(cache, pin), /not an unmodified installation/);
    // A modified or wrong-revision checkout is refused.
    fs.rmSync(checkout, {recursive: true}); git(cache, ['--git-dir', path.join(cache, 'source.git'), 'worktree', 'prune']);
    git(cache, ['--git-dir', path.join(cache, 'source.git'), 'worktree', 'add', '-q', '--detach', checkout, sha]);
    assert.equal(pinning.verifiedRevision(cache, pin), checkout);
    write(path.join(checkout, 'src/a.cjs'), 'tampered');
    assert.throws(() => pinning.verifiedRevision(cache, pin), /not an unmodified installation/);
    git(checkout, ['checkout', '-q', '--', '.']);
    git(checkout, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'moved']);
    assert.throws(() => pinning.verifiedRevision(cache, pin), /not an unmodified installation/);
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});
