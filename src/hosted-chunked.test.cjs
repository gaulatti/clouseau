'use strict';

const {test, mock} = require('node:test');
const assert = require('node:assert/strict');
const hosted = require('./hosted-chunked.cjs');
const wiring = require('./chunked-wiring.cjs');
const {ChunkedReviewRefusal} = require('./chunked-review.cjs');
const {validateConfig} = require('./config.cjs');
const {CONFIG} = require('../test/hosted-large-pr.cjs');

// hosted-chunked.cjs destructures chunkedReview at load, so a stub must be in the module cache before it loads. This loads a
// fresh copy of hosted-chunked.cjs with that one collaborator replaced, then restores the cache so other tests are unaffected.
function loadWithChunkedReview(chunkedReview) {
  const hostedPath = require.resolve('./hosted-chunked.cjs'), reviewPath = require.resolve('./chunked-review.cjs');
  const savedHosted = require.cache[hostedPath], savedReview = require.cache[reviewPath];
  require.cache[reviewPath] = {id: reviewPath, filename: reviewPath, loaded: true, exports: {...require('./chunked-review.cjs'), chunkedReview}};
  delete require.cache[hostedPath];
  try {
    return require('./hosted-chunked.cjs');
  } finally {
    if (savedReview) require.cache[reviewPath] = savedReview; else delete require.cache[reviewPath];
    if (savedHosted) require.cache[hostedPath] = savedHosted; else delete require.cache[hostedPath];
  }
}

const ACTIVE = {max_units: 5, max_input_tokens: 1000000, params: {C: 1}, concurrency: 2, unit_deadline_ms: 1000, integration_cap: 3,
  integration_call_seams: 4, integration_max_seams: 5};
const reviewArgs = (extra = {}) => ({snapshot: {marker: 'snap', sources: {}}, active: ACTIVE, config: {examiner: 'x'},
  fetchImpl: async () => { throw new Error('no provider in this unit test'); }, wait: async () => {}, log() {}, observe() {}, journal: {},
  scope: 'digest', ...extra});

// Mocked stand-in for the review path that only the filesystem-backed integration spec reached: the planning hooks and the
// chunked review are replaced; no provider, repository or filesystem is used.
test('the hosted review plans, checks the caps and hands the units to the chunked review with the protected parameters', async () => {
  try {
    const calls = [];
    const hosted = loadWithChunkedReview(async args => { calls.push(args); return {result: {decision: 'auto_approve', reviews: []}, partition: {units: [{id: 'u1'}]}}; });
    const plan = {units: [{id: 'u1', cost: 10}]}, seams = [{id: 's1'}];
    mock.method(wiring, 'activeHooks', () => ({plan: snapshot => { assert.equal(snapshot.marker, 'snap'); return plan; },
      seams: args => { assert.equal(args.plan, plan); return seams; }}));
    const run = await hosted.review(reviewArgs());
    assert.deepEqual(run, {result: {decision: 'auto_approve', reviews: []}, partition: {units: [{id: 'u1'}]}, seams});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].plan, plan);
    assert.deepEqual(calls[0].seams, seams);
    assert.equal(calls[0].scope, 'digest');
    assert.equal(typeof calls[0].ask, 'function');
    assert.deepEqual(calls[0].chunked, {params: ACTIVE.params, concurrency: 2, unit_deadline_ms: 1000, integration_cap: 3,
      integration_call_seams: 4, integration_max_seams: 5});
  } finally {
    mock.restoreAll();
  }
});

