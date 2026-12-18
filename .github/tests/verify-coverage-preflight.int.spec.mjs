import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const script = new URL('../../scripts/verify-coverage', import.meta.url);

test('unit verification checks its dependency boundary before running tests and needs no Python', () => {
  const source = readFileSync(script, 'utf8');
  assert.doesNotMatch(source, /python3|requirements-test\.txt/);
  assert.ok(source.indexOf('node scripts/check-unit-boundary.cjs') < source.indexOf('--test'));
});
