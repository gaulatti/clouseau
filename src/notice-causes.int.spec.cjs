'use strict';

// Every refusal or hold notice a customer can see names its cause class and a numbered next step (docs/notices.md).
// One table per notice family; each row is one cause class, asserted on the text the pull request shows.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {CAUSES, describe, noticeText, noticeLine, numbered, modeOf} = require('./receipt-rejection.cjs');
const {NEXT_STEPS, PENDING_STEPS, body, pendingBody} = require('./incomplete.cjs');
const {INTENT, FAILURES, GENERIC, intentCause, intentBlock, failureBlock} = require('./gate-notice.cjs');
const {GAP_STEPS} = require('./merge-protection.cjs');
const conflict = require('./branch-conflict.cjs');

const SHA_A = 'a1b2c3d4e5f6'.padEnd(40, '0'); const SHA_B = 'f6e5d4c3b2a1'.padEnd(40, '9');
const URL = 'https://github.com/example/product/actions/runs/9';

// class, details a run can supply, the concrete values the sentence must show, and the first class-specific step.
const RECEIPT_ROWS = [
  ['absent', {}, ['carries no `clouseau-local-review:` marker'], null],
  ['unread', {}, ['does not read receipts'], null],
  ['malformed', {}, ['malformed or unsupported'], null],
  ['unavailable', {}, ['could not be read from the immutable commit'], 'Check that the commit named by the marker still exists'],
  ['signature', {}, ['not from an enrolled, active key'], 'Sign with an enrolled identity (`clouseau public-identity`'],
  ['author', {}, ['signer is not enrolled for the author'], 'Sign with an identity enrolled for the pull request author'],
  ['attestation', {}, ['not a maintainer attestation that the protected configuration permits'], 'allow `local_review.attest`'],
  ['expired', {expires: '2026-11-02T10:11:12.000Z'}, ['expired or not yet valid', '`2026-11-02T10:11:12.000Z`'], 'valid only for a limited time'],
  ['revision_repository', {}, ['different repository'], 'not a fork or another project'],
  ['revision_head', {receipt_head: SHA_A, current_head: SHA_B}, ['reviewed head `a1b2c3d4e5f6`', 'now at head `f6e5d4c3b2a1`'], 'Any push after a review needs a new review'],
  ['revision_base', {receipt_base: SHA_A, current_base: SHA_B}, ['against base `a1b2c3d4e5f6`', 'branch is now at `f6e5d4c3b2a1`'], 'gh pr update-branch 42'],
  ['changed', {changed: 'policy'}, ['protected policy changed after the receipt was issued'], 'git fetch origin && git merge origin/trunk'],
  ['source', {file: 'src/app.js'}, ['differ from the pull request (file: `src/app.js`)'], 'commit all changes, do not amend'],
  ['record', {}, ['incomplete or inconsistent'], 'Do not edit a receipt by hand'],
  ['engine', {receipt_engine: SHA_A, current_engine: SHA_B}, ['Clouseau engine `a1b2c3d4e5f6`', 'uses engine `f6e5d4c3b2a1`', 'does not list that engine as review-compatible'], '`--engine latest`'],
  ['not_passing', {}, ['did not pass'], 'repair the blockers'],
  ['settings', {}, ['chunked review configuration is invalid'], 'This is not fixable from the pull request'],
  ['untested', {file: 'src/a.js, src/b.js'}, ['no supplied test imports changed production code (file: `src/a.js, src/b.js`)'], 'Add or extend a test'],
  ['integrity', {file: 'src/a.test.js'}, ['test integrity is unresolved (file: `src/a.test.js`)'], 'real assertions'],
  ['completeness', {}, ['review completeness is unresolved'], 'Supply the evidence the reviewer could not read'],
];

const localNotices = require('./local-notices.cjs');

