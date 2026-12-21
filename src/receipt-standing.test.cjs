'use strict';
// Filesystem/process scenarios are preserved in receipt-standing.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const {githubReader, RECEIPT_RESPONSE_LIMIT} = require('./receipt-standing.cjs');

const {MAX_RECEIPT_BYTES} = require('./local-receipt.cjs');

test('the read limit covers the largest receipt blob GitHub can return, base64 and line wrapping included', () => {
  const wrapped = Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + Math.ceil(Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 / 60) * 2;
  assert.ok(RECEIPT_RESPONSE_LIMIT > wrapped && RECEIPT_RESPONSE_LIMIT > 1024 * 1024);
});
