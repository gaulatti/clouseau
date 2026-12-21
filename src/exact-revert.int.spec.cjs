'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const exact = require('./exact-revert.cjs');
const {validateConfig} = require('./config.cjs');
const {digest} = require('./acceptance.cjs');

const id = (letter, length = 40) => letter.repeat(length);
const BASE = id('b');
const HEAD = id('e');
const repo = {owner: 'o', repo: 'r'};

// History is newest first: {sha, tree, parents}. `parents` defaults to the next commit.
function history(rows) {
  return rows.map((row, index) => ({sha: row.sha, parents: (row.parents ?? (rows[index + 1] ? [rows[index + 1].sha] : [])).map(sha => ({sha})),
    commit: {tree: {sha: row.tree}}}));
}

function world({rows, headTree = id('1'), status = 'ahead', mergeBase = BASE, headSha = HEAD}) {
  const commits = history(rows);
  return {github: {rest: {repos: {
    getCommit: async ({ref}) => ({data: {sha: headSha, commit: {tree: {sha: headTree}}, ref}}),
    compareCommitsWithBasehead: async ({basehead}) => ({data: {status, merge_base_commit: {sha: mergeBase}, basehead}}),
    listCommits: async ({page, per_page}) => ({data: commits.slice((page - 1) * per_page, page * per_page)}),
  }}}};
}

const pr = {number: 3, head: {sha: HEAD}, base: {sha: BASE, ref: 'main'}};
const run = (w, window = 10) => exact.verify({github: w.github, repo, pr, window});
const linear = (...trees) => trees.map((tree, index) => ({sha: index === 0 ? BASE : id('cdfghijk'[index]), tree: id(tree)}));

function stub({controls = null, authorization = null, exempt = new Set()} = {}) {
  const calls = [];
  return {calls, REVIEW_CONTROL_REASON: 'controls', managedExemptions: async () => ({exempt, notices: []}),
    scopeReason: (_files, _pr, got) => {calls.push(got); return controls;}, purposeConfirmation: async () => authorization};
}

test('assessment writes a zero-AI record, requires owner confirmation for protected controls and otherwise continues the review', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exact-revert-'));
  try {
    const recordPath = path.join(dir, 'record.json');
    const w = world({rows: linear('2', '1', '0', '9')});
    const reports = [];
    const common = {github: w.github, repo, pr, files: [], comments: [], technical: {state: 'ok'}, config: {exact_revert: {window: 10}},
      identity: {version: 2, number: 3, head_sha: HEAD, base_sha: BASE}, recordPath, report: line => reports.push(line)};
    const accepted = await exact.assess({...common, legacy: stub(), engine: {sha: 'x'}});
    assert.equal(accepted.decision, 'auto_approve');
    assert.equal(accepted.review_source, 'exact_revert');
    assert.equal(accepted.provider_api_calls, 0);
    const record = JSON.parse(fs.readFileSync(recordPath));
    assert.equal(accepted.record_digest, digest(record));
    assert.deepEqual([record.controls, record.engine, record.snapshot], [false, {sha: 'x'}, {repository: 'o/r'}]);
    assert.ok('local_authorization' in record === false);
    assert.match(reports.at(-1), /^Exact revert accepted without an AI review: the resulting tree 111111111111 is byte-identical .* CI AI calls: 0\.$/);
    // No report sink and no engine are fine.
    assert.equal((await exact.assess({...common, report: undefined, legacy: stub()})).decision, 'auto_approve');

    const authorization = {comment_id: 4};
    const owner = await exact.assess({...common, legacy: stub({controls: 'controls', authorization})});
    assert.equal(owner.decision, 'owner_decision');
    assert.deepEqual(JSON.parse(fs.readFileSync(recordPath)).local_authorization, authorization);

    fs.rmSync(recordPath);
    reports.length = 0;
    assert.equal(await exact.assess({...common, legacy: stub({controls: 'controls'})}), null);
    assert.match(reports[0], /^Exact revert not applied: protected review controls changed and the exact-head owner confirmation is missing\.$/);
    assert.equal(await exact.assess({...common, legacy: stub({controls: 'Incomplete changed-file list'})}), null);
    assert.equal(reports[1], 'Exact revert not applied: Incomplete changed-file list.');
    assert.equal(await exact.assess({...common, report: undefined, legacy: stub({controls: 'Incomplete changed-file list'})}), null);
    const miss = world({rows: linear('2', '1'), headTree: id('7')});
    assert.equal(await exact.assess({...common, github: miss.github, legacy: stub()}), null);
    assert.match(reports[2], /^Exact revert not applied: the resulting tree is not a tree of the base history/);
    assert.equal(fs.existsSync(recordPath), false);
  } finally {fs.rmSync(dir, {recursive: true});}
});
