'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {EventEmitter, once} = require('node:events');
const {createLog, defaultLog, failureReason} = require('./verification-log.cjs');
const {executeVerification} = require('./local-cli.cjs');

const lcov = hit => `TN:\nSF:src/a.js\nDA:1,1\nDA:2,${hit}\nBRDA:1,0,0,1\nLF:2\nLH:${hit ? 2 : 1}\nBRF:1\nBRH:1\nend_of_record\n`;

const config = verification => ({version: 1, verification,
  coverage: {format: 'lcov', report: 'lcov.info', source_directory: 'src'}});
const write = hit => [process.execPath, '-e', `require('fs').writeFileSync('lcov.info', ${JSON.stringify(lcov(hit))})`];

function runner() {
  const fake = new EventEmitter();
  fake.exits = [];
  fake.exit = code => fake.exits.push(code);
  return fake;
}

test('the reason covers every way a verification does not pass', () => {
  const parts = [{report: 'a'}];
  const passed = {commands: [], coverage: {status: 'exact', artifact_freshness: 'observed_current_run'}};
  assert.equal(failureReason(passed, parts, null), null);
  const command = extra => failureReason({...passed, commands: [{argv: ['x'], exit_code: null, ...extra}]}, parts, null);
  assert.equal(command({error: {code: 'ENOENT'}}), 'command 1 ["x"]: did not complete (ENOENT)');
  assert.equal(command({error: {message: 'gone'}}), 'command 1 ["x"]: did not complete (gone)');
  assert.equal(command({signal: 'SIGKILL'}), 'command 1 ["x"]: ended by SIGKILL');
  const coverage = value => failureReason({...passed, coverage: value}, parts, [{lines: [1, 1], branches: [1, 1]}]);
  assert.equal(coverage({status: 'unavailable', error: 'ENOENT'}), 'coverage unavailable: ENOENT');
  assert.equal(coverage({status: 'exact', artifact_freshness: 'unverified'}), 'coverage report was not written by this run');
  assert.equal(coverage({status: 'below_threshold', artifact_freshness: 'observed_current_run'}), 'coverage below threshold: total');
});

test('a signalled command ends the step with the interruption reason; a timeout does not', () => {
  const lines = []; const fake = runner();
  const log = createLog({write: line => lines.push(line), runner: fake, now: () => 0});
  log.open();
  fake.emit('SIGTERM');
  log.end(['slow'], {status: null, signal: 'SIGTERM', error: {code: 'ETIMEDOUT'}});
  assert.deepEqual(fake.exits, []);
  log.end(['slow'], {status: null, signal: 'SIGTERM'});
  assert.deepEqual(fake.exits, [143]);
  assert.equal(lines.at(-1), 'clouseau: failed: verification interrupted by a signal (SIGTERM) during command 2 ["slow"]');
});

test('only a real run inside GitHub Actions is narrated', () => {
  assert.equal(defaultLog(cp.spawnSync, {}), null);
  assert.equal(defaultLog(() => {}, {GITHUB_ACTIONS: 'true'}), null);
  const log = defaultLog(cp.spawnSync, {GITHUB_ACTIONS: 'true'});
  assert.equal(typeof log.start, 'function');
});

test('the default writer sends lines to standard error', t => {
  const written = [];
  t.mock.method(fs, 'writeSync', (descriptor, text) => written.push([descriptor, text]));
  createLog().start(['x']);
  assert.deepEqual(written, [[2, 'clouseau: command 1 ["x"] started\n']]);
});
