'use strict';
// Mocked unit tests that stand in for acceptance-controller-human-confirmation.int.spec.cjs (filesystem-backed, not run in CI).
// The audit ran that spec with the related unit tests and found three production branches only it reached: a bot comment that
// is not this head's notice (branch-update.cjs), the base-update path with no update credential (branch-update.cjs), and a diff
// line that is neither a hunk header nor context (receipt-patch.cjs). These tests cover them. Each dependency is an in-memory
// double: GitHub's clients are plain objects, and no test touches the filesystem or network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {MARKER, UPDATE_CAUSE, AUTOMATIC, surface, baseOnlyMoved, settle} = require('./branch-update.cjs');
const {canonicalHunks} = require('./receipt-patch.cjs');

const HEAD = 'a'.repeat(40);
const BASE = 'c'.repeat(40);
const MOVED = 'e'.repeat(40);
const repo = {owner: 'example', repo: 'gateway'};
const assessment = {head_sha: HEAD, base_sha: BASE};
const pullRequest = () => ({number: 7, state: 'open', draft: false, head: {sha: HEAD, repo: {full_name: 'example/gateway'}}, base: {sha: BASE, ref: 'main'}});
const bot = {login: 'github-actions[bot]', type: 'Bot'};

// An in-memory GitHub double: the base tip, the comments on the pull request, and the writes made to them.
function github({comments = []} = {}) {
  const calls = {createComment: [], updateComment: [], getBranch: 0};
  return {
    calls,
    rest: {
      repos: {getBranch: async () => {calls.getBranch++; return {data: {commit: {sha: MOVED}}};}},
      issues: {
        createComment: async args => {calls.createComment.push(args); return {data: {}};},
        updateComment: async args => {calls.updateComment.push(args); return {data: {}};},
        listComments: () => {},
      },
    },
    paginate: async () => comments,
  };
}

test('a notice names only this head: an unrelated bot comment is not owned, and the notice is created, updated or left as it is', async () => {
  const prefix = `<!-- ${MARKER}:${HEAD}:`;
  const marker = `${prefix}${MOVED} -->`;
  // No comment yet: created.
  const created = github();
  const error = await surface({github: created, repo, pr: pullRequest(), assessment, baseBranch: 'main'});
  assert.match(error.message, /^Needs branch update: main moved after approval/);
  assert.equal(created.calls.createComment.length, 1);
  assert.match(created.calls.createComment[0].body, /Cause:\*\* `base_moved`/);
  // A bot comment for this head at an older base is owned: its notice is updated in place, not duplicated.
  const older = github({comments: [{id: 3, user: bot, body: `${prefix}${'d'.repeat(40)} -->\nold notice`}]});
  await surface({github: older, repo, pr: pullRequest(), assessment, baseBranch: 'main'});
  assert.deepEqual(older.calls.updateComment.map(item => item.comment_id), [3]);
  assert.equal(older.calls.createComment.length, 0);
  // Not owned: a person's comment, a bot comment for another head, a bot comment that does not start with the prefix, and a comment
  // without an author. None of them is updated, so a new notice is created.
  const foreign = github({comments: [
    {id: 4, user: {login: 'contributor', type: 'User'}, body: `${prefix}${MOVED} -->`},
    {id: 5, user: bot, body: `<!-- ${MARKER}:${'f'.repeat(40)}:${MOVED} -->`},
    {id: 6, user: bot, body: 'an unrelated bot comment'},
    {id: 9, body: `${prefix}${MOVED} -->`},
  ]});
  await surface({github: foreign, repo, pr: pullRequest(), assessment, baseBranch: 'main'});
  assert.equal(foreign.calls.updateComment.length, 0);
  assert.equal(foreign.calls.createComment.length, 1);
  // The notice for this exact base is already on the pull request: nothing is written.
  const present = github({comments: [{id: 8, user: bot, body: `${marker}\n## Clouseau: branch update needed`}]});
  await surface({github: present, repo, pr: pullRequest(), assessment, baseBranch: 'main'});
  assert.equal(present.calls.createComment.length + present.calls.updateComment.length, 0);
});

test('surface reads the base tip only when it is not given, and names the note and the automatic-update reason it is given', async () => {
  const gh = github();
  await surface({github: gh, repo, pr: pullRequest(), assessment, baseBranch: 'main', tip: MOVED, note: 'Reviewer note.', automatic: 'fork'});
  assert.equal(gh.calls.getBranch, 0, 'a given tip is used without a read');
  const body = gh.calls.createComment[0].body;
  assert.match(body, /Reviewer note\./);
  assert.ok(body.includes(AUTOMATIC.fork));
  await surface({github: gh, repo, pr: pullRequest(), assessment, baseBranch: 'main'});
  assert.equal(gh.calls.getBranch, 1, 'an absent tip is read from the base branch');
});

