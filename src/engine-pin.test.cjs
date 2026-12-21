'use strict';
// Filesystem/process scenarios are preserved in engine-pin.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const path = require('node:path');

const pinning = require('./engine-pin.cjs');

test('a pinned engine that cannot even start is a failure, not a result', () => {
  assert.throws(() => pinning.execute('/nonexistent-clouseau-engine', ['review'], () => ({status: null})), /status null/);
});
