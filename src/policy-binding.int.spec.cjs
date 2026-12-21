'use strict';
// Owner confirmation under the protected local_review.confirmation setting (with binding "diff"). Kept apart from policy.test.cjs so a change here does not resend that file as review evidence.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createPolicy} = require('./policy.cjs');

const config = require('../test/fixtures/config.json');
const repo = {owner: 'example', repo: 'local-fixture'};
const BASE = 'b'.repeat(40);
const OLD = 'a'.repeat(40);
const HEAD = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);
const patch = (line = 'one') => `@@ -1,2 +1,2 @@\n context\n-old\n+${line}`;
const file = (extra = {}) => ({filename: 'src/handler.js', status: 'modified', patch: patch(), ...extra});

// A pull request whose head `HEAD` updated an earlier head `OLD` by merging a new base `BASE`.
function world({live = [file()], earlier = [file()], lineage = 'ahead', comments = [], reviews = [], failure = null, mergeBase = BASE, contents = {},
  forcePushes = [], tips = {}, timeline = null} = {}) {
  const calls = [];
  const github = {
    paginate: async (fn, args) => (await fn(args)).data,
    rest: {
      pulls: {listFiles: async () => ({data: live}), listReviews: async () => ({data: reviews})},
      issues: {listComments: async () => ({data: comments})},
      repos: {
        getCollaboratorPermissionLevel: async () => ({data: {permission: 'admin'}}),
        // The protected configuration and purpose contract at a base: the same at every base unless `contents` says otherwise.
        getContent: async ({path, ref}) => {
          const value = contents[`${ref}:${path}`];
          if (value instanceof Error) throw value;
          return {data: {content: value === undefined ? `${path} unchanged` : value}};
        },
        compareCommits: async ({base, head}) => {
          calls.push(`${base.slice(0, 1)}..${head.slice(0, 1)}`);
          if (failure && failure.on === `${base}..${head}`) throw failure.error;
          if (base === BASE) return {data: {status: 'ahead', files: earlier, ...(mergeBase ? {merge_base_commit: {sha: mergeBase}} : {})}};
          if (Object.hasOwn(tips, head)) return {data: {status: tips[head], files: []}};
          return {data: {status: head === HEAD && base !== OTHER ? lineage : 'diverged', files: []}};
        },
      },
    },
  };
  // The pull request's force pushes, as its timeline reports them (`timeline` replaces the whole answer).
  github.graphql = async (query, args) => {
    calls.push(`timeline#${args.number}`);
    if (timeline instanceof Error) throw timeline;
    return timeline ?? {repository: {pullRequest: {timelineItems: {totalCount: forcePushes.length,
      nodes: forcePushes.map(([before, after]) => ({beforeCommit: {oid: before}, afterCommit: {oid: after}}))}}}};
  };
  const pr = {number: 7, head: {sha: HEAD}, base: {sha: BASE}, changed_files: live.length};
  // A policy of its own: confirmations are cached per policy, one per run.
  return {github, pr, calls, policy: createPolicy(config, {intentDiff: true})};
}
const comment = (sha, extra = {}) => ({id: 31, user: {login: 'gaulatti', type: 'User'}, body: `/approve-intent ${sha}`, ...extra});
const policies = {plain: createPolicy(config)};

test('the confirmation setting is valid only as "diff" and only together with binding "diff"', async () => {
  const {validateTrust} = require('./local-receipt.cjs');
  const {fixture} = require('../test/local-review-fixture.cjs');
  const f = await fixture();
  assert.doesNotThrow(() => validateTrust({...f.trust, binding: 'diff', confirmation: 'diff'}));
  assert.throws(() => validateTrust({...f.trust, confirmation: 'diff'}), /confirmation must be "diff" when set, and only together with binding "diff"/);
  for (const value of ['head', '', null, true]) assert.throws(() => validateTrust({...f.trust, binding: 'diff', confirmation: value}), /confirmation must be/);
});

test('a version 2 configuration wires local_review.confirmation into the policy end to end', async () => {
  const {fixture} = require('../test/local-review-fixture.cjs');
  const trust = (await fixture()).trust;
  const v2 = localReview => createPolicy({...config, version: 2, repository_policy: '.github/clouseau.md', readme: 'README.md',
    acceptance: {examiner: 'deepseek-flash', challenger: 'deepseek-v4-pro', grader: 'routed', grading_model: 'deepseek-flash', repair_attempts: 2},
    local_review: {...trust, ...localReview}});
  const decide = async policy => {
    const f = world();
    return policy.commentConfirms(f.github, repo, f.pr, `/approve-intent ${OLD}`, {exact: true});
  };
  assert.equal(await decide(v2({binding: 'diff', confirmation: 'diff'})), true, 'both set: the confirmation follows the diff');
  assert.equal(await decide(v2({binding: 'diff'})), false, 'binding alone: the exact head only');
  assert.equal(await decide(v2({})), false, 'neither: the exact head only');
  assert.throws(() => v2({confirmation: 'diff'}), /only together with binding "diff"/);
});

