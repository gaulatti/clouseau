'use strict';
// The acceptance-ledger matrix at the gate boundary: which pull request ledger a verified local receipt accepts, at the
// assessment and at the gate's write boundary, and which ledger the gate then publishes. Kept apart from
// acceptance-controller.test.cjs and acceptance-controller-own-ledger.test.cjs (whose fixtures are copied here, not shared)
// so a change here does not resend those files as review evidence.
//
// Notation: L = the pull request ledger findings; In = the receipt's signed local history (`local_previous.findings`, bound to
// `snapshot.prior_findings`); Out = reconcile(result, snapshot, In), what the gate publishes; Leg = reconcile(result, snapshot,
// record.previous.findings), the legacy form (`previous` is always `{comment: null, findings: []}` for a local receipt).
// The accepted ledgers: L ∈ {In, Out, Leg}, or an empty ledger L = [] (the record's own signed `previous`).
//
// Where In comes from: without the base's `"review_history": "pull_request"`, `clouseau review` signs this machine's local
// history; with it, the pull request's ledger, read and validated by review-history.cjs `priorFindings` (the function
// runReview calls), so In = L by construction. A `reviewHistory` row builds its later receipt from that function's answer to a
// gh stand-in serving the row's ledger comment. CI never reads the key: the gate's rule is the same for every row.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createPolicy} = require('./policy.cjs');
const {modelTemplate} = require('./acceptance-review.cjs');
const {digest, FACTORS} = require('./acceptance.cjs');
const {MARKER, reconcile, publication} = require('./acceptance-ledger.cjs');
const {issueReceipt, reviewDecision, verifyReceipt, DOMAIN} = require('./local-receipt.cjs');
const {verifyRecord} = require('./acceptance-controller.cjs');
const {refresh} = require('./acceptance-sources.cjs');
const reviewHistory = require('./review-history.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');

const config = {...require('../test/fixtures/config.json'), version: 2, repository_policy: '.github/clouseau.md', readme: 'README.md', acceptance: {
  examiner: 'deepseek-flash', challenger: 'deepseek-flash', grader: 'deepseek', grading_model: 'deepseek-flash', repair_attempts: 2,
}};
const STATE = /<!-- clouseau-state:([A-Za-z0-9+/=]+) -->/;
const stateOf = body => JSON.parse(Buffer.from(body.match(STATE)[1], 'base64').toString('utf8'));
const withState = (body, mutate) => {
  const value = stateOf(body); mutate(value);
  return body.replace(STATE, `<!-- clouseau-state:${Buffer.from(JSON.stringify(value)).toString('base64')} -->`);
};
const bot = (id, body) => ({id, user: {login: 'github-actions[bot]', type: 'Bot'}, body});
const FOREIGN = {id: 'f'.repeat(64), kind: 'technical', blocking: false, state: 'advisory_closed', title: 'Another review finding',
  path: 'src/upload.test.js', cause: 'A finding this receipt never made.', obligation: 'Keep the history the receipt signed.'};
// A finding of a hosted review the receipt never saw.
const HOSTED = {...FOREIGN, id: 'd'.repeat(64), title: 'A hosted review finding', cause: 'A hosted review recorded this after the receipt.'};
const ledgerWrites = f => f.state.writes.filter(item => ['create-ledger', 'update-ledger'].includes(item.name) && item.args.body.includes(MARKER));
const approvals = f => f.state.writes.filter(item => item.name === 'approve').length;
const confirmation = f => ({id: 950, user: {login: config.manual_reviewer, type: 'User'}, body: `/approve-intent ${f.state.pr.head.sha}`});
const same = (left, right) => digest(left) === digest(right);

