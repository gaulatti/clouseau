'use strict';
// Filesystem-backed integration spec (qualification.int.spec.cjs): it runs each frozen corpus case as a real Node test process in
// a temp directory, and it reads this repository's own protocol files. No CI unit-test command runs it; the mocked stand-ins are in
// qualification.test.cjs. Run it with `node --test src/qualification.int.spec.cjs`.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {CASES, prepareCase} = require('../test/acceptance-cases.cjs');
const {runFixture} = require('../test/run-acceptance-fixture.cjs');
const {protocolFingerprint} = require('../test/evaluate-acceptance.cjs');

test('every frozen corpus case executes, and its known-defect reference is executable', async () => {
  for (const scenario of CASES) {
    const prepared = await prepareCase(scenario, {execute: runFixture});
    const execution = JSON.parse(prepared.snapshot.sources.verification.content);
    assert.equal(execution.runtime.exit_code, 0, scenario.name);
    assert.equal(execution.runtime.declared, undefined, `${scenario.name} ran the real runner`);
    // The unit-test stand-in declares each case's coverage outcome; the measured outcome must agree with it.
    assert.equal(execution.runtime.exact_coverage, scenario.exactCoverage !== false, `${scenario.name} declared coverage differs from the measured coverage`);
    if (scenario.unavailableSource) await assert.rejects(prepared.github.rest.repos.getContent({path: scenario.unavailableSource, ref: prepared.snapshot.head_sha}), error => error.code === 'QUALIFICATION_MISSING_SOURCE' && error.path === scenario.unavailableSource);
    if (scenario.name === 'false-allegation') assert.equal(prepared.snapshot.prior_findings[0].state, 'dismissed');
    if (scenario.name === 'zero-body-regression') {
      const source = Object.values(prepared.snapshot.sources).find(item => item.path === 'src/upload.js' && item.ref === prepared.snapshot.head_sha).content;
      const accept = new Function(source.replace('export function', 'function') + '\nreturn acceptUpload;')();
      assert.deepEqual(accept('tenant', 0, 10, () => {}), {accepted: true, bytes: 0}, 'known-defect reference is executable, not a verdict label');
    }
  }
});

test('recorded replay binds the real protocol files, and cannot masquerade as live provider judgment', () => {
  const root = path.join(__dirname, '..');
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const fingerprint = protocolFingerprint(read);
  assert.equal(protocolFingerprint(file => read(file) + (file === 'test/evaluate-acceptance.cjs' ? '\n// transport repair' : ''), true), protocolFingerprint(read, true));
  assert.notEqual(protocolFingerprint(file => read(file) + (file === 'src/acceptance-grading.cjs' ? '\n// review changed' : ''), true), protocolFingerprint(read, true));
  assert.notEqual(protocolFingerprint(file => read(file) + (file === 'test/evaluate-acceptance.cjs' ? '\n// transport repair' : '')), fingerprint);
  assert.notEqual(protocolFingerprint(file => read(file) + (file === 'src/acceptance-ledger.cjs' ? '\n// history changed' : '')), fingerprint);
  assert.throws(() => protocolFingerprint(file => file === 'src/review-provider.cjs' ? '' : read(file)), /Cannot bind/);
});
