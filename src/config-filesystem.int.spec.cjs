'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {loadConfig, validateConfig} = require('./config.cjs');
const valid = require('../examples/colombo.json');

test('trusted configuration loading validates files and rejects missing or malformed input', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-config-'));
  try {
    const filename = path.join(directory, 'config.json');
    fs.writeFileSync(filename, JSON.stringify(valid));
    assert.deepEqual(loadConfig(filename), valid);
    assert.throws(() => loadConfig(), /trusted repository configuration/);
    assert.throws(() => loadConfig(path.join(directory, 'missing.json')), /ENOENT/);
    fs.writeFileSync(filename, 'invalid');
    assert.throws(() => loadConfig(filename), SyntaxError);
    fs.writeFileSync(filename, '{}');
    assert.throws(() => loadConfig(filename), /Invalid Clouseau/);
  } finally { fs.rmSync(directory, {recursive: true}); }
});

test('receipt trust cannot be silently attached to the legacy reviewer', async () => {
  const fixture = await require('../test/local-review-fixture.cjs').fixture();
  assert.throws(() => validateConfig({...valid, version: 1, local_review: fixture.trust}), /protocol version two/);
});

