'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {executeVerification} = require('./local-cli.cjs');
const {readLocalConfig} = require('./local-git.cjs');
const {coverageParts, MAX_TIMEOUT_SECONDS} = require('./coverage-plan.cjs');
const attestation = require('./verification-attestation.cjs');
const {signalGroup} = require('./verification-supervisor.cjs');

const recipe = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['a'], ['b']],
  coverage: {format: 'lcov', report: 'lcov.info', source_directory: 'src'}};
const pass = {status: 0, stdout: '', stderr: ''};
const injectedTimeout = {status: null, signal: 'SIGKILL', error: Object.assign(new Error('spawnSync a ETIMEDOUT'), {code: 'ETIMEDOUT'})};
const alive = pid => {try {process.kill(pid, 0); return true;} catch {return false;}};

function checkout(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-timeout-'));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.writeFileSync(path.join(directory, 'lcov.info'), '');
  try {return run(directory);} finally {fs.rmSync(directory, {recursive: true, force: true});}
}

test('timeout_seconds maps command indexes to whole seconds up to the ceiling, under both recipe versions', () => {
  for (const config of [recipe, {...recipe, version: 2, coverage: [recipe.coverage]}]) {
    for (const timeouts of [{}, {0: 900}, {0: 1, 1: MAX_TIMEOUT_SECONDS}]) {
      assert.equal(readLocalConfig({...config, timeout_seconds: timeouts}).timeout_seconds, timeouts);
    }
    for (const timeouts of [{0: MAX_TIMEOUT_SECONDS + 1}, {0: '900'}, {0: 0}, {0: 1.5}, {0: null}, {0: -1}, {2: 900}, {first: 900}, {'01': 900}, [900], 900, null, '900']) {
      assert.throws(() => readLocalConfig({...config, timeout_seconds: timeouts}),
        /timeout_seconds must map the index of a verification command to a whole number of seconds from 1 to 3600/, JSON.stringify(timeouts));
    }
  }
  assert.deepEqual(coverageParts({...recipe, version: 2, coverage: [recipe.coverage], timeout_seconds: {0: 900}}), [recipe.coverage]);
});

test('a timeout from an injected runner is recorded with the limit the command had', () => checkout(directory => {
  const config = {...recipe, verification: [['a']], timeout_seconds: {0: 7}};
  assert.equal(executeVerification({directory, config, run: () => injectedTimeout, log: null}).commands[0].timeout_seconds, 7);
}));

test('a command runs for its declared timeout, a command without one for 300 s, and additional checks for 300 s', () => checkout(directory => {
  const seen = [];
  const run = (program, args, options) => {seen.push([program, options.timeout]); return pass;};
  executeVerification({directory, config: {...recipe, timeout_seconds: {1: 900}}, additional: [['c']], run, log: null});
  assert.deepEqual(seen, [['a', 300000], ['b', 900000], ['c', 300000]]);
}));

test('a timed-out command is reported with its timeout and its sleeping grandchild is gone afterwards', {skip: process.platform === 'win32'}, () => checkout(directory => {
  const script = 'sleep 600 & echo $! > grandchild.pid; wait';
  const config = {...recipe, verification: [['sh', '-c', script]], timeout_seconds: {0: 1}};
  const started = Date.now();
  const result = executeVerification({directory, config});
  assert.ok(Date.now() - started < 30000);
  const [command] = result.commands;
  assert.equal(command.error.code, 'ETIMEDOUT');
  assert.equal(command.timeout_seconds, 1);
  assert.equal(result.verification_status, 'failed');
  const grandchild = Number(fs.readFileSync(path.join(directory, 'grandchild.pid'), 'utf8'));
  const deadline = Date.now() + 5000;
  while (alive(grandchild) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  assert.equal(alive(grandchild), false);
}));

test('a command that ends on its own, by status or by signal, or never starts, is reported as the command itself would be', {skip: process.platform === 'win32'}, () => checkout(directory => {
  const run = verification => executeVerification({directory, config: {...recipe, verification: [verification]}, log: null}).commands[0];
  const passing = run(['sh', '-c', 'echo out; echo err >&2']);
  assert.deepEqual([passing.exit_code, passing.stdout, passing.stderr, passing.error, passing.timeout_seconds], [0, 'out\n', 'err\n', undefined, undefined]);
  assert.equal(run(['sh', '-c', 'exit 3']).exit_code, 3);
  const killed = run(['sh', '-c', 'kill -9 $$']);
  assert.deepEqual([killed.exit_code, killed.signal, killed.error], [null, 'SIGKILL', undefined]);
  const missing = run(['clouseau-no-such-tool']);
  assert.deepEqual([missing.exit_code, missing.error.code, missing.timeout_seconds], [null, 'ENOENT', undefined]);
}));

test('the refusal names the timeout and its value and no longer says to install a tool', () => {
  const command = {argv: ['bash', 'scripts/verify-coverage'], exit_code: null, error: {code: 'ETIMEDOUT', message: 'spawnSync bash ETIMEDOUT'}, timeout_seconds: 300};
  const technical = {verification_status: 'failed', commands: [command], coverage: {status: 'unavailable', artifact_freshness: 'unverified'}};
  assert.throws(() => attestation.evaluate({directory: '/x', config: recipe, ciConfig: {}, baseSha: 'a'.repeat(40), verify: () => {}, work: '/x', technical}),
    error => /bash scripts\/verify-coverage timed out after 300 s; raise timeout_seconds in the recipe or run on a quieter machine/.test(error.message) &&
      !/install the tool/.test(error.message) && /no receipt is signed/.test(error.message));
});

test('a signal goes to the process group, and a group that is already gone is not an error', () => {
  const sent = [];
  signalGroup(4321, 'SIGTERM', (pid, signal) => sent.push([pid, signal]));
  assert.deepEqual(sent, [[-4321, 'SIGTERM']]);
  const gone = () => {throw Object.assign(new Error('kill ESRCH'), {code: 'ESRCH'});};
  assert.doesNotThrow(() => signalGroup(4321, 'SIGKILL', gone));
});
