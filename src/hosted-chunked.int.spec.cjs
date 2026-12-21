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
