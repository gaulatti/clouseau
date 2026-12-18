'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createLog, defaultLog, failureReason} = require('./verification-log.cjs');

test('mocked commands report timing, exit failures, cancellation and final failure only on failed exit', t => {
  const lines = [], exits = [], runner = new EventEmitter(); runner.exit = code => exits.push(code);
  let now = 0;
  const log = createLog({runner, write: text => lines.push(text), now: () => now});
  log.open(); runner.emit('SIGINT'); log.start(['run']); now = 1500;
  log.end(['run'], {status: 3}); log.finish('bad command'); runner.emit('exit', 0); runner.emit('exit', 1);
  assert.equal(lines.length, 2); assert.match(lines[1], /exit status 3 after 1.5s/);
  log.finish('bad command'); runner.emit('exit', 1); assert.equal(lines.at(-1), 'clouseau: failed: bad command');
  log.finish(null); log.close(); assert.equal(runner.listenerCount('SIGINT'), 0);
  log.end(['slow'], {signal: 'SIGTERM', error: {code: 'ETIMEDOUT'}}); assert.deepEqual(exits, []);
  log.end(['slow'], {signal: 'SIGINT'}); assert.deepEqual(exits, [143]);
  const written = [];
  t.mock.method(process.getBuiltinModule('fs'), 'writeSync', (fd, text) => written.push([fd, text]));
  t.mock.method(Date, 'now', () => 0);
  createLog().start(['x']); assert.deepEqual(written, [[2, 'clouseau: command 1 ["x"] started\n']]);
  assert.equal(defaultLog(() => {}, {}), null);
  assert.equal(defaultLog(process.getBuiltinModule('child_process').spawnSync, {}), null);
  assert.ok(defaultLog(process.getBuiltinModule('child_process').spawnSync, {GITHUB_ACTIONS: 'true'}));
});

test('failure reasons distinguish command, freshness and coverage failures', () => {
  const passed = {commands: [], coverage: {status: 'exact', artifact_freshness: 'observed_current_run'}};
  const parts = [{report: 'a'}];
  assert.equal(failureReason(passed, parts, null), null);
  assert.equal(failureReason({...passed, commands: [{argv: ['ok'], exit_code: 0}]}, parts, null), null);
  assert.match(failureReason({...passed, commands: [{argv: ['err'], exit_code: 0, error: {code: 'E'}}]}, parts, null), /did not complete/);
  for (const [extra, message] of [[{error: {code: 'ENOENT'}}, 'did not complete (ENOENT)'],
    [{error: {message: 'gone'}}, 'did not complete (gone)'], [{signal: 'SIGKILL'}, 'ended by SIGKILL'], [{}, 'exit status null']]) {
    assert.equal(failureReason({...passed, commands: [{argv: ['x'], exit_code: null, ...extra}]}, parts, null), `command 1 ["x"]: ${message}`);
  }
  const check = (coverage, counts = null) => failureReason({...passed, coverage}, parts, counts);
  assert.equal(check({status: 'unavailable', error: 'ENOENT'}), 'coverage unavailable: ENOENT');
  assert.equal(check({status: 'exact'}), 'coverage report was not written by this run');
  const low = {status: 'below_threshold', artifact_freshness: 'observed_current_run'};
  assert.equal(check(low), 'coverage below threshold: a');
  assert.equal(check(low, []), 'coverage below threshold: a');
  assert.equal(check(low, [{lines: [1, 1], branches: [0, 1]}]), 'coverage below threshold: a');
  assert.equal(check(low, [{lines: [1, 1], branches: [0, 0]}]), 'coverage below threshold: total');
  assert.equal(check(low, [{lines: [0, 0], branches: [0, 0]}]), 'coverage below threshold: a');
});