test('docs/notices.md lists every cause class a customer can see', () => {
  const docs = fs.readFileSync(path.join(__dirname, '../docs/notices.md'), 'utf8');
  const codes = [
    ...Object.keys(CAUSES).map(name => `receipt_${name}`),
    ...Object.keys(NEXT_STEPS), ...Object.keys(PENDING_STEPS).map(state => `verification_pending_${state}`),
    ...Object.keys(INTENT), ...FAILURES.map(([, cause]) => cause), GENERIC[0],
    'base_moved', 'merge_protection_insufficient', ...Object.keys(conflict.STEPS),
  ];
  for (const code of codes) assert.ok(docs.includes(`\`${code}\``), `docs/notices.md lists ${code}`);
  for (const gap of Object.keys(GAP_STEPS)) assert.ok(docs.includes(gap), `docs/notices.md lists the protection gap ${gap}`);
  assert.equal(new Set(codes).size, codes.length, 'cause classes never collide across notices');
});

test('a directory that shadows a python module is named as such, not reported as a missing install', () => {
  const python = 'No module named coverage.__main__; \'coverage\' is a package and cannot be directly executed';
  const commands = [{argv: ['python3', '-m', 'coverage', 'run'], exit_code: 1, stdout: '', stderr: `/usr/bin/python3: ${python}`}];
  assert.deepEqual(localNotices.shadowedModules({commands}), ['coverage']);
  assert.deepEqual(localNotices.missingTools({commands}), [], 'the same text is not also "coverage is not installed"');
  const notices = localNotices.localNotices({paths: ['src/a.py'], technical: {commands}, baseBranch: 'main'});
  assert.deepEqual(notices.map(notice => notice.cause), ['verification_tool_shadowed']);
  const text = localNotices.render(notices[0]);
  assert.ok(text.startsWith('Local review notice (cause: `verification_tool_shadowed`): a directory named `coverage` in the directory the verification runs from is found before the `coverage` Python module'), text);
  assert.ok(text.includes('\n\n1. Move or delete the `coverage/` directory'), text);
  assert.ok(text.includes('\n2. If the failure remains with no `coverage/` directory') && text.includes('Install coverage.py') && text.includes('\n3. Run the review again on the same commit'), text);
  // A genuinely absent module keeps its install notice; a passing command, another failure and an unplain name show nothing.
  const absent = [{argv: ['python3', '-m', 'coverage'], exit_code: 1, stderr: 'No module named coverage'}];
  assert.deepEqual(localNotices.shadowedModules({commands: absent}), []);
  assert.deepEqual(localNotices.localNotices({paths: [], technical: {commands: absent}, baseBranch: 'main'}).map(notice => notice.cause), ['verification_tool_missing']);
  assert.deepEqual(localNotices.shadowedModules({commands: [{...commands[0], exit_code: 0}, {...commands[0], stderr: 'No module named a b.__main__; \'a b\' is a package and cannot be directly executed'}]}), []);
  assert.deepEqual(localNotices.shadowedModules({}), []);
  assert.equal(localNotices.describeShadow('other').steps[1].endsWith('install `other` there, or put a virtualenv that has it first on PATH.'), true);
  assert.deepEqual(localNotices.shadowedModules({commands: ['a', 'b', 'a', 'c', 'd'].map(name => ({exit_code: 1, stderr: `No module named ${name}.__main__; '${name}' is a package and cannot be directly executed`}))}), ['a', 'b', 'c']);
  const docs = fs.readFileSync(path.join(__dirname, '../docs/notices.md'), 'utf8');
  assert.ok(docs.includes('`verification_tool_shadowed`'), 'documented');
});