test('under base_moved "update" the base is merged only for the head that was assessed, never for a fork or without the update credential', async () => {
  const pr = pullRequest();
  const moved = {...pr, base: {...pr.base, sha: MOVED}};
  assert.equal(baseOnlyMoved(moved, assessment, 'main'), true);
  assert.equal(baseOnlyMoved(pr, assessment, 'main'), false, 'an unmoved base is not a base-only move');
  assert.equal(baseOnlyMoved({...moved, draft: true}, assessment, 'main'), false);
  assert.equal(baseOnlyMoved({...moved, head: {...moved.head, sha: MOVED}}, assessment, 'main'), false);
  assert.equal(baseOnlyMoved({...moved, base: {...moved.base, ref: 'release'}}, assessment, 'main'), false);
  // Without the update credential the notice names the missing input.
  const missing = github();
  const error = await settle({github: missing, updateGithub: null, repo, pr, assessment, baseBranch: 'main', mode: 'update'});
  assert.match(error.message, /^Needs branch update/);
  assert.ok(missing.calls.createComment[0].body.includes(AUTOMATIC.missing));
  // A head in a fork is never updated and the notice says so.
  const fork = github();
  const forked = {...pr, head: {...pr.head, repo: {full_name: 'contributor/gateway'}}};
  await settle({github: fork, updateGithub: {rest: {pulls: {updateBranch: async () => assert.fail('a fork is never updated')}}}, repo, pr: forked,
    assessment, baseBranch: 'main', mode: 'update'});
  assert.ok(fork.calls.createComment[0].body.includes(AUTOMATIC.fork));
  // The protected hold and every other mode keep today's notice without any update.
  const hold = github();
  const held = await settle({github: hold, updateGithub: null, repo, pr, assessment, baseBranch: 'main', mode: 'hold'});
  assert.match(held.message, /^Needs branch update/);
  assert.equal(hold.calls.createComment[0].body.includes('no update credential'), false);
});

test('an update that GitHub refuses with HTTP 422 falls back to the notice; any other refusal is thrown as it is', async () => {
  const refused = github();
  const conflict = Object.assign(new Error('conflict'), {status: 422});
  const error = await settle({github: refused, repo, pr: pullRequest(), assessment, baseBranch: 'main', mode: 'update',
    updateGithub: {rest: {pulls: {updateBranch: async () => {throw conflict;}}}}});
  assert.match(error.message, /^Needs branch update/);
  assert.ok(refused.calls.createComment[0].body.includes('HTTP 422'));
  const broken = Object.assign(new Error('server error'), {status: 500});
  await assert.rejects(settle({github: github(), repo, pr: pullRequest(), assessment, baseBranch: 'main', mode: 'update',
    updateGithub: {rest: {pulls: {updateBranch: async () => {throw broken;}}}}}), error => error === broken);
});

test('a server-side update names the base update cause and asks for the expected head', async () => {
  const updates = [];
  const updateGithub = {rest: {pulls: {updateBranch: async args => {updates.push(args); return {data: {}};}}}};
  const pr = pullRequest();
  const error = await settle({github: github(), updateGithub, repo, pr, assessment, baseBranch: 'main', mode: 'update'});
  assert.equal(error.code, 'BASE_UPDATE_REQUESTED');
  assert.equal(error.cause_code, UPDATE_CAUSE);
  assert.deepEqual(updates, [{owner: 'example', repo: 'gateway', pull_number: 7, expected_head_sha: HEAD}]);
});

// canonicalHunks reduces a patch to its normalized form. A context run of exactly 2 * 3 + 1 lines between two change lines of
// one hunk is GitHub's joined hunk and is split back; every other run, and every line that is neither a hunk header nor a
// context line, passes through unchanged.
test('canonicalHunks splits only GitHub\'s joined context run and passes every other line through unchanged', () => {
  const context = count => Array.from({length: count}, (_, index) => ` c${index + 1}`);
  const joined = ['@@ -1,9 +1,9 @@', '-old', '+new', ...context(7), '+new2'];
  // Every hunk header is reduced to `@@`, and the joining context line c4 is dropped.
  assert.equal(canonicalHunks(joined.join('\n')), ['@@', '-old', '+new', ' c1', ' c2', ' c3', '@@', ' c5', ' c6', ' c7', '+new2'].join('\n'));
  const short = ['@@', '-old', '+new', ...context(5), '+new2'];
  assert.equal(canonicalHunks(short.join('\n')), short.join('\n'), 'a run of other than seven lines is not joined');
  const afterHeader = ['@@', ...context(7), '+new'];
  assert.equal(canonicalHunks(afterHeader.join('\n')), afterHeader.join('\n'), 'a run after a hunk header is not a join');
  const leading = [...context(7), '+new'];
  assert.equal(canonicalHunks(leading.join('\n')), leading.join('\n'), 'a run with no change line before it is not a join');
  const marked = ['@@', '-old', '+new', '\\ No newline at end of file', ...context(7)];
  assert.equal(canonicalHunks(marked.join('\n')), marked.join('\n'), 'a marker line closes a run without a join');
  const separated = ['@@', '+a', '', ...context(7), '+b', 'diff --git a/x b/x'];
  assert.equal(canonicalHunks(separated.join('\n')), separated.join('\n'), 'a blank line and a header line are never context');
  const trailing = ['@@', '-old', '+new', ...context(7)];
  assert.equal(canonicalHunks(trailing.join('\n')), trailing.join('\n'), 'a run at the end of a patch stays as it is');
});