test('a chunked review that stops is held with its cause named, a cap is held before any call, and other failures are not held', async () => {
  try {
    mock.method(wiring, 'activeHooks', () => ({plan: () => ({units: [{cost: 1}]}), seams: () => []}));
    const stopping = loadWithChunkedReview(async () => { throw new ChunkedReviewRefusal('integration_incomplete', 'a seam was left open'); });
    await assert.rejects(stopping.review(reviewArgs()), error => error.name === 'HostedChunkedHold' &&
      error.cause_code === 'chunked_integration_incomplete' && /Held, not failed: the chunked review stopped: a seam was left open/.test(error.message));
    const failing = loadWithChunkedReview(async () => { throw new Error('provider exploded'); });
    await assert.rejects(failing.review(reviewArgs()), error => error.message === 'provider exploded' && error.name !== 'HostedChunkedHold');
    let called = 0;
    const capped = loadWithChunkedReview(async () => { called++; return {}; });
    mock.method(wiring, 'activeHooks', () => ({plan: () => ({units: Array.from({length: 6}, () => ({cost: 1}))}), seams: () => []}));
    await assert.rejects(capped.review(reviewArgs()), error => error.cause_code === 'chunked_unit_cap');
    assert.equal(called, 0, 'the unit cap holds before any chunked review starts');
  } finally {
    mock.restoreAll();
  }
});

test('problem names what is wrong with the protected object', () => {
  for (const value of [null, 'on', [], 3]) assert.equal(hosted.problem(value), 'must be an object');
  assert.equal(hosted.problem({}), 'enabled must be a boolean');
  assert.equal(hosted.problem({enabled: 'yes'}), 'enabled must be a boolean');
  for (const name of ['max_units', 'max_input_tokens']) {
    for (const bad of [0, -1, 1.5, '3', null]) assert.equal(hosted.problem({enabled: true, [name]: bad}), `${name} must be a positive integer`);
  }
  assert.match(hosted.problem({enabled: true, concurrency: 99}), /no larger than the defaults/);
  assert.match(hosted.problem({enabled: true, unknown: 1}), /unknown or malformed/);
  assert.match(hosted.problem({enabled: true, params: {C: 450001, S: 1}}), /params/);
  assert.equal(hosted.problem({enabled: false}), null);
  assert.equal(hosted.problem({enabled: true, max_units: 10 ** 9, max_input_tokens: 10 ** 12, force: true, concurrency: 2}), null);
});

test('settings are off unless a maintainer enables them, and an invalid object never degrades to off', () => {
  assert.equal(hosted.settings(undefined), null);
  assert.equal(hosted.settings({}), null);
  assert.equal(hosted.settings({chunked_hosted: {enabled: false}}), null);
  assert.throws(() => hosted.settings({chunked_hosted: {enabled: 'true'}}), /Invalid protected hosted chunked review configuration: enabled must be a boolean/);
  const defaults = hosted.settings({chunked_hosted: {enabled: true}});
  assert.equal(defaults.max_units, hosted.CAPS.max_units);
  assert.equal(defaults.max_input_tokens, hosted.CAPS.max_input_tokens);
  assert.equal(defaults.force, false);
  assert.deepEqual(defaults.params, {C: 450000, S: 100000});
  const custom = hosted.settings({chunked_hosted: {enabled: true, max_units: 3, max_input_tokens: 9, force: true, concurrency: 1, params: {C: 10, S: 5}}});
  assert.equal(custom.max_units, 3); assert.equal(custom.max_input_tokens, 9); assert.equal(custom.force, true);
  assert.equal(custom.concurrency, 1); assert.deepEqual(custom.params, {C: 10, S: 5});
});

test('the verifier options carry the protected parameters and the recompute hooks, or nothing', () => {
  assert.equal(hosted.verifierOptions({}), null);
  const options = hosted.verifierOptions({chunked_hosted: {enabled: true, params: {C: 1000, S: 500}}});
  assert.deepEqual(options.params, {C: 1000, S: 500});
  for (const name of ['partition', 'unitView', 'seams', 'merge']) assert.equal(typeof options.hooks[name], 'function');
});

