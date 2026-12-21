'use strict';

// Unit tests of src/exact-revert.cjs with mocked collaborators: the GitHub client is a plain object whose commit, comparison
// and listing calls answer from fixed history; the pull-request reader, branch-update surface, incomplete-review resolver,
// and file write are node:test mocks; the legacy review controller is a stub. No network, git or filesystem access happens.

const {test, mock, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const exact = require('./exact-revert.cjs');
const {digest} = require('./acceptance.cjs');
const pullRead = require('./pull-read.cjs');
const branchUpdate = require('./branch-update.cjs');
const incomplete = require('./incomplete.cjs');

afterEach(() => mock.restoreAll());

const id = (letter, length = 40) => letter.repeat(length);
const BASE = id('b');
const HEAD = id('e');
const repo = {owner: 'o', repo: 'r'};
const pr = {number: 3, head: {sha: HEAD}, base: {sha: BASE, ref: 'main'}};

// History is newest first. Each row becomes a listed commit whose first parent is the next row.
function history(rows) {
  return rows.map((row, index) => ({sha: row.sha, parents: rows[index + 1] ? [{sha: rows[index + 1].sha}] : [],
    commit: {tree: {sha: row.tree}}}));
}
const linear = (...trees) => trees.map((tree, index) => ({sha: index === 0 ? BASE : id('cdfghijk'[index]), tree: id(tree)}));

// A GitHub client whose answers are fixed by the arguments the code under test sends.
function client({rows, headTree = id('1'), status = 'ahead', mergeBase = BASE, headSha = HEAD, calls = []}) {
  const commits = history(rows);
  return {calls, rest: {repos: {
    getCommit: async args => {calls.push(['getCommit', args.ref]); return {data: {sha: headSha, commit: {tree: {sha: headTree}}}};},
    compareCommitsWithBasehead: async args => {calls.push(['compare', args.basehead]); return {data: {status, merge_base_commit: {sha: mergeBase}}};},
    listCommits: async args => {calls.push(['list', args.page]); return {data: commits.slice((args.page - 1) * args.per_page, args.page * args.per_page)};},
  }, issues: {listComments: async () => ({data: []})}}};
}

const run = (github, window = 10) => exact.verify({github, repo, pr, window});

test('a PR whose resulting tree is a rolled-back earlier tree is refused, and a restored root tree is accepted', async () => {
  // 0 -> bad change (1) -> revert restores 0. Reinstating 1 would undo the history's own rollback.
  const rows = linear('0', '1', '0', '9');
  assert.deepEqual(await run(client({rows, headTree: id('1')})), {matched: false, reason: 'the resulting tree was rolled back by a later base commit'});
  const accepted = await run(client({rows, headTree: id('9')}));
  assert.equal(accepted.matched, true);
  assert.equal(accepted.distance, 3);
});

test('a reverse request whose predecessor lies outside the window cannot be judged and is refused', async () => {
  const rows = linear('5', '4', '3', '2', '1');
  assert.equal((await run(client({rows, headTree: id('3')}), 3)).reason,
    'the base history within the window cannot show that the tree was never rolled back');
});

test('the history is requested through the listing seam in pages of one hundred, starting at the base commit', async () => {
  const rows = Array.from({length: 120}, (_, index) => ({sha: index === 0 ? BASE : index.toString(16).padStart(40, 'a'), tree: index.toString(16).padStart(40, '0')}));
  const calls = [];
  const verdict = await run(client({rows, headTree: rows[5].tree, calls}), 110);
  assert.equal(verdict.matched, true);
  assert.deepEqual(calls.filter(([name]) => name === 'list'), [['list', 1], ['list', 2]]);
  assert.deepEqual(calls.filter(([name]) => name === 'compare'), [['compare', `${BASE}...${HEAD}`]]);
});

test('verify names the head and base it judged and returns the matched commit and its distance', async () => {
  const rows = linear('2', '1', '0', '9');
  assert.deepEqual(await run(client({rows})), {matched: true, tree: id('1'), matched_commit: id('d'), distance: 1, window: 10,
    head_sha: HEAD, base_sha: BASE});
});

test('verifyRecord accepts a record that the trusted side re-derives exactly, and returns the fresh verdict', async () => {
  const rows = linear('2', '1', '0', '9');
  const github = client({rows});
  const verdict = await exact.verify({github, repo, pr, window: 10});
  const record = {version: 2, exact_revert: verdict, snapshot: {repository: 'o/r'}, technical: {state: 'ok'}, controls: false};
  const assessment = {version: 2, review_source: 'exact_revert', decision: 'auto_approve', head_sha: HEAD, base_sha: BASE,
    record_digest: digest(record)};
  mock.method(pullRead, 'readPull', async () => ({data: pr}));
  mock.method(branchUpdate, 'baseOnlyMoved', () => false);
  const legacy = {technicalRun: async () => ({state: 'ok'})};
  const github2 = {...github, paginate: async () => []};
  const result = await exact.verifyRecord({github: github2, repo, record, assessment, config: {exact_revert: {window: 10}, base_branch: 'main'},
    engine: null, numberFor: () => 3, context: {repo}, legacy});
  assert.deepEqual(result.verdict, verdict);
  assert.deepEqual(result.comments, []);
  assert.equal(result.pr.number, 3);
});

test('verifyRecord refuses a stale or altered record before reading anything', async () => {
  const record = {exact_revert: {}, snapshot: {repository: 'o/r'}};
  const assessment = {version: 2, review_source: 'exact_revert', decision: 'auto_approve', head_sha: HEAD, base_sha: BASE, record_digest: digest(record)};
  const reads = [];
  mock.method(pullRead, 'readPull', async () => {reads.push('pull'); return {data: pr};});
  const base = {github: {}, repo, record, config: {exact_revert: {window: 5}}, engine: null, numberFor: () => 3, context: {repo}, legacy: {}};
  for (const changed of [{version: 1}, {review_source: 'other'}, {record_reference_digest: 'x'}, {decision: 'owner_decision'}]) {
    await assert.rejects(exact.verifyRecord({...base, assessment: {...assessment, ...changed}}), /Stale or altered exact-revert record/, JSON.stringify(changed));
  }
  await assert.rejects(exact.verifyRecord({...base, config: {}, assessment}), /Stale or altered exact-revert record/, 'configuration with no exact_revert');
  const otherRepository = {...record, snapshot: {repository: 'x/y'}};
  await assert.rejects(exact.verifyRecord({...base, record: otherRepository, assessment: {...assessment, record_digest: digest(otherRepository)}}),
    /Stale or altered exact-revert record/, 'a record of another repository');
  assert.deepEqual(reads, [], 'no pull request is read for a refused record');
});

test('verifyRecord surfaces a base-only move through the branch-update seam, and a moved pull request is refused', async () => {
  const rows = linear('2', '1', '0', '9');
  const verdict = await exact.verify({github: client({rows}), repo, pr, window: 10});
  const record = {version: 2, exact_revert: verdict, snapshot: {repository: 'o/r'}, technical: {}, controls: false};
  const assessment = {version: 2, review_source: 'exact_revert', decision: 'auto_approve', head_sha: HEAD, base_sha: BASE, record_digest: digest(record)};
  const config = {exact_revert: {window: 10}, base_branch: 'main'};
  const surfaced = [];
  mock.method(pullRead, 'readPull', async () => ({data: pr}));
  mock.method(branchUpdate, 'baseOnlyMoved', () => true);
  mock.method(branchUpdate, 'surface', async args => {surfaced.push(args); return new Error('update the branch');});
  const input = {github: {...client({rows}), paginate: async () => []}, repo, record, assessment, config, engine: null, numberFor: () => 3,
    context: {repo}, legacy: {technicalRun: async () => ({})}};
  await assert.rejects(exact.verifyRecord(input), /update the branch/);
  assert.equal(surfaced.length, 1);
  assert.equal(surfaced[0].baseBranch, 'main');
  mock.restoreAll();
  mock.method(pullRead, 'readPull', async () => ({data: {...pr, head: {sha: id('f')}}}));
  mock.method(branchUpdate, 'baseOnlyMoved', () => false);
  await assert.rejects(exact.verifyRecord(input), /PR changed after exact-revert investigation/);
});

test('verifyRecord refuses changed evidence, changed verification, and a changed owner authorization', async () => {
  const rows = linear('2', '1', '0', '9');
  const verdict = await exact.verify({github: client({rows}), repo, pr, window: 10});
  const base = {version: 2, exact_revert: verdict, snapshot: {repository: 'o/r'}, technical: {state: 'ok'}, controls: false};
  const assessmentOf = record => ({version: 2, review_source: 'exact_revert', decision: record.local_authorization ? 'owner_decision' : 'auto_approve',
    head_sha: HEAD, base_sha: BASE, record_digest: digest(record)});
  const config = {exact_revert: {window: 10}, base_branch: 'main'};
  const input = (record, {verdictRows = rows, technical = {state: 'ok'}, comments = []} = {}) => ({
    github: {...client({rows: verdictRows}), paginate: async () => comments}, repo, record, assessment: assessmentOf(record), config, engine: null,
    numberFor: () => 3, context: {repo}, legacy: {technicalRun: async () => technical, purposeConfirmation: async () => ({comment_id: 1})}});
  mock.method(pullRead, 'readPull', async () => ({data: pr}));
  mock.method(branchUpdate, 'baseOnlyMoved', () => false);
  // Evidence: the same tree now sits on a different base commit, so the fresh verdict names another commit and differs.
  const moved = linear('2', '1', '0', '9').map((row, index) => (index === 1 ? {...row, sha: id('y')} : row));
  await assert.rejects(exact.verifyRecord(input(base, {verdictRows: moved})), /Exact-revert evidence changed after investigation/);
  await assert.rejects(exact.verifyRecord(input(base, {technical: {state: 'failed'}})), /Verification changed after exact-revert investigation/);
  const owned = {...base, local_authorization: {comment_id: 7}};
  await assert.rejects(exact.verifyRecord({...input(owned), legacy: {technicalRun: async () => ({state: 'ok'}), purposeConfirmation: async () => ({comment_id: 8})}}),
    /Exact-revert owner authorization changed; confirm this exact revision again/);
});

test('gate publishes the decision, updates an earlier comment or creates one, and maps an owner decision to a second opinion', async () => {
  const rows = linear('2', '1', '0', '9');
  const verdict = await exact.verify({github: client({rows}), repo, pr, window: 10});
  const record = {version: 2, exact_revert: verdict, snapshot: {repository: 'o/r'}, technical: {state: 'ok'}, controls: false};
  const assessment = {version: 2, review_source: 'exact_revert', decision: 'auto_approve', head_sha: HEAD, base_sha: BASE, record_digest: digest(record), number: 3};
  const config = {exact_revert: {window: 10}, base_branch: 'main'};
  mock.method(pullRead, 'readPull', async () => ({data: pr}));
  mock.method(branchUpdate, 'baseOnlyMoved', () => false);
  mock.method(incomplete, 'resolvePending', async () => {});
  const writes = [];
  const summary = [];
  const github = (comments) => ({...client({rows}), paginate: async () => comments, rest: {...client({rows}).rest, issues: {
    updateComment: async args => writes.push(['update', args.comment_id]),
    createComment: async args => writes.push(['create', args.issue_number]),
  }}});
  const core = {summary: {addRaw: text => {summary.push(text); return {write: async () => {}};}}};
  const legacyCalls = [];
  const legacy = {technicalRun: async () => ({state: 'ok'}), gate: async args => {legacyCalls.push(args); await args.verifyAcceptance(); return 'gated';}};
  const common = {context: {repo}, core, assessment, record, config, engine: null, legacy, numberFor: () => 3, options: {label: 'x'}};

  // First run: no earlier bot comment, so one is created.
  assert.equal(await exact.gate({...common, github: github([])}), 'gated');
  assert.deepEqual(writes, [['create', 3]]);
  assert.equal(legacyCalls[0].assessment.decision, 'auto_approve');
  assert.equal(legacyCalls[0].label, 'x');
  assert.match(summary[0], /^<!-- clouseau-exact-revert:v1 -->\n## Clouseau exact revert\n\nExact revert accepted/);

  // A later run replaces the bot's earlier comment instead of adding another.
  writes.length = 0;
  const earlier = {id: 55, user: {login: 'github-actions[bot]'}, body: '<!-- clouseau-exact-revert:v1 -->\nold'};
  await exact.gate({...common, github: github([earlier])});
  assert.deepEqual(writes, [['update', 55]]);

  // An owner-authorized revision is handed to the legacy gate as a second opinion, after the same re-verification.
  writes.length = 0;
  legacyCalls.length = 0;
  const owned = {...record, local_authorization: {comment_id: 4}};
  const ownedAssessment = {...assessment, decision: 'owner_decision', record_digest: digest(owned)};
  const ownedLegacy = {technicalRun: async () => ({state: 'ok'}), purposeConfirmation: async () => ({comment_id: 4}),
    gate: async args => {legacyCalls.push(args); await args.verifyAcceptance(); return 'gated';}};
  assert.equal(await exact.gate({...common, record: owned, assessment: ownedAssessment, github: github([]), legacy: ownedLegacy}), 'gated');
  assert.equal(legacyCalls[0].assessment.decision, 'second_opinion');
});

const reviewStub = ({controls = null, authorization = null, exempt = new Set(), protect = []} = {}) => ({
  REVIEW_CONTROL_REASON: 'protected review controls',
  managedExemptions: async () => ({exempt, protect}),
  scopeReason: () => controls,
  purposeConfirmation: async () => authorization,
});

test('assessment with protected controls needs the exact-head owner confirmation, which is recorded with the record', async () => {
  const writes = [];
  mock.method(fs, 'writeFileSync', (file, content) => writes.push([file, content]));
  mock.method(pullRead, 'readPull', async () => ({data: pr}));
  const reports = [];
  const common = {github: client({rows: linear('2', '1', '0', '9')}), repo, pr, files: [], comments: [], technical: {state: 'ok'},
    config: {exact_revert: {window: 10}}, identity: {version: 2, number: 3, head_sha: HEAD, base_sha: BASE}, recordPath: '/unused/record.json',
    report: line => reports.push(line)};
  const owner = await exact.assess({...common, legacy: reviewStub({controls: 'protected review controls', authorization: {comment_id: 9}})});
  assert.equal(owner.decision, 'owner_decision');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], '/unused/record.json');
  const recorded = JSON.parse(writes[0][1]);
  assert.deepEqual([recorded.controls, recorded.local_authorization], [true, {comment_id: 9}]);
  assert.equal(owner.record_digest, digest(recorded));

  const refused = await exact.assess({...common, legacy: reviewStub({controls: 'protected review controls'})});
  assert.equal(refused, null);
  assert.equal(reports.at(-1), 'Exact revert not applied: protected review controls changed and the exact-head owner confirmation is missing.');
  assert.equal(writes.length, 1, 'nothing is written when it is refused');
});

