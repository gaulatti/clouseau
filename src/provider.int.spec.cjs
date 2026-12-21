'use strict';
// Integration (real node process; no workflow runs it): a process with no provider key runs the review transport.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const path = require('node:path');

test('a separate process with no provider key runs the review transport', () => {
  const env = {...process.env}; delete env.DEEPSEEK_API_KEY;
  const script = `const {requestReview} = require('./src/provider.cjs');
    requestReview({messages: [], wait: async () => {}, fetchImpl: async () => ({ok: true, json: async () => ({choices: [{finish_reason: 'stop', message: {content: 'ok'}}]})})})
      .then(result => { if (result.content !== 'ok') process.exit(2); }, () => process.exit(3));`;
  const run = cp.spawnSync(process.execPath, ['-e', script], {cwd: path.join(__dirname, '..'), env});
  assert.equal(run.status, 0, String(run.stderr));
});
