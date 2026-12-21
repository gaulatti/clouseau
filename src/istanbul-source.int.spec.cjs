'use strict';
// Integration (real node process; no workflow runs it): the script reads standard input as data.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const path = require('node:path');

test('the real process parses stdin as data and fails closed without echoing source', () => {
  const script = path.join(__dirname, 'istanbul-source.cjs');
  const inspect = input => cp.spawnSync(process.execPath, [script, '.js'], {input, encoding: 'utf8'});
  const value = inspect('process.exit(99);');
  assert.equal(value.status, 0);
  assert.deepEqual(JSON.parse(value.stdout), {statements: true, branches: false});
  const invalid = inspect('const = "do-not-echo-source";');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr, 'Cannot inspect native Istanbul counter sites\n');
});