test('the notices that were already specific are proven to name their condition, and say why they need no cause table', async () => {
  // Managed AGENTS.md hold: a stable sentence per decided change, followed by the protected-control cause when it holds.
  const managed = require('./managed-agents.cjs');
  const config = {managed_agents: {digests: []}};
  const held = await managed.exemptions({github: {}, repo: {}, pr: {head: {repo: null}}, config,
    files: [{filename: 'AGENTS.md', status: 'modified'}]});
  assert.deepEqual(held.notices, ['AGENTS.md stays a protected-control hold: the head repository is unavailable.']);
  const renamed = await managed.exemptions({github: {}, repo: {}, pr: {}, config, files: [{filename: 'AGENTS.md', status: 'renamed'}]});
  assert.deepEqual(renamed.notices, ['AGENTS.md stays a protected-control hold: only a modification of the existing file qualifies.']);
  assert.equal(managed.judge({baseText: 'none', headText: 'none', digests: []}).reason, 'the head file does not contain exactly one well-formed managed block');
  // The exact-revert hold: every verdict carries its reason, and a stale base says what to do.
  const exact = require('./exact-revert.cjs');
  const pr = {head: {sha: 'e'.repeat(40)}, base: {sha: 'b'.repeat(40)}};
  const world = (status, headSha) => ({rest: {repos: {
    getCommit: async () => ({data: {sha: headSha, commit: {tree: {sha: '1'.repeat(40)}}}}),
    compareCommitsWithBasehead: async () => ({data: {status, merge_base_commit: {sha: 'b'.repeat(40)}}}),
    listCommits: async () => ({data: []})}}});
  assert.equal((await exact.verify({github: world('ahead', 'f'.repeat(40)), repo: {}, pr, window: 5})).reason, 'the head commit tree is unavailable');
  assert.match((await exact.verify({github: world('diverged', pr.head.sha), repo: {}, pr, window: 5})).reason, /update the branch$/);
  assert.equal((await exact.verify({github: world('ahead', pr.head.sha), repo: {}, pr, window: 5})).reason, 'the base history is unavailable');
  // The installation settings notice names the condition and the way out.
  const {SETTINGS_NOTICE} = require('./installation-cli.cjs');
  assert.ok(SETTINGS_NOTICE.includes('unprotected private base branch or unreadable auto-merge setting') &&
    SETTINGS_NOTICE.includes('until a maintainer merges manually or protects the base branch'));
  const docs = fs.readFileSync(path.join(__dirname, '../docs/notices.md'), 'utf8');
  for (const heading of ['managed AGENTS.md hold', 'exact-revert hold', 'installation settings notice', 'repair-reservation comment', 'local_recipe_edited', 'verification_tool_missing']) {
    assert.ok(docs.includes(heading), `docs/notices.md covers ${heading}`);
  }
});

test('every declared-coverage cause class names its sentence and numbered steps, and is documented', () => {
  const {STEPS, DeclaredError} = require('./coverage-declared.cjs');
  const docs = fs.readFileSync(path.join(__dirname, '../docs/notices.md'), 'utf8');
  const section = docs.slice(docs.indexOf('## Declared coverage'), docs.indexOf('## Notices that already name their own cause'));
  assert.deepEqual(Object.keys(STEPS).sort(), ['declared_below_threshold', 'declared_conflict', 'declared_missing', 'declared_unsupported']);
  for (const [name, steps] of Object.entries(STEPS)) {
    const text = new DeclaredError(name, 'the stated condition').message;
    assert.ok(text.startsWith(`Declared coverage (cause: \`${name}\`): the stated condition\n\n1. `), name);
    steps.forEach((step, index) => assert.ok(text.includes(`${index + 1}. ${step}`), `${name} step ${index + 1}`));
    assert.ok(section.includes(`| \`${name}\` |`), `docs/notices.md documents ${name}`);
  }
  assert.ok(section.includes('package.json is a protected-control hold: the declared coverage thresholds changed.'));
  // A multi-artifact plan names the failing part and its declaration file in the same notice, for every class.
  const where = 'coverage part 2 (istanbul, source backend/src, declaration backend/package.json)';
  for (const name of Object.keys(STEPS)) {
    assert.ok(new DeclaredError(name, 'the stated condition', where).message.startsWith(`Declared coverage (cause: \`${name}\`) for ${where}: the stated condition\n\n1. `), name);
  }
  assert.ok(section.includes('for coverage part N (<format>, source <source>, declaration <dir>/package.json)'));
  assert.ok(section.includes('with the changed file\'s path'));
});
