'use strict';
// Mocked unit test of the hosted chunked paths of acceptance-controller.cjs (docs/chunked-hosted.md). It stands in for the
// filesystem-backed hosted-chunked-flow.int.spec.cjs, which no CI unit-test command runs. Every collaborator is replaced: the
// collection, the chunked review and verifier, the ledger, the repository files and the GitHub client. Nothing touches the
// filesystem, the network or a provider.

const {test, mock} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const hostedChunked = require('./hosted-chunked.cjs');
const wiring = require('./chunked-wiring.cjs');
const {digest} = require('./acceptance.cjs');
// Loaded before any mock so the real modules are in the cache when the stubs are installed.
require('./acceptance-controller.cjs');

const PATHS = ['acceptance-controller', 'acceptance', 'acceptance-sources', 'acceptance-review', 'acceptance-ledger', 'chunked-record']
  .map(name => require.resolve(`./${name}.cjs`));

// acceptance-controller.cjs destructures these modules at load, so a stub must be in the module cache before it loads. This loads
// a fresh copy of the controller with those collaborators replaced, then restores the cache so other tests are unaffected.
function loadController(stubs) {
  const saved = PATHS.map(file => require.cache[file]);
  for (const [name, exports] of Object.entries(stubs)) {
    const file = require.resolve(`./${name}.cjs`);
    require.cache[file] = {id: file, filename: file, loaded: true, exports: {...require(file), ...exports}};
  }
  delete require.cache[PATHS[0]];
  try {
    return require('./acceptance-controller.cjs');
  } finally {
    PATHS.forEach((file, index) => { if (saved[index]) require.cache[file] = saved[index]; else delete require.cache[file]; });
  }
}

// Only the protected policy file is replaced; the module loader reads sources through the same function.
const readPolicy = () => { const original = fs.readFileSync; mock.method(fs, 'readFileSync', (file, ...rest) => /change-acceptance\.md$/.test(String(file)) ? POLICY : original(file, ...rest)); };
const seam = state => ({dispositions: [{seam: 's1', state}]});
const REVIEWS = [{role: 'examiner', integration: []}, {role: 'challenger', integration: []}];
const POLICY = 'policy text';
let approval = 'auto_approve';
const common = {
  'acceptance': {validateApproval: () => ({decision: approval})},
  'acceptance-review': {validateInspection: () => ({}), reviewChange: async () => ({decision: 'auto_approve', reviews: REVIEWS}),
    combine: reviews => reviews.every(review => review.scores.decision === 'auto_approve') ? 'auto_approve' : 'review_incomplete'},
  'acceptance-ledger': {priorState: () => ({findings: []}), reconcile: () => ({unresolved: [], findings: []}), publication: () => ({})},
};
const verifierFor = (snapshotDigest = 'snap') => ({'chunked-record': {chunkedVerifier: () => ({snapshotDigest: () => snapshotDigest,
  reviews: () => REVIEWS.map(review => ({...review, report: {gates: []}}))})}});

// A stored hosted chunked record is verified through the chunked verifier (never the single-snapshot path): a seam left open
// holds approval, a closed one does not, a review that was not an approval is kept as it was, and altered evidence is refused.
function stored(state, config) {
  const record = {snapshot: {digest: 'snap', head_sha: 'a'.repeat(40), base_sha: 'b'.repeat(40), number: 3, config_digest: digest(config),
    policy_digest: digest(POLICY)}, partition: {units: []}, seams: [], previous: {findings: []}, controls: false,
  result: {reviews: REVIEWS.map(review => ({...review, integration: [seam(state)]}))}};
  return {record, assessment: {version: 2, number: 3, head_sha: 'a'.repeat(40), base_sha: 'b'.repeat(40), record_digest: digest(record)}};
}

