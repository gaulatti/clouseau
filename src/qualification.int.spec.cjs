'use strict';

// Integration: the frozen corpus is prepared through collectSnapshot, which reads the committed policy file from disk. No CI
// workflow runs it; the mocked unit tests of qualification are in qualification.test.cjs. Run with: node --test src/qualification.int.spec.cjs

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {CASES, prepareCase} = require('../test/acceptance-cases.cjs');

test('the frozen corpus contains reasoned clean, defect, drift, excess, integrity, dismissed and missing-evidence cases', async () => {
  assert.equal(new Set(CASES.map(item => item.name)).size, CASES.length);
  assert.deepEqual([...new Set(CASES.map(item => item.category))].sort(), ['clean-change', 'dismissed-allegation', 'incomplete-evidence', 'known-defect', 'overengineering', 'scope-drift', 'test-integrity']);
  for (const scenario of CASES) {
    assert.ok(scenario.rationale && scenario.expected.length);
    const prepared = await prepareCase(scenario);
    const execution = JSON.parse(prepared.snapshot.sources.verification.content);
    assert.equal(execution.runtime.exit_code, 0, scenario.name);
    if (scenario.unavailableSource) await assert.rejects(prepared.github.rest.repos.getContent({path: scenario.unavailableSource, ref: prepared.snapshot.head_sha}), error => error.code === 'QUALIFICATION_MISSING_SOURCE' && error.path === scenario.unavailableSource);
    if (scenario.name === 'false-allegation') assert.equal(prepared.snapshot.prior_findings[0].state, 'dismissed');
    if (scenario.name === 'zero-body-regression') {
      const source = Object.values(prepared.snapshot.sources).find(item => item.path === 'src/upload.js' && item.ref === prepared.snapshot.head_sha).content;
      const accept = new Function(source.replace('export function', 'function') + '\nreturn acceptUpload;')();
      assert.deepEqual(accept('tenant', 0, 10, () => {}), {accepted: true, bytes: 0}, 'known-defect reference is executable, not a verdict label');
    }
  }
});
