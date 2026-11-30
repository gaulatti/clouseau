'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {fixture} = require('../test/local-review-fixture.cjs');
const {localReview, investigate} = require('./local-review.cjs');
const {reviewDecision} = require('./local-receipt.cjs');
const {refresh} = require('./acceptance-sources.cjs');
const {FACTORS} = require('./acceptance.cjs');
const {discrepancies, describe, held} = require('./draft-discrepancy.cjs');

// The fixtures restate the concerns of three local reviews that ended with no decision and no record on 2026-11-30
// (issue #274): the examiner's second draft reworded its own earlier finding, or reopened a finding that was never closed.
const COVERAGE = {id: 'dc916a2918dc92d16861104b7c8e9cece3594a86ab678ec866c8a4aa5148bfe6',
  earlier: 'The proposed recipe generates separate Leonardo reports but declares only the scripts report as coverage input. The independent CI coverage command and gate likewise select scripts.',
  later: 'The proposed recipe generates two auxiliary reports and declares only the scripts report as gate input. The independent CI command and gate also select scripts/.'};
const ENGINE = {id: 'missing-engine-root-reported-as-absent-source',
  earlier: 'The new filesystem catch classifies every ENOENT from the joined path as ENGINE_PATH_ABSENT. The collector then records that the file was missing at the engine revision without establishing that the checkout was available.',
  later: 'The new catch maps every ENOENT from the joined filesystem path to ENGINE_PATH_ABSENT. The collector turns this code into a revision-specific omission without checking that the engine checkout is available.'};
const ADVISORY = 'b473229a7a165efa93545576cdd0319e959472cf5f2c3f4e9928a154c6a2eb32';
const prior = (id, state) => ({id, kind: 'technical', title: 'Fictional earlier finding', path: 'src/upload.js', cause: `Fictional earlier cause of ${id}.`,
  obligation: 'Fictional earlier obligation.', blocking: false, state, basis: [], events: [],
  ...(state === 'corrected' ? {closed_basis: [], resolution: 'Fictional earlier repair.'} : {})});

const finding = (report, id, cause) => {
  const evidence = report.accounting[0].evidence;
  return {id, title: 'Fictional restated concern', anchor: evidence[0], cause, trigger: 'A fictional trigger.',
    consequence: 'A fictional consequence.', obligation: 'A fictional obligation.', evidence,
    factors: Object.fromEntries(FACTORS.defect.map(name => [name, {evidence, reason: 'A fictional observation.'}])),
    blast_radius: 1, opportunity: {mechanical: false, beneficial: false, within_scope: false, verified: false}, repair_paths: ['src/upload.test.js']};
};

const recordOf = (f, result) => ({version: 2, snapshot: f.snapshot, result, previous: {comment: null, findings: []},
  local_previous: {findings: f.snapshot.prior_findings}, controls: false, technical: JSON.parse(f.snapshot.sources.verification.content)});

// Two cycles: the challenger's source request invalidates the examiner's first draft, so the examiner investigates again
// with that draft. `drafts` answers each examiner investigation in turn (the third is the re-ask); `confidence` grades.
async function twoDrafts({concern, drafts, confidence = 'level4'}) {
  const f = await fixture(); let requested = false; const prompts = [];
  const result = await localReview({snapshot: f.snapshot, ask: async task => {
    const response = await f.ask(task);
    if (task.phase === 'grading') {
      for (const id of Object.keys(response.value.answers)) if (id.endsWith('_confidence')) response.value.answers[id] = confidence;
    } else if (task.role === 'challenger' && !requested) {
      requested = true; response.value = {kind: 'source_request', report: null, request_sources: ['src/extra.js']};
    } else if (task.role === 'examiner') {
      prompts.push(task.prompt);
      const cause = drafts[prompts.length - 1];
      if (cause) response.value.report.findings = [finding(response.value.report, concern.id, cause)];
    }
    return response;
  }, addSources: async paths => {
    f.snapshot.sources.extra = {authority: 'untrusted', kind: 'source', path: paths[0], ref: f.snapshot.head_sha, content: 'fictional additional evidence'};
    refresh(f.snapshot);
  }});
  return {f, result, prompts, examiner: result.reviews.find(review => review.role === 'examiner')};
}

test('a restated finding is asked again once, quoting the earlier draft, and the settled answer ends in a decision', async () => {
  for (const concern of [COVERAGE, ENGINE]) {
    const {f, result, prompts, examiner} = await twoDrafts({concern, drafts: [concern.earlier, concern.later, concern.earlier]});
    assert.equal(prompts.length, 3, 'one re-ask, no more');
    assert.ok(!prompts[1].includes('disagreed with your own earlier draft'));
    assert.ok(prompts[2].includes('Your previous answer disagreed with your own earlier draft'));
    assert.ok(prompts[2].includes(JSON.stringify(JSON.stringify(concern.earlier)).slice(1, -1)), 'the earlier cause is quoted');
    assert.equal(result.decision, 'repair_required');
    assert.equal(examiner.report.findings[0].cause, concern.earlier);
    assert.equal(Object.hasOwn(examiner, 'discrepancies'), false);
    assert.equal(reviewDecision(recordOf(f, result)).decision, 'repair_required');
  }
});

