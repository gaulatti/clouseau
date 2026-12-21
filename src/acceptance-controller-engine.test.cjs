'use strict';
// Unit tests (no process, git or network): the frozen-engine checks of createAcceptancePolicy and acceptsEngine. The same checks
// against a real repository and real git are exercised by the *.int.spec.cjs integration specs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createAcceptancePolicy} = require('./acceptance-controller.cjs');
const {acceptsEngine, SOURCE} = require('./central-version.cjs');

const engine = {...SOURCE, sha: 'a'.repeat(40), digest: 'b'.repeat(64)};
const central = {local_review: {central_source: {repository: SOURCE.repository, ref: SOURCE.ref}}};

test('a central-source configuration accepts only a frozen engine of the central source', () => {
  assert.equal(acceptsEngine(central.local_review, engine), true);
  assert.equal(acceptsEngine(central.local_review, null), false);
  assert.equal(acceptsEngine(central.local_review, {...engine, sha: 'x'}), false);
  assert.equal(acceptsEngine({central_source: {repository: 'other/clouseau', ref: SOURCE.ref}}, engine), false);
  assert.equal(acceptsEngine({reviewer_digest: engine.digest}, {...engine, repository: 'other/clouseau'}), true);
  assert.equal(acceptsEngine({reviewer_digest: 'c'.repeat(64)}, null), false);
});

test('a central-source policy refuses a run without its frozen engine, and a merge assessment of another engine', async () => {
  assert.throws(() => createAcceptancePolicy(central, {}, null), /Protected central-source integration requires this run frozen engine identity/);
  const finalized = [];
  const policy = createAcceptancePolicy(central, {finalize: async options => {finalized.push(options); return 'merged';}}, engine);
  await assert.rejects(policy.finalize({assessment: {engine: {...engine, sha: 'c'.repeat(40)}}}), /Merge assessment belongs to a different frozen engine/);
  assert.equal(finalized.length, 0);
  assert.equal(await policy.finalize({assessment: {engine}, extra: 1}), 'merged');
  assert.deepEqual(finalized, [{extra: 1, assessment: {engine}}]);
});
