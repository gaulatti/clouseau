'use strict';
// Filesystem/process scenarios are preserved in verification-log.int.spec.cjs.
const test = require('node:test');

const assert = require('node:assert/strict');

const {EventEmitter, once} = require('node:events');

const {createLog, defaultLog, failureReason} = require('./verification-log.cjs');

const lcov = hit => `TN:\nSF:src/a.js\nDA:1,1\nDA:2,${hit}\nBRDA:1,0,0,1\nLF:2\nLH:${hit ? 2 : 1}\nBRF:1\nBRH:1\nend_of_record\n`;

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

test('mocked log covers completion, exit reporting and the stderr writer', t => {
  const fs = require('node:fs');
  const cp = require('node:child_process');
  const written = [];
  t.mock.method(fs, 'writeSync', (fd, line) => written.push([fd, line]));
  const fake = runner();
  const log = createLog({runner: fake, now: () => 0});
  log.open(); log.start(['x']); log.end(['x'], {status: 0}); log.close();
  log.finish(null); log.finish('bad'); fake.emit('exit', 0); log.finish('bad'); fake.emit('exit', 1);
  assert.equal(written.at(-1)[1], 'clouseau: failed: bad\n');
  assert.equal(fake.listenerCount('SIGTERM'), 0);
  assert.equal(defaultLog(() => {}, {GITHUB_ACTIONS: 'true'}), null);
  assert.equal(defaultLog(cp.spawnSync, {}), null);
  assert.equal(typeof defaultLog(cp.spawnSync, {GITHUB_ACTIONS: 'true'}).start, 'function');
  const value = {commands: [{argv: ['x'], exit_code: 3}], coverage: {}};
  assert.match(failureReason(value, [], null), /exit status 3/);
  value.coverage = {status: 'below_threshold', artifact_freshness: 'observed_current_run'}; value.commands = [];
  assert.equal(failureReason(value, [{report: 'a'}], null), 'coverage below threshold: a');
});

test('coverage failure identifies empty line totals and incomplete branch counters', () => {
  const verification = {commands: [], coverage: {status: 'below_threshold', artifact_freshness: 'observed_current_run'}};
  for (const counts of [{lines: [0, 0], branches: [0, 0]}, {lines: [1, 1], branches: [0, 1]}, {lines: [0, 1], branches: [1, 1]}]) {
    assert.equal(failureReason(verification, [{report: 'part'}], [counts]), 'coverage below threshold: part');
  }
});

test('a command error is a failure even with a zero exit code', () => {
  assert.equal(failureReason({commands: [{argv: ['x'], exit_code: 0, error: {code: 'EIO'}}]}, [], null),
    'command 1 ["x"]: did not complete (EIO)');
});