// The gate and the reassessment it starts, driven end to end for a protected-control change (the hold a local receipt cannot
// clear) whose head `HEAD` updated the confirmed head `OLD`. `OLD` was confirmed against an older base `OTHER`; the live base is
// `BASE`. The comments, reviews, runs and rules are the shapes the human-review gate tests use.
function gated({setting = true, live = [file({filename: '.github/clouseau.json'})], contents = {}, reviews = []} = {}) {
  const f = world({live, earlier: [file({filename: '.github/clouseau.json'})], mergeBase: OTHER, contents, reviews});
  const writes = [];
  const owner = {login: 'gaulatti', type: 'User'};
  const policy = setting ? f.policy : createPolicy(config);
  const pr = {...f.pr, node_id: 'PR_7', state: 'open', draft: false, user: {login: 'contributor', type: 'User'},
    head: {sha: HEAD, ref: 'feat/controls', repo: {id: 42}}, base: {sha: BASE, ref: 'main'}, auto_merge: {enabled_by: {login: 'github-actions[bot]'}}};
  const write = name => async args => {writes.push({name, args}); return {data: {id: 1}};};
  const run = {id: 22, head_sha: HEAD, head_branch: pr.head.ref, head_repository: {id: 42}, pull_requests: [{number: 7}],
    event: 'pull_request', status: 'completed', conclusion: 'success', html_url: 'https://github.com/example/local-fixture/actions/runs/22'};
  Object.assign(f.github.rest.pulls, {get: async () => ({data: structuredClone(pr)}), createReview: write('review'), requestReviewers: write('request-review')});
  Object.assign(f.github.rest.issues, {createComment: write('comment'), addAssignees: write('assign')});
  Object.assign(f.github.rest.repos, {get: async () => ({data: {allow_auto_merge: true}}), getBranch: async () => ({data: {protected: true, commit: {sha: BASE}}}),
    getCollaboratorPermissionLevel: async () => ({data: {permission: 'write'}})});
  f.github.rest.actions = {
    listWorkflowRuns: async ({event}) => ({data: {workflow_runs: [{...run, event}]}}),
    getWorkflowRun: async () => ({data: {...run, event: 'pull_request_target'}}),
    listJobsForWorkflowRun: async () => ({data: [{name: 'verify', conclusion: 'success', steps: policy.VERIFY_STEPS.map(name => ({name, conclusion: 'success'}))}]}),
  };
  f.github.request = async route => {
    if (route.startsWith('POST')) {writes.push({name: 'rerun'}); return {};}
    return {data: [
      {type: 'required_status_checks', parameters: {strict_required_status_checks_policy: true,
        required_status_checks: ['verify', 'approve-and-merge'].map(context => ({context, integration_id: 15368}))}},
      {type: 'pull_request', parameters: {required_approving_review_count: 1, dismiss_stale_reviews_on_push: true, require_last_push_approval: true}},
      {type: 'deletion'}, {type: 'non_fast_forward'}]};
  };
  f.github.graphql = async query => {
    if (query.startsWith('mutation')) {pr.auto_merge = query.includes('disablePullRequestAutoMerge') ? null : {}; return {};}
    return {repository: {pullRequest: {closingIssuesReferences: {nodes: [], pageInfo: {hasNextPage: false}}}}};
  };
  const core = {info() {}, summary: {addRaw(text) {writes.push({name: 'summary', text}); return this;}, async write() {}}};
  const context = (eventName, body) => ({repo, runId: 123, eventName, payload: eventName === 'issue_comment' ?
    {issue: {number: 7, pull_request: {}}, comment: {id: 31, user: owner, body}} : {pull_request: {number: 7}}});
  const assessment = {number: 7, head_sha: HEAD, base_sha: BASE, decision: 'auto_approve', reason: 'Changes a protected review control.'};
  const gate = (eventName = 'pull_request_target', body = `/approve-intent ${OLD}`) =>
    policy.gate({github: f.github, context: context(eventName, body), core, assessment, nativeGate: true, wait: async () => {}, maxPolls: 1, mergePolls: 1});
  const reassess = (body = `/approve-intent ${OLD}`) =>
    policy.requestReassessment({github: f.github, context: context('issue_comment', body), core: {info() {}}, wait: async () => {}});
  const confirm = () => {f.github.rest.issues.listComments = async () => ({data: [comment(OLD)]});};
  const approved = () => writes.some(item => item.name === 'review' && item.args.event === 'APPROVE' && item.args.commit_id === HEAD);
  return {gate, reassess, confirm, approved, writes};
}