test('a hosted chunked record is verified through the chunked verifier: an open seam holds approval, a closed one does not, a non-approval is kept', () => {
  readPolicy();
  try {
    const config = {acceptance: {}};
    const run = (state, decision, load = {...common, ...verifierFor()}) => {
      const {record, assessment} = stored(state, config);
      return loadController(load).verifyRecord(record, {...assessment, decision}, config);
    };
    approval = 'auto_approve';
    assert.deepEqual(run('checked', 'auto_approve').state.unresolved, []);
    assert.throws(() => run('checked', 'review_incomplete'), error => error.code === 'DECISION_MISMATCH' && error.derived === 'auto_approve');
    assert.deepEqual(run('missing', 'review_incomplete').state.unresolved, []);
    assert.throws(() => run('missing', 'auto_approve'), error => error.code === 'DECISION_MISMATCH' && error.derived === 'review_incomplete');
    approval = 'repair_required';
    assert.throws(() => run('missing', 'auto_approve'), error => error.code === 'DECISION_MISMATCH' && error.derived === 'review_incomplete');
    assert.throws(() => run('checked', 'review_incomplete', {...common, ...verifierFor('other')}), /altered evidence snapshot/);
  } finally {
    approval = 'auto_approve';
    mock.restoreAll();
  }
});

// The assessment of a change above the single-snapshot budget: the collection is forced unbounded, the chunked review is replaced,
// and the record that results is a version 3 record carrying the partition and seams, written once and never repaired.
function policyWith({config, collect}) {
  const snapshot = {digest: 'snap', sources: {}, prior_findings: []};
  const controller = loadController({...common, ...verifierFor(),
    'acceptance-sources': {collectSnapshot: async options => collect(options, snapshot), refresh: target => target}});
  const legacy = {technicalRun: async () => ({}), purposeConfirmation: async () => null, managedExemptions: async () => ({exempt: [], protect: [], notices: []}),
    scopeReason: () => null};
  return {policy: controller.createAcceptancePolicy(config, legacy)};
}

const github = {paginate: async () => [], rest: {pulls: {get: async () => ({data: {state: 'open', draft: false, number: 3, user: {login: 'author'},
  head: {sha: 'a'.repeat(40)}, base: {sha: 'b'.repeat(40), ref: 'main'}}}), listFiles: () => {}}, issues: {listComments: () => {}}}};
const context = {repo: {owner: 'o', repo: 'r'}, payload: {pull_request: {number: 3}}};

function install(writes) {
  mock.method(fs, 'mkdirSync', () => {});
  mock.method(fs, 'writeFileSync', (file, text) => { writes.push({file, text}); });
  readPolicy();
  mock.method(wiring, 'fileJournal', file => ({journal: file}));
}

test('a forced hosted chunked review collects without the size cap, stores a version 3 record once, checks the transport and proposes no repair', async () => {
  const writes = [], collected = [], reviewed = [], transports = [];
  install(writes);
  mock.method(hostedChunked, 'settings', () => ({force: true}));
  mock.method(hostedChunked, 'review', async args => { reviewed.push(args); return {result: {decision: 'auto_approve', reviews: REVIEWS, usage: []}, partition: {units: []}, seams: [{id: 's1'}]}; });
  mock.method(hostedChunked, 'checkTransport', (mode, text) => { transports.push({mode, text}); });
  try {
    const config = {base_branch: 'main', acceptance: {}, verification: {steps: []}};
    const {policy} = policyWith({config, collect: (options, snapshot) => { collected.push(options.unbounded); return snapshot; }});
    const assessment = await policy.assess({github, context, recordPath: 'work/record.json', fetchImpl: async () => { throw new Error('no provider'); },
      retryWait: async () => {}, ignoreReceipt: true});
    assert.equal(assessment.decision, 'auto_approve');
    assert.deepEqual(collected, [true], 'the collection was unbounded and made once');
    assert.equal(reviewed.length, 1);
    assert.equal(reviewed[0].scope, 'snap');
    assert.deepEqual(reviewed[0].journal, {journal: 'work/record.json.journal'});
    const stored = writes.find(item => item.file === 'work/record.json');
    const parsed = JSON.parse(stored.text);
    assert.equal(parsed.version, 3);
    assert.deepEqual(parsed.partition, {units: []});
    assert.deepEqual(parsed.seams, [{id: 's1'}]);
    assert.equal(assessment.record_digest, digest(parsed));
    assert.equal(transports.length, 1);
    assert.equal(writes.some(item => item.file.endsWith('.repair.json')), false, 'a chunked record produces no repair proposal');
  } finally {
    mock.restoreAll();
  }
});

