'use strict';

// Unit test with mocked dependencies: the import-form recognition is pure string and path logic and reads no repository file.
// The filesystem-backed tests of the same discovery are in receipt-importers.int.spec.cjs, which no CI unit-test command runs.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {specifiersOf, resolveSpecifier, isTestPath} = require('./acceptance.cjs');

test('CommonJS and ESM import forms, extensions and test-file names are all recognised', () => {
  const forms = `const a = require('./a');
const { b } = require('./b.cjs');
const c = require('./c.js'), d = require('./d.mjs');
const { createRequire } = require('node:module');
const req = createRequire(import.meta.url);
const e = req('./not-detected-alias');
const f = await import('./f.ts');
import g from './g.tsx';
import { h } from "./h.mjs";
export * from './i';
require('./j');
foo(require('./not-a-declaration'));
// const hidden = require('./comment');
test('const t = require("./title")', () => {});
`;
  assert.deepEqual(specifiersOf(forms).sort(), ['./a', './b.cjs', './c.js', './d.mjs', './f.ts', './g.tsx', './h.mjs', './i', './j', 'node:module'].sort());
  const known = ['src/a.cjs', 'src/b.cjs', 'src/c.js', 'src/d.mjs', 'src/f.ts', 'src/g.tsx', 'src/h.mjs', 'src/i/index.ts', 'src/j.js'];
  const from = 'src/x.test.cjs';
  for (const specifier of ['./a', './b.cjs', './c.js', './d.mjs', './f.ts', './g.tsx', './h.mjs', './i', './j']) {
    assert.equal(resolveSpecifier(from, specifier, known).length, 1, specifier);
  }
  for (const name of ['src/a.test.cjs', 'src/a.spec.mjs', 'test/helper.cjs', 'tests/unit/a.ts', 'src/__tests__/a.js', 'src/a.stories.tsx', 'pkg/test_a.py', 'a_test.go']) assert.ok(isTestPath(name), name);
  for (const name of ['src/a.cjs', 'src/contest.cjs', 'src/latest/a.cjs']) assert.ok(!isTestPath(name), name);
});