test('only the two single-snapshot size limits start a chunked review', () => {
  assert.equal(hosted.oversize(new Error('Complete review evidence exceeds the source budget')), true);
  assert.equal(hosted.oversize(Object.assign(new Error('x'), {unavailable: true, reason: 'size'})), true);
  assert.equal(hosted.oversize(Object.assign(new Error('x'), {unavailable: true, reason: 'text'})), false);
  assert.equal(hosted.oversize(new Error('Changed-file evidence is incomplete')), false);
});

test('the preflight holds before any call and states the estimate', () => {
  const plan = {units: [{cost: 4000}, {cost: 4000}]};
  assert.equal(hosted.preflight(plan, {max_units: 2, max_input_tokens: 4000}), 4000);
  assert.throws(() => hosted.preflight(plan, {max_units: 1, max_input_tokens: 4000}), error =>
    error.code === 'HOSTED_CHUNKED_HELD' && error.cause_code === 'chunked_unit_cap' && /2 review units.*max_units = 1.*4000 input tokens/.test(error.message));
  assert.throws(() => hosted.preflight(plan, {max_units: 2, max_input_tokens: 3999}), error =>
    error.cause_code === 'chunked_token_cap' && /about 4000 input tokens.*max_input_tokens = 3999/.test(error.message));
});

test('the meter charges every request and refuses the one that would cross the cap', () => {
  const charge = hosted.meter({max_input_tokens: 10});
  charge('a'.repeat(20)); charge('a'.repeat(20));
  assert.throws(() => charge('a'.repeat(1)), error => error.cause_code === 'chunked_token_cap' && /after about 10 input tokens/.test(error.message));
});

function provider(replies) {
  const seen = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    seen.push(body);
    const value = replies.shift();
    return {ok: true, json: async () => ({model: body.model, usage: {prompt_tokens: 1},
      choices: [{finish_reason: 'tool_calls', message: {tool_calls: [{function: {name: 'chunked_review_result', arguments: JSON.stringify(value)}}]}}]})};
  };
  return {fetchImpl, seen};
}