test('an unforced hosted chunked review is collected again without the cap only when the first collection was too large; other errors and a disabled feature fail as before', async () => {
  const writes = [], collected = [];
  install(writes);
  mock.method(hostedChunked, 'review', async () => ({result: {decision: 'auto_approve', reviews: REVIEWS, usage: []}, partition: {units: []}, seams: []}));
  mock.method(hostedChunked, 'checkTransport', () => {});
  const config = {base_branch: 'main', acceptance: {}, verification: {steps: []}};
  const assess = policy => policy.assess({github, context, recordPath: 'work/record.json', fetchImpl: async () => {}, retryWait: async () => {}, ignoreReceipt: true});
  try {
    // Too large for one snapshot, feature on: collected again unbounded and reviewed in units.
    mock.method(hostedChunked, 'settings', () => ({force: false}));
    const oversize = policyWith({config, collect: (options, snapshot) => {
      collected.push(options.unbounded);
      if (!options.unbounded) throw Object.assign(new Error('Complete review evidence exceeds the source budget'), {});
      return snapshot;
    }});
    assert.equal((await assess(oversize.policy)).decision, 'auto_approve');
    assert.deepEqual(collected, [false, true]);
    // Another failure is not retried as a chunked review: it is the one failure it always was.
    const other = policyWith({config, collect: () => { throw new Error('GitHub is unavailable'); }});
    assert.equal((await assess(other.policy)).decision, 'review_incomplete');
    // The feature off: a size failure is not retried either.
    mock.method(hostedChunked, 'settings', () => null);
    const off = policyWith({config, collect: () => { throw new Error('Complete review evidence exceeds the source budget'); }});
    const held = await assess(off.policy);
    assert.equal(held.decision, 'review_incomplete');
    assert.equal(held.cause, 'evidence_budget');
  } finally {
    mock.restoreAll();
  }
});

test('a hosted chunked hold names its own cause and reason instead of being classified as a failure', async () => {
  const writes = [];
  install(writes);
  mock.method(hostedChunked, 'settings', () => ({force: true}));
  mock.method(hostedChunked, 'review', async () => { throw new hostedChunked.HostedChunkedHold('chunked_unit_cap', 'Held, not failed: the unit cap'); });
  try {
    const config = {base_branch: 'main', acceptance: {}, verification: {steps: []}};
    const {policy} = policyWith({config, collect: (options, snapshot) => snapshot});
    const held = await policy.assess({github, context, recordPath: 'work/record.json', fetchImpl: async () => {}, retryWait: async () => {}, ignoreReceipt: true});
    assert.equal(held.decision, 'review_incomplete');
    assert.equal(held.cause, 'chunked_unit_cap');
    assert.equal(held.reason, 'Held, not failed: the unit cap');
  } finally {
    mock.restoreAll();
  }
});

// A signed local receipt whose record is partitioned keeps the local path: the receipt verification derives the merged reviews,
// and the partition and seams are bound to the signed record besides the snapshot, result and controls.
test('a partitioned local receipt is verified through the receipt, and a substituted partition is refused', () => {
  readPolicy();
  const receipts = require('./local-receipt.cjs');
  try {
    const config = {acceptance: {}};
    const {record, assessment} = stored('checked', config);
    record.local_receipt = {payload: {}}; record.seams = []; record.previous = {findings: []}; record.local_previous = [];
    const signedReviews = REVIEWS.map(review => ({...review, scores: {decision: 'auto_approve'}}));
    let signedRecord = structuredClone(record);
    mock.method(receipts, 'verifyReceipt', () => ({record: signedRecord, reviews: signedReviews, human_review: false}));
    const run = () => loadController({...common, ...verifierFor()}).verifyRecord(record, {...assessment, record_digest: digest(record), decision: 'auto_approve'}, config);
    assert.deepEqual(run().state.unresolved, []);
    signedRecord = {...structuredClone(record), partition: {units: [{id: 'other'}]}};
    assert.throws(run, /Local review record was substituted/);
  } finally {
    mock.restoreAll();
  }
});
