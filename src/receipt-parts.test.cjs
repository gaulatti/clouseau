'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {PART_SCHEME, PART_BYTES, partName, isRoot, splitRecord, joinRecord} = require('./receipt-parts.cjs');
const {DOMAIN, issueReceipt, verifyReceipt, loadReceipt} = require('./local-receipt.cjs');
const {digest} = require('./acceptance.cjs');
const {publishReceipt} = require('./local-cli.cjs');
const {RECORD_LIMIT} = require('./chunked-record.cjs');

const clone = value => structuredClone(value);
const sha1 = bytes => crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

test('a record is cut into byte slices a root describes, and joins back to exactly the same record', () => {
  const record = {a: 'é'.repeat(5000), b: [1, 2, 3], c: {d: '😀'.repeat(300)}};
  for (const size of [1, 7, 4096, 10000000]) {
    const {root, parts} = splitRecord(record, size);
    assert.equal(root.scheme, PART_SCHEME);
    assert.equal(root.parts.length, parts.length);
    assert.equal(root.bytes, Buffer.byteLength(JSON.stringify(record)));
    assert.ok(parts.every(part => part.length <= size && part.length > 0));
    assert.equal(isRoot(root), true);
    assert.deepEqual(joinRecord(root, parts), record);
  }
  // Slices cut through multi-byte characters, which only the whole is valid UTF-8.
  const {parts} = splitRecord({x: 'é'}, 5);
  assert.throws(() => JSON.parse(parts[0].toString('utf8')));
  assert.equal(partName(0), 'clouseau-review.part-0001');
  assert.equal(partName(11), 'clouseau-review.part-0012');
  assert.equal(PART_BYTES, 2000000);
  for (const bad of [0, -1, 1.5, '3']) assert.throws(() => splitRecord({}, bad), /partBytes/);
  for (const value of [null, undefined, 'x', 1, {}, {scheme: 'other'}]) assert.equal(isRoot(value), false);
});

test('a root that is malformed, or parts that differ from it in any way, never join', () => {
  const {root, parts} = splitRecord({payload: 'x'.repeat(100)}, 40);
  const bad = (value, list, message) => assert.throws(() => joinRecord(value, list), error => error instanceof Error && message.test(error.message));
  bad({...root, extra: 1}, parts, /malformed multi-part record root/);
  bad({...root, parts: []}, parts, /malformed multi-part record root/);
  bad({...root, parts: 'x'}, parts, /malformed multi-part record root/);
  bad({...root, sha256: 'z'}, parts, /malformed multi-part record root/);
  bad({...root, bytes: root.bytes + 1}, parts, /malformed multi-part record root/);
  bad({...root, bytes: 0.5}, parts, /malformed multi-part record root/);
  bad({...root, parts: [null, ...root.parts.slice(1)]}, parts, /malformed multi-part record root/);
  bad({...root, parts: [{...root.parts[0], extra: 1}, ...root.parts.slice(1)]}, parts, /malformed multi-part record root/);
  bad({...root, parts: [{...root.parts[0], bytes: 0}, ...root.parts.slice(1)]}, parts, /malformed multi-part record root/);
  bad({...root, parts: [{...root.parts[0], sha256: 'z'}, ...root.parts.slice(1)]}, parts, /malformed multi-part record root/);
  bad(root, parts.slice(1), /missing or extra/);
  bad(root, [...parts, parts[0]], /missing or extra/);
  bad(root, 'parts', /missing or extra/);
  bad(root, [parts[1], parts[0], ...parts.slice(2)], /part 1 differs from the signed root/);
  bad(root, ['not bytes', ...parts.slice(1)], /part 1 differs/);
  const altered = Buffer.from(parts[0]); altered[0] ^= 1;
  bad(root, [altered, ...parts.slice(1)], /part 1 differs/);
  // Every part matches its own digest but the whole does not (a signed root over a different whole).
  bad({...root, sha256: 'f'.repeat(64)}, parts, /differs from the signed root/);
  // A joined text that is not JSON is an error too.
  const text = Buffer.from('not json at all');
  const forged = {scheme: PART_SCHEME, bytes: text.length, sha256: crypto.createHash('sha256').update(text).digest('hex'),
    parts: [{bytes: text.length, sha256: crypto.createHash('sha256').update(text).digest('hex')}]};
  assert.throws(() => joinRecord(forged, [text]), SyntaxError);
});
