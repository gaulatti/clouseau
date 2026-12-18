'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {describe} = require('./receipt-rejection.cjs');

test('receipt notices keep only validated branch details and preserve unknown-number placeholders', () => {
  for (const changed of ['configuration', 'policy']) assert.equal(describe('changed', {detail: {changed}}).detail.changed, changed);
  assert.equal(describe('changed', {detail: {base_branch: 'trunk'}}).detail.base_branch, 'trunk');
  for (const branch of [undefined, null, 7, '', 'bad branch', '@mention', 'a'.repeat(101)]) {
    assert.deepEqual(describe('changed', {detail: {base_branch: branch}}).detail, {});
  }
  for (const number of [undefined, 0, -1, 1.5, NaN, '42']) assert.match(describe('revision_base', {number}).steps.join('\n'), /PR_NUMBER/);
  assert.match(describe('revision_base', {number: 42}).steps.join('\n'), /42/);
});

test('classes that do not permit reissuing omit the standard reissue steps', () => {
  const {CAUSES} = require('./receipt-rejection.cjs');
  for (const [reason, cause] of Object.entries(CAUSES)) {
    const found = describe(reason);
    assert.equal(found.steps.some(step => step.includes('Publish the receipt:')), cause.reissue !== false, reason);
  }
});
