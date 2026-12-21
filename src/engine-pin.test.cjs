'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const pinning = require('./engine-pin.cjs');

test('a pinned engine that cannot even start is a failure, not a result', () => {
  assert.throws(() => pinning.execute('/nonexistent-clouseau-engine', ['review'], () => ({status: null})), /status null/);
});