test('a restatement that persists after the re-ask is held as review_incomplete and named in the written record', async () => {
  for (const concern of [COVERAGE, ENGINE]) {
    const {f, result, prompts, examiner} = await twoDrafts({concern, drafts: [concern.earlier, concern.later, concern.later], confidence: 'level0'});
    assert.equal(prompts.length, 3);
    assert.equal(result.decision, 'review_incomplete');
    // The earlier concern stands verbatim and is graded; the discrepancy is named with both texts.
    assert.equal(examiner.report.findings[0].cause, concern.earlier);
    assert.equal(examiner.discrepancies.length, 1);
    assert.match(examiner.discrepancies[0], /restated with a different cause than the earlier draft/);
    assert.ok(examiner.discrepancies[0].includes(concern.earlier) && examiner.discrepancies[0].includes(concern.later));
    assert.equal(examiner.scores.hold, `a draft discrepancy persisted after one re-ask: ${examiner.discrepancies[0]}`);
    const record = JSON.parse(JSON.stringify(recordOf(f, result)));
    assert.equal(reviewDecision(record).decision, 'review_incomplete', 'the written record recalculates to the same decision');
    // The hold is part of the record: without it the record claims a decision it no longer derives.
    delete record.result.reviews[0].discrepancies;
    assert.throws(() => reviewDecision(record), /claimed decision differs/);
  }
  // A graded blocking finding outranks the hold, and the discrepancy is still named.
  const {result, examiner} = await twoDrafts({concern: COVERAGE, drafts: [COVERAGE.earlier, COVERAGE.later, COVERAGE.later]});
  assert.equal(result.decision, 'repair_required');
  assert.equal(examiner.discrepancies.length, 1); assert.equal(examiner.scores.hold, undefined);
});

test('an earlier concern dropped from the later draft is carried forward and named when the re-ask drops it again', async () => {
  const {f, result, prompts, examiner} = await twoDrafts({concern: COVERAGE, drafts: [COVERAGE.earlier, null, null], confidence: 'level0'});
  assert.equal(prompts.length, 3);
  assert.equal(result.decision, 'review_incomplete');
  assert.equal(examiner.report.findings[0].cause, COVERAGE.earlier);
  assert.match(examiner.discrepancies[0], /from the earlier draft neither retained nor resolved/);
  assert.equal(reviewDecision(recordOf(f, result)).decision, 'review_incomplete');
});

// One cycle with recorded finding history: the examiner reopens a finding that was closed as advisory (never corrected or
// dismissed), next to a valid reopening of a corrected one. `reopen` answers each examiner investigation in turn.
async function reopened({reopen, prompts = []}) {
  const f = await fixture();
  f.snapshot.prior_findings = [prior(ADVISORY, 'advisory_closed'), prior(COVERAGE.id, 'corrected')]; refresh(f.snapshot);
  const result = await localReview({snapshot: f.snapshot, ask: async task => {
    const response = await f.ask(task);
    if (task.role === 'examiner' && task.phase === 'investigation') {
      prompts.push(task.prompt);
      const evidence = [response.value.report.accounting[0].evidence[0]];
      response.value.report.reopenings = reopen[prompts.length - 1].map(id => id === null ? null : ({id, evidence,
        reason: 'The current trace reaches the changed path again with fresh head evidence.'}));
    }
    return response;
  }});
  return {f, result, prompts, examiner: result.reviews.find(review => review.role === 'examiner')};
}

test('a reopened advisory finding is asked again once and the settled answer ends in a decision', async () => {
  const {f, result, prompts, examiner} = await reopened({reopen: [[ADVISORY, COVERAGE.id], [COVERAGE.id]]});
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].includes(`reopening of finding \\"${ADVISORY}\\", whose recorded state is advisory_closed`));
  assert.equal(result.decision, 'auto_approve');
  assert.deepEqual(examiner.report.reopenings.map(item => item.id), [COVERAGE.id]);
  assert.equal(reviewDecision(recordOf(f, result)).decision, 'auto_approve');
});

