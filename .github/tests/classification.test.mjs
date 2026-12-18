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
