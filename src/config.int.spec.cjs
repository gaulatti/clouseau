'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {loadConfig} = require('./config.cjs');
const valid = require('../examples/colombo.json');

// Integration spec: creates and removes a real directory, so no CI unit-test command runs it. Its unit counterpart with a mocked
// fs.readFileSync is in config.test.cjs.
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