test('a reopening that persists after the re-ask is dropped, held as review_incomplete and named in the written record', async () => {
  const {f, result, prompts, examiner} = await reopened({reopen: [[ADVISORY, COVERAGE.id], [ADVISORY, COVERAGE.id]]});
  assert.equal(prompts.length, 2);
  assert.equal(result.decision, 'review_incomplete');
  assert.deepEqual(examiner.report.reopenings.map(item => item.id), [COVERAGE.id], 'only the invalid reopening is dropped');
  assert.deepEqual(examiner.discrepancies, [`reopening of finding "${ADVISORY}", whose recorded state is advisory_closed; only a corrected or dismissed finding reopens`]);
  assert.equal(reviewDecision(recordOf(f, result)).decision, 'review_incomplete');
});

test('a genuinely malformed answer is still rejected, with or without a discrepancy beside it', async () => {
  // A restatement that is itself malformed is rejected, not replaced by the earlier draft.
  await assert.rejects(twoDrafts({concern: COVERAGE, drafts: [COVERAGE.earlier, ' ']}), /missing finding cause/);
  for (const [reopen, pattern] of [
    [[['f'.repeat(64)]], /invalid finding reopening/], // a reopening that names no earlier finding is invented
    [[[null, ADVISORY]], /Invalid acceptance evidence/],
  ]) {
    const prompts = [];
    await assert.rejects(reopened({reopen, prompts}), pattern);
    assert.equal(prompts.length, 1, 'a malformed answer is not asked again');
  }
  const f = await fixture();
  await assert.rejects(localReview({snapshot: f.snapshot, ask: async task => {
    const response = await f.ask(task);
    if (task.phase === 'investigation') response.value.report.resolutions = 'none';
    return response;
  }}), /Invalid acceptance evidence/);
  // A record whose discrepancy register is not a list of named discrepancies does not verify.
  const {f: g, result} = await twoDrafts({concern: COVERAGE, drafts: [COVERAGE.earlier, COVERAGE.later, COVERAGE.later], confidence: 'level0'});
  for (const register of [[], [42], ['x'.repeat(4001)], 'named']) {
    const record = recordOf(g, structuredClone(result)); record.result.reviews[0].discrepancies = register;
    assert.throws(() => reviewDecision(record), /Invalid draft discrepancy record/);
  }
});

test('a chunked unit, which has no record to hold a discrepancy, stops when it persists after the re-ask', async () => {
  const f = await fixture();
  f.snapshot.prior_findings = [prior(ADVISORY, 'advisory_closed')]; refresh(f.snapshot);
  let asked = 0;
  await assert.rejects(investigate({snapshot: f.snapshot, role: 'examiner', drafts: [], usage: [], addSources: async () => {}, ask: async task => {
    asked++;
    const response = await f.ask(task);
    response.value.report.reopenings = [{id: ADVISORY, evidence: [response.value.report.accounting[0].evidence[0]], reason: 'Fictional reason.'}];
    return response;
  }}), /A draft discrepancy persisted after one re-ask: reopening of finding/);
  assert.equal(asked, 2);
});

test('discrepancies are classified from the drafts alone and only an approval is held', () => {
  const concern = {id: 'a', path: 'p', cause: 'earlier cause', obligation: 'o'};
  const drafts = [{findings: [concern]}];
  // A report without a reopening register (no review manifest) and a dropped concern.
  assert.deepEqual(discrepancies({findings: [], resolutions: []}, {}, drafts), [{kind: 'dropped', id: 'a', earlier: 'earlier cause'}]);
  assert.deepEqual(discrepancies({findings: [{...concern, path: 'q'}], resolutions: []}, {}, drafts),
    [{kind: 'restated', id: 'a', field: 'path', earlier: 'p', later: 'q'}]);
  // A reopening of the role's own earlier finding: that finding has no closed state.
  assert.deepEqual(discrepancies({findings: [concern], resolutions: [], reopenings: [{id: 'a'}]}, {}, drafts), [{kind: 'reopening', id: 'a', state: 'open'}]);
  assert.deepEqual(discrepancies({findings: [], resolutions: [{id: 'a'}], reopenings: [{id: 'a'}]}, {prior_findings: [{id: 'a', state: 'dismissed'}]}, drafts), []);
  for (const report of [{findings: [], resolutions: {}}, {findings: [], resolutions: [], reopenings: {}}]) assert.deepEqual(discrepancies(report, {}, drafts), []);
  assert.equal(describe({kind: 'dropped', id: 'a', earlier: 'x'.repeat(2000)}).length < 1100, true, 'quoted text is bounded');
  const scores = {decision: 'auto_approve', findings: []};
  assert.equal(held(scores, {}), scores);
  assert.equal(held({decision: 'blocked_integrity'}, {discrepancies: ['named']}).decision, 'blocked_integrity');
  assert.deepEqual(held(scores, {discrepancies: ['one', 'two']}),
    {decision: 'review_incomplete', findings: [], hold: 'a draft discrepancy persisted after one re-ask: one; two'});
});