test('the hosted ask uses the protected role models, one tool, and records provenance', async () => {
  process.env.DEEPSEEK_API_KEY = 'fictional';
  const {fetchImpl, seen} = provider([{a: 1}, {a: 2}, {a: 3}]);
  const charged = [];
  const ask = hosted.hostedAsk({config: CONFIG.acceptance, charge: prompt => charged.push(prompt.length), fetchImpl, wait: async () => {}});
  const schema = {type: 'object'};
  const first = await ask({role: 'examiner', phase: 'investigation', schema, prompt: 'p1', unit: 'u0'});
  await ask({role: 'challenger', phase: 'integration', schema, prompt: 'p2'});
  await ask({role: 'challenger', phase: 'grading', schema, prompt: 'p3'});
  assert.deepEqual(seen.map(body => body.model), ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-flash']);
  assert.deepEqual(Object.keys(seen[0].tools.map(tool => tool.function.parameters)), ['0']);
  assert.equal(seen[0].messages.length, 1);
  assert.deepEqual(charged, [2, 2, 2]);
  assert.deepEqual(first.value, {a: 1});
  assert.equal(first.provenance.provider, 'deepseek'); assert.equal(first.provenance.requested_model, 'deepseek-flash');
  assert.equal(first.provenance.role, 'examiner'); assert.equal(first.provenance.phase, 'investigation'); assert.equal(first.provenance.attempts, 1);
  assert.match(first.provenance.request_digest, /^[a-f0-9]{64}$/);
});

test('a reply that fails its own check is asked again with the same prompt, twice at most, and the cap is charged each time', async () => {
  process.env.DEEPSEEK_API_KEY = 'fictional';
  const logs = []; const charged = []; const observed = [];
  const check = value => {if (value.a !== 3) throw new Error('Invalid acceptance evidence: wrong shape');};
  const {fetchImpl, seen} = provider([{a: 1}, {a: 2}, {a: 3}]);
  const ask = hosted.hostedAsk({config: CONFIG.acceptance, charge: prompt => charged.push(prompt), fetchImpl, wait: async () => {}, log: line => logs.push(line),
    observe: item => observed.push(item)});
  const done = await ask({role: 'examiner', phase: 'investigation', schema: {}, prompt: 'same', check, unit: 'u1'});
  assert.equal(done.provenance.attempts, 3);
  assert.deepEqual(charged, ['same', 'same', 'same']);
  assert.equal(seen.length, 3);
  assert.ok(logs.some(line => /Chunked reviewer output invalid .* retry 1\/2/.test(line)));
  assert.deepEqual(observed.map(item => [item.unit, item.attempt]), [['u1', 1], ['u1', 2], ['u1', 3]]);
  const bad = provider([{a: 1}, {a: 1}, {a: 1}]);
  await assert.rejects(hosted.hostedAsk({config: CONFIG.acceptance, charge() {}, fetchImpl: bad.fetchImpl, wait: async () => {}})(
    {role: 'examiner', phase: 'grading', schema: {}, prompt: 'p', check}), /Invalid acceptance evidence/);
  assert.equal(bad.seen.length, 3);
});

// Pure: the transport check reads only its arguments and gzips them in memory (no repository, network or clock is involved).
// It was previously asserted only inside the filesystem-backed hosted-chunked-flow integration spec, so CI never reached it.
test('the job-output record transport holds a record above either limit with the fix named, and other transports carry it', () => {
  const crypto = require('node:crypto');
  const expanded = 'x'.repeat(2 * 1024 * 1024 + 1);
  // Under 2 MiB expanded but gzipped above 300,000 bytes: only the compressed limit can trigger.
  const compressed = Array.from({length: 20000}, (_, i) => crypto.createHash('sha256').update(String(i)).digest('hex')).join('');
  assert.ok(Buffer.byteLength(compressed) < 2 * 1024 * 1024 && require('node:zlib').gzipSync(compressed).length > 300000);
  assert.doesNotThrow(() => hosted.checkTransport('job-output', 'small'));
  assert.doesNotThrow(() => hosted.checkTransport('artifact', expanded), 'the artifact transport has no size limit');
  assert.doesNotThrow(() => hosted.checkTransport(undefined, expanded), 'an unset transport is not checked');
  for (const text of [expanded, compressed]) {
    assert.throws(() => hosted.checkTransport('job-output', text), error => {
      assert.ok(error instanceof hosted.HostedChunkedHold);
      assert.equal(error.cause_code, 'chunked_record_transport');
      assert.match(error.message, /Held, not failed.*record-transport to artifact/);
      return true;
    });
  }
});

test('hosted chunked configuration is validated with the protected acceptance object', () => {
  const base = {...CONFIG, acceptance: {...CONFIG.acceptance}};
  assert.doesNotThrow(() => validateConfig(base));
  assert.doesNotThrow(() => validateConfig({...base, acceptance: {...base.acceptance, chunked_hosted: {enabled: true, max_units: 8}}}));
  assert.doesNotThrow(() => validateConfig({...base, acceptance: {...base.acceptance, grader: 'typesafe', chunked_hosted: {enabled: false}}}));
  assert.throws(() => validateConfig({...base, acceptance: {...base.acceptance, chunked_hosted: {enabled: 1}}}), /Invalid hosted chunked review configuration: enabled must be a boolean/);
  assert.throws(() => validateConfig({...base, acceptance: {...base.acceptance, chunked_hosted: {enabled: true, max_units: 0}}}), /max_units must be a positive integer/);
  assert.throws(() => validateConfig({...base, acceptance: {...base.acceptance, grader: 'routed', chunked_hosted: {enabled: true}}}), /deepseek grader only/);
  assert.throws(() => validateConfig({...base, acceptance: {...base.acceptance, extra: 1}}), /Invalid Clouseau acceptance configuration/);
  assert.equal(validateConfig(base).acceptance.chunked_hosted, undefined);
});