test('assessment stops with the stated reason for a non-review control, and writes nothing when the history does not match', async () => {
  const writes = [];
  mock.method(fs, 'writeFileSync', (file, content) => writes.push([file, content]));
  const reports = [];
  const common = {repo, pr, files: [], comments: [], technical: {state: 'ok'}, config: {exact_revert: {window: 10}},
    identity: {version: 2, number: 3}, recordPath: '/unused/r.json', report: line => reports.push(line)};
  assert.equal(await exact.assess({...common, github: client({rows: linear('2', '1')}), legacy: reviewStub({controls: 'Incomplete changed-file list'})}), null);
  assert.equal(reports.at(-1), 'Exact revert not applied: Incomplete changed-file list.');
  const miss = await exact.assess({...common, github: client({rows: linear('2', '1'), headTree: id('7')}), legacy: reviewStub()});
  assert.equal(miss, null);
  assert.match(reports.at(-1), /^Exact revert not applied: the resulting tree is not a tree of the base history/);
  assert.equal(writes.length, 0);
});

test('the marker and window limit are the published constants, and eligibility lists every judged tree of the chain', () => {
  assert.equal(exact.MARKER, '<!-- clouseau-exact-revert:v1 -->');
  assert.equal(exact.MAX_WINDOW, 200);
  const judged = exact.eligible(exact.chain(history(linear('2', '1', '0')), BASE));
  assert.deepEqual(judged.trees, [id('2'), id('1'), id('0')]);
  assert.equal(judged.rolledBack.size, 0, 'no tree was restored in this history');
});