// The findings a review reports. An advisory finding scores below the defect threshold (confidence 0.5, as withAdvisory in
// acceptance-controller-own-ledger.test.cjs): `advisory_closed`, and the decision stays `auto_approve`. A blocking one has every
// gate still satisfied (as withFinding in test/local-review-fixture.cjs): `confirmed`, the decision `repair_required`, signable
// only under the protected `local_review.human_review: "signed"` as the owner-decision hold. The same `key` names the same
// finding (path, cause and obligation, so the same ledger identifier) in every review that reports it.
function report(copy, key, {blocking = false, role = 0} = {}) {
  const item = copy.result.reviews[role].report;
  const [evidence] = item.accounting[0].evidence;
  item.findings.push({id: `fictional-${key}`, title: `Fictional finding ${key}`, path: item.accounting[0].path,
    cause: `The changed path leaves concern ${key} open.`, trigger: 'A fictional reading.', consequence: 'A fictional slower review.',
    obligation: `Settle concern ${key}.`, evidence: [evidence],
    factors: Object.fromEntries(FACTORS.defect.map(name => [name, {value: blocking ? (name.includes('excess') ? 0 : 1) : name === 'confidence' ? 0.5 : 1,
      evidence: [evidence], reason: 'Established by the cited source.'}])),
    blast_radius: 1, opportunity: {mechanical: false, beneficial: false, within_scope: false, verified: false}, repair_paths: [item.accounting[0].path]});
}
// Both reviews resolve an earlier blocking finding, citing current-revision evidence.
function resolve(copy, id, state = 'corrected') {
  for (const review of copy.result.reviews) {
    review.report.resolutions.push({id, state, reason: `The current revision settles ${state === 'corrected' ? 'and repairs' : 'and disproves'} it.`,
      evidence: [review.report.accounting[0].evidence[0]]});
  }
}

const ACCEPTED = {decision: 'owner_decision'};
const REFUSED = {decision: 'review_incomplete', cause: 'receipt_history_changed'};
const CHANGED = 'Acceptance history changed; reassess the current record';

