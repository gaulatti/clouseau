'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {options, stateDirectory, initializeIdentity, installation, main, reviewStatus} = require('./local-cli.cjs');

test('CLI argument and identity setup are explicit and never return private material', async t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-identity-fixture-'));
  try {
    assert.equal(options(['review', '--directory', 'fixture']).directory, 'fixture');
    for (const argv of [['review', '--unknown', 'a'], ['review', '--directory'], ['review', 'directory', 'a'],
      ['review', '--directory', 'a', '--directory', 'b']]) assert.throws(() => options(argv), /Invalid/);
    assert.throws(() => initializeIdentity(state, 'invalid/user'), /actor/);
    assert.throws(() => initializeIdentity(state), /actor/);
    const identity = initializeIdentity(state, 'fixture-author');
    assert.equal(identity.public_identity.github_actor, 'fixture-author');
    assert.ok(!JSON.stringify(identity).includes('PRIVATE KEY'));
    assert.equal(fs.statSync(identity.identity_file).mode & 0o777, 0o600);
    // External action bundles have no .git metadata. Exercise the Git boundary against an in-memory git, independently of
    // the engine's location; the same check on a real repository is not run by CI.
    const expectedSha = 'c'.repeat(40);
    let dirty = false;
    t.mock.method(require('node:child_process'), 'execFileSync', (program, args) => {
      assert.equal(program, 'git');
      assert.equal(args[0], '-C');
      const command = args.slice(2);
      if (command[0] === 'rev-parse') return `${expectedSha}\n`;
      assert.deepEqual(command, ['status', '--porcelain']);
      return dirty ? ' M uncommitted\n' : '';
    });
    assert.equal(installation().sha, expectedSha); assert.equal(installation().clean, true);
    dirty = true;
    assert.equal(installation().clean, false);
    t.mock.restoreAll();
    assert.ok(stateDirectory().endsWith('/.local/share/clouseau'));
    const initialized = await main(['init-identity'], {identityDirectory: state, execute: () => 'fixture-author\n'});
    assert.equal(initialized.public_identity.github_actor, 'fixture-author');
    t.mock.method(require('node:child_process'), 'execFileSync', (program, args) => {
      assert.equal(program, 'gh'); assert.deepEqual(args, ['api', 'user', '--jq', '.login']); return 'fixture-author\n';
    });
    assert.equal((await main(['init-identity'], {identityDirectory: state})).public_identity.github_actor, 'fixture-author');
    t.mock.restoreAll();
    await assert.rejects(main(['unknown']), /Usage/);
  } finally {fs.rmSync(state, {recursive: true, force: true});}
});

test('quality scope never presents absent historical local verification as a technical pass', () => {
  const summary = reviewStatus();
  assert.equal(summary.decision_scope, 'review_reuse_only');
  assert.equal(summary.local_verification.commands, 'unavailable');
  assert.deepEqual(summary.local_verification.coverage, {status: 'unavailable', passed: false});
  assert.equal(summary.independent_ci_required, true);
  assert.equal(summary.merge_authority, false);
});
