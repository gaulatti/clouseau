'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {githubReader, RECEIPT_RESPONSE_LIMIT} = require('./receipt-standing.cjs');
const {MAX_RECEIPT_BYTES} = require('./local-receipt.cjs');

const blob = reader => reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'b'.repeat(40)});

test('the read limit covers the largest receipt blob GitHub can return, base64 and line wrapping included', () => {
  const wrapped = Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 + Math.ceil(Math.ceil(MAX_RECEIPT_BYTES / 3) * 4 / 60) * 2;
  assert.ok(RECEIPT_RESPONSE_LIMIT > wrapped && RECEIPT_RESPONSE_LIMIT > 1024 * 1024);
});