// Each row: `build` signs the receipts and returns the forms {L, In, Out, Leg} (L null: no ledger). `assess` is the expected
// assessment after the owner's `/approve-intent`; `gate` the expected gate outcome for the record that assessment produced
// (only an accepted assessment produces one) and `publishes` the form it then publishes; `boundary` the expected outcome at
// the write boundary for a record assessed before the ledger was on the pull request (default: `gate`). `vsMain` compares the
// behaviour with main 80d4cfc, which accepts L ∈ {[], Out, Leg} only.
const ROWS = [
  {name: '1. no ledger', vsMain: 'same', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => report(copy, 'B')});
      return {...later, L: null};
    }},
  {name: '2. same receipt, second run (L = Out)', vsMain: 'same', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => report(copy, 'B')});
      return {...later, L: later.Out};
    }},
  {name: '3. later receipt, identical findings (In = Out = L)', vsMain: 'same', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => report(copy, 'A')});
      assert.ok(same(later.In, later.Out), 'the later review re-finds A unchanged');
      return {...later, L: first.Out};
    }},
  {name: '4. later receipt adds a finding (L = In, Out = In + B)', vsMain: 'better', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => {report(copy, 'A'); report(copy, 'B');}});
      assert.equal(later.Out.length, 2); assert.equal(later.Leg.length, 2);
      return {...later, L: first.Out};
    }},
  // A non-blocking re-find keeps A `advisory_closed` (row 3). The only other state a signable receipt gives a re-found A is a
  // blocking re-find: `repair_required`, signable only under `human_review: "signed"` as the owner-decision hold.
  {name: '5. later receipt re-finds A blocking (human_review: "signed")', vsMain: 'better', human: true, assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => report(copy, 'A', {blocking: true})});
      assert.equal(later.copy.result.decision, 'repair_required');
      assert.deepEqual(later.Out.map(item => [item.id, item.state, item.blocking]), [[first.Out[0].id, 'confirmed', true]]);
      return {...later, L: first.Out};
    }},
  // A closed finding reopens only through a blocking re-find (a non-blocking one leaves it closed) with a reopening citing fresh
  // current-source evidence (reconcile, review_manifest_version), so again only under `human_review: "signed"`. History: review 1
  // found A blocking, review 2 dismissed it, both published; review 3 reopens it.
  {name: '6. later receipt reopens a dismissed finding (human_review: "signed")', vsMain: 'better', human: true, assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A', {blocking: true})});
      const id = first.Out[0].id;
      const second = h.sign({history: first.Out, review: copy => resolve(copy, id, 'dismissed')});
      assert.equal(second.Out[0].state, 'dismissed');
      // A non-blocking re-find leaves A dismissed; a blocking re-find without fresh evidence leaves it unresolved, unsignable.
      assert.equal(h.reconciled(h.draft(second.Out, copy => report(copy, 'A')), second.Out)[0].state, 'dismissed');
      assert.throws(() => h.issue(h.draft(second.Out, copy => report(copy, 'A', {blocking: true}))), /only a passing review can be signed/);
      const later = h.sign({history: second.Out, review: copy => {
        report(copy, 'A', {blocking: true});
        const item = copy.result.reviews[0].report;
        // Fresh current-source evidence: a quote whose bytes differ from the evidence the dismissal cited (the whole file).
        const source = `${copy.snapshot.head_sha}:src/upload.test.js`;
        item.evidence.push({id: 'reopen-proof', source, start: 10, end: 10, quote: copy.snapshot.sources[source].content.split('\n')[9]});
        item.reopenings.push({id, reason: 'The current revision reintroduces the dismissed defect.', evidence: ['reopen-proof']});
      }});
      assert.deepEqual(later.Out.map(item => [item.state, item.blocking]), [['confirmed', true]], 'review 3 reopens A');
      return {...later, L: second.Out};
    }},
  {name: '7. a hosted review changed the ledger in between (L = In + H)', vsMain: 'same', assess: REFUSED, gate: CHANGED,
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => report(copy, 'B')});
      return {...later, L: [...first.Out, {...HOSTED}]};
    }},
  ...Object.entries({
    foreign: forms => [{...FOREIGN, id: 'c'.repeat(64)}],
    extra: forms => [...forms.In, {...FOREIGN, id: 'c'.repeat(64)}],
    'changed-state': forms => [{...forms.In[0], state: 'confirmed', blocking: true}, ...forms.In.slice(1)],
    missing: forms => forms.In.slice(0, 1),
  }).map(([variant, change]) => ({name: `8. ${variant} finding relative to In`, vsMain: 'same', assess: REFUSED, gate: CHANGED,
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: [...first.Out, {...FOREIGN}], review: copy => report(copy, 'B')});
      return {...later, L: change(later)};
    }})),
  // Main's first condition: an existing but empty ledger equals the record's own signed `previous` (`[]`), so the assessment
  // accepts it and records the comment; the write boundary, for a record assessed without it, does not.
  {name: '8. EDGE: an existing but empty ledger (L = []) passes main\'s first condition', vsMain: 'same', assess: ACCEPTED, gate: 'approve', publishes: 'Out', boundary: CHANGED,
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: [...first.Out, {...FOREIGN}], review: copy => report(copy, 'B')});
      return {...later, L: []};
    }},
  // 9. Receipt 1 had a non-empty local history; a gate published it in the legacy form, reconciled with `[]`. Receipt 2 is
  // reviewed against the local history `clouseau review` wrote after review 1 (without the key) or against the ledger (with it).
  {name: '9. without review_history — legacy-form ledger, then a later receipt', vsMain: 'same', assess: REFUSED, gate: CHANGED,
    build: h => {
      const first = h.sign({history: [{...FOREIGN}], review: copy => report(copy, 'A')});
      assert.notDeepEqual(first.Leg, first.Out);
      const later = h.sign({history: first.Out, review: copy => report(copy, 'B')});
      return {...later, L: first.Leg};
    }},
  {name: '9. with review_history — legacy-form ledger, then a later receipt', reviewHistory: true, vsMain: 'better', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: async h => {
      const first = h.sign({history: [{...FOREIGN}], review: copy => report(copy, 'A')});
      const In = await h.select(first.Leg, first.Out);
      assert.deepEqual(In.warnings, [], 'no local finding is a blocker');
      const later = h.sign({history: In.findings, review: copy => report(copy, 'B')});
      return {...later, L: first.Leg};
    }},
  {name: '10. three receipts in sequence, all published (L = Out2 = In3)', vsMain: 'better', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const second = h.sign({history: first.Out, review: copy => report(copy, 'B')});
      const third = h.sign({history: second.Out, review: copy => report(copy, 'C')});
      return {...third, L: second.Out};
    }},
  // 11. Review 2 found blocking B; it was never signed nor published, but `clouseau review` wrote its local history.
  {name: '11. without review_history — an unpublished intermediate review (repair rounds)', vsMain: 'same', assess: REFUSED, gate: CHANGED,
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const second = h.draft(first.Out, copy => report(copy, 'B', {blocking: true}));
      assert.equal(second.result.decision, 'repair_required');
      const history = h.reconciled(second, first.Out);
      assert.deepEqual(history.map(item => item.state).sort(), ['advisory_closed', 'confirmed']);
      const id = history.find(item => item.blocking).id;
      const third = h.sign({history, review: copy => resolve(copy, id)});
      assert.deepEqual(third.Out.map(item => item.state).sort(), ['advisory_closed', 'corrected']);
      return {...third, L: first.Out};
    }},
  // With the key review 3 is reviewed against L = Out1: the unpublished B is not carried in, and the review names it. Its
  // forms are ones main's rule accepts too (Out3 = L); without the key no receipt of this pull request ever had them.
  {name: '11. with review_history — an unpublished intermediate review (repair rounds)', reviewHistory: true, vsMain: 'same', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: async h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const second = h.draft(first.Out, copy => report(copy, 'B', {blocking: true}));
      const history = h.reconciled(second, first.Out);
      const id = history.find(item => item.blocking).id;
      const In = await h.select(first.Out, history);
      assert.equal(In.warnings.length, 1);
      assert.ok(In.warnings[0].startsWith(`Local-only finding not on the pull request ledger: ${id} "Fictional finding B" (confirmed)`), In.warnings[0]);
      const third = h.sign({history: In.findings, review: () => {}});
      assert.ok(same(third.Out, first.Out), 'review 3 carries Out1 forward');
      return {...third, L: first.Out};
    }},
  // 13. Another machine, or a cleared state directory: `readHistory` finds nothing, so without the key In = [].
  {name: '13. without review_history — a second machine reviews a pull request that already has a ledger', vsMain: 'same', assess: REFUSED, gate: CHANGED,
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: [], review: copy => report(copy, 'B')});
      return {...later, L: first.Out};
    }},
  {name: '13. with review_history — a second machine reviews a pull request that already has a ledger', reviewHistory: true, vsMain: 'better', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: async h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const In = await h.select(first.Out, []);
      const later = h.sign({history: In.findings, review: copy => report(copy, 'B')});
      return {...later, L: first.Out};
    }},
  // 14. A receipt whose history was built before the feature (an older CLI, or a review signed before the key was set) carries
  // the local history it had; CI judges it by the receipt alone, exactly as before this change.
  {name: '14. no worse: a history built before the feature that equals the ledger', vsMain: 'better', assess: ACCEPTED, gate: 'approve', publishes: 'Out',
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: first.Out, review: copy => {report(copy, 'A'); report(copy, 'B');}});
      return {...later, L: first.Out};
    }},
  {name: '14. no worse: a history built before the feature that differs from the ledger', vsMain: 'same', assess: REFUSED, gate: CHANGED,
    build: h => {
      const first = h.sign({review: copy => report(copy, 'A')});
      const later = h.sign({history: [...first.Out, {...FOREIGN}], review: copy => report(copy, 'B')});
      return {...later, L: first.Out};
    }},
];

