import assert from 'node:assert/strict';
import {matchesGlob} from 'node:path';
import test from 'node:test';

test('filesystem workflow checks use the integration convention outside the unit glob', () => {
  for (const name of ['security.int.spec.mjs', 'compat-fold.int.spec.mjs']) {
    assert.equal(matchesGlob(name, '*.test.mjs'), false);
    assert.equal(matchesGlob(name, '*.int.spec.mjs'), true);
  }
  assert.equal(matchesGlob('classification.test.mjs', '*.test.mjs'), true);
});

test('all CI source unit selectors retain mocked coverage and exclude filesystem/process specs', () => {
  const pattern = 'src/*.test.cjs';
  for (const name of ['local-cli', 'local-review', 'config', 'provider', 'coverage-cobertura', 'review-semantics', 'coverage-gooutcomes', 'coverage-gate', 'coverage-lcov', 'istanbul-empty-map', 'exact-revert', 'receipt-reuse-claim', 'receipt-patch', 'chunked-record', 'policy-binding']) {
    assert.equal(matchesGlob(`src/${name}.test.cjs`, pattern), true);
  }
  for (const name of ['local-cli', 'local-review', 'config-filesystem', 'provider-process', 'coverage-cobertura', 'review-semantics', 'coverage-gooutcomes', 'coverage-gate', 'coverage-lcov', 'istanbul-empty-map', 'exact-revert', 'receipt-reuse-claim', 'receipt-patch', 'chunked-record', 'policy-binding']) {
    assert.equal(matchesGlob(`src/${name}.int.spec.cjs`, pattern), false);
  }
});