// Main 80d4cfc accepts, at the assessment, L ∈ {[], Out, Leg} (no ledger is no history). This change adds L = In.
const mainAccepts = forms => forms.L === null || [[], forms.Out, forms.Leg].some(form => same(forms.L, form));
const accepts = forms => mainAccepts(forms) || same(forms.L, forms.In);

// Main 80d4cfc's rule and this rule are the gate's; a `reviewHistory` row differs from its pair only in the receipt's In.
test('ledger matrix — no row is worse than main; without review_history rows 9, 11 and 13 stay refused, with it they are accepted, and row 14 is unchanged', () => {
  assert.ok(ROWS.every(row => ['better', 'same'].includes(row.vsMain)));
  assert.deepEqual(ROWS.filter(row => /KNOWN/.test(row.name)), [], 'no row is left as a known refusal');
  for (const number of ['9.', '11.', '13.']) {
    const pair = ROWS.filter(row => row.name.startsWith(`${number} `));
    assert.deepEqual(pair.map(row => Boolean(row.reviewHistory)), [false, true], number);
    const [without, keyed] = pair;
    assert.ok(without.name.includes('without review_history'), without.name);
    assert.equal(without.vsMain, 'same'); assert.equal(without.assess, REFUSED); assert.equal(without.gate, CHANGED);
    assert.ok(keyed.name.includes('with review_history'), keyed.name);
    assert.equal(keyed.assess, ACCEPTED); assert.equal(keyed.gate, 'approve');
  }
  // Only those three rows depend on the key; every other row, row 14 included, is the receipt as before.
  assert.deepEqual(ROWS.filter(row => row.reviewHistory).map(row => row.name.split(' ')[0]), ['9.', '11.', '13.']);
  const pinned = ROWS.filter(row => row.name.startsWith('14. '));
  assert.equal(pinned.length, 2);
  for (const row of pinned) assert.ok(row.name.includes('no worse') && !row.reviewHistory, row.name);
  assert.deepEqual(pinned.map(row => row.assess), [ACCEPTED, REFUSED]);
});
