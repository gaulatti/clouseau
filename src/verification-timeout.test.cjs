'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {executeVerification, supervisor} = require('./local-cli.cjs');
const {readLocalConfig} = require('./local-git.cjs');
const {coverageParts, MAX_TIMEOUT_SECONDS} = require('./coverage-plan.cjs');
const attestation = require('./verification-attestation.cjs');
const cp = require('node:child_process');
const {repository} = require('../test/local-git-fixture.cjs');

const recipe = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['a'], ['b']],
  coverage: {format: 'lcov', report: 'lcov.info', source_directory: 'src'}};
const pass = {status: 0, stdout: '', stderr: ''};
const injectedTimeout = {status: null, signal: 'SIGKILL', error: Object.assign(new Error('spawnSync a ETIMEDOUT'), {code: 'ETIMEDOUT'})};
const alive = pid => {try {process.kill(pid, 0); return true;} catch {return false;}};

function checkout(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-timeout-'));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.writeFileSync(path.join(directory, 'lcov.info'), '');
  const clean = () => fs.rmSync(directory, {recursive: true, force: true});
  let result;
  try {result = run(directory);} catch (error) {clean(); throw error;}
  if (result instanceof Promise) return result.finally(clean);
  clean();
  return result;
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

test('an additional check is recorded as one, and its timeout refusal does not point at the recipe (R1: additional-check-timeout-remedy)', () => checkout(directory => {
  const run = program => program === 'c' ? injectedTimeout : pass;
  const technical = executeVerification({directory, config: {...recipe, timeout_seconds: {1: 900}}, additional: [['c']], run, log: null});
  assert.deepEqual(technical.commands.map(command => [command.argv[0], command.additional_check, command.timeout_seconds]),
    [['a', undefined, undefined], ['b', undefined, undefined], ['c', true, 300]]);
  const refusal = /c timed out after 300 s; additional checks always have 300 s and timeout_seconds does not apply to them: shorten or split the check, or run on a quieter machine/;
  assert.throws(() => attestation.evaluate({directory: '/x', config: recipe, ciConfig: {}, baseSha: 'a'.repeat(40), verify: () => {}, work: '/x', technical}),
    error => refusal.test(error.message) && !/raise timeout_seconds/.test(error.message));
}));

test('the review entry point admits a recipe timeout beyond the additional-check list and runs each plan with its own limits (R2: additional-check-cli-timeout-map-regression)', () =>
  repository(async f => {
    const {runReview} = require('./local-cli.cjs');
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-timeout-cli-'));
    try {
      const request = path.join(state, 'requirement.txt'); fs.writeFileSync(request, 'Reject missing input.');
      const plan = path.join(state, 'checks.json'); fs.writeFileSync(plan, JSON.stringify([['extra-check']]));
      const seen = [];
      const verify = options => executeVerification({...options, log: null, run: (program, args, settings) => {seen.push([program, settings.timeout]); return pass;}});
      const ask = async () => {throw new Error('stop after verification');};
      await assert.rejects(runReview({directory: f.directory, base: f.base, 'request-file': request, 'additional-checks': plan},
        {state, ask, verify, installed: () => ({sha: 'e'.repeat(40), digest: require('./local-version.cjs').engineDigest(), clean: true})}),
      /stop after verification/);
      assert.deepEqual(seen, [['first', 300000], ['second', 900000], ['extra-check', 300000]]);
    } finally {fs.rmSync(state, {recursive: true, force: true});}
  }, directory => {
    // The accepted base recipe: two commands, a timeout for index 1, which is beyond the one-entry additional-check list.
    const accepted = JSON.parse(fs.readFileSync(path.join(directory, '.clouseau-local.json'), 'utf8'));
    fs.writeFileSync(path.join(directory, '.clouseau-local.json'), JSON.stringify({...accepted, verification: [['first'], ['second']], timeout_seconds: {1: 900}}));
  }));

test('without a supervisor the real runner still returns at the limit when the command ignores SIGTERM (R2: direct-runner-deadline)', {skip: process.platform === 'win32'}, () => checkout(directory => {
  const ignoresTerm = [process.execPath, '-e', "process.on('SIGTERM', () => {}); setTimeout(() => {}, 15000)"];
  const started = Date.now();
  const [command] = executeVerification({directory, config: {...recipe, verification: [ignoresTerm], timeout_seconds: {0: 1}}, log: null, supervise: null}).commands;
  assert.ok(Date.now() - started < 8000, `returned after ${Date.now() - started} ms with a 1 s limit`);
  assert.deepEqual([command.exit_code, command.error?.code, command.timeout_seconds, command.signal], [null, 'ETIMEDOUT', 1, 'SIGKILL']);
}));

// The verification supervisor (src/verification-supervisor.cjs) is a separate change. The runner uses it when this engine carries
// it (local-cli.cjs `supervisor()`); the tests below that need it end to end are skipped, with this reason, where it is absent.
const SUPERVISOR = path.join(__dirname, 'verification-supervisor.cjs');
const needsSupervisor = process.platform === 'win32' ? 'POSIX only' :
  !fs.existsSync(SUPERVISOR) && 'this engine does not carry src/verification-supervisor.cjs';

test('the runner loads the supervisor exactly when the engine carries it, and a supervisor that fails to load is an error', () => {
  const supervised = () => {};
  const loaded = [];
  assert.equal(supervisor({exists: () => false, load: name => {loaded.push(name); return {supervised};}}), null);
  assert.deepEqual(loaded, []);
  assert.equal(supervisor({exists: name => name === SUPERVISOR, load: name => {loaded.push(name); return {supervised};}}), supervised);
  assert.deepEqual(loaded, [SUPERVISOR]);
  assert.throws(() => supervisor({exists: () => true, load: () => {throw new SyntaxError('broken supervisor');}}), /broken supervisor/);
  assert.equal(typeof supervisor(), fs.existsSync(SUPERVISOR) ? 'function' : 'object');
});

test('the real runner hands the supervisor the runner, the command, its limit and the review settings, and records its timeout', () => checkout(directory => {
  const calls = [];
  const supervise = (run, argv, seconds, settings) => {calls.push({run, argv, seconds, settings}); return argv[0] === 'b' ? injectedTimeout : pass;};
  const result = executeVerification({directory, config: {...recipe, timeout_seconds: {1: 900}}, additional: [['c']], log: null, supervise});
  assert.deepEqual(calls.map(({run, argv, seconds}) => [run === cp.spawnSync, argv, seconds]), [[true, ['a'], 300], [true, ['b'], 900], [true, ['c'], 300]]);
  for (const {settings} of calls) {
    assert.deepEqual(Object.keys(settings).sort(), ['cwd', 'encoding', 'env', 'maxBuffer']);
    assert.deepEqual([settings.cwd, settings.encoding, settings.maxBuffer], [directory, 'utf8', 3000000]);
    assert.deepEqual(Object.keys(settings.env).filter(name => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(name)), []);
  }
  assert.deepEqual(result.commands.map(command => [command.error?.code, command.timeout_seconds]), [[undefined, undefined], ['ETIMEDOUT', 900], [undefined, undefined]]);
  // An injected runner is never routed through the supervisor.
  calls.length = 0;
  executeVerification({directory, config: recipe, run: () => pass, log: null, supervise});
  assert.deepEqual(calls, []);
}));

test('without a supervisor the real runner is spawnSync with the limit of the command, and a timeout is recorded with it', {skip: process.platform === 'win32'}, () => checkout(directory => {
  const started = Date.now();
  const [command] = executeVerification({directory, config: {...recipe, verification: [['sh', '-c', 'exec sleep 30']], timeout_seconds: {0: 1}}, log: null, supervise: null}).commands;
  assert.ok(Date.now() - started < 20000, `returned after ${Date.now() - started} ms with a 1 s limit`);
  assert.deepEqual([command.exit_code, command.error?.code, command.timeout_seconds, command.signal], [null, 'ETIMEDOUT', 1, 'SIGKILL']);
}));

test('a timed-out command is reported with its timeout and its sleeping grandchild is gone afterwards', {skip: needsSupervisor}, () => checkout(directory => {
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

test('R2-2: initial installation runs its recipe through the same runner, so under the supervisor with the same credential filtering',
  {skip: needsSupervisor}, () => checkout(async directory => {
    const {verification} = require('./installation-cli.cjs');
    const config = {...recipe, verification: [
      ['sh', '-c', 'sleep 600 > /dev/null 2>&1 & echo $! > background.pid; sleep 600'],
      ['sh', '-c', 'echo "${CLOUSEAU_R2_TOKEN:-filtered}"'],
    ], timeout_seconds: {0: 2}};
    process.env.CLOUSEAU_R2_TOKEN = 'must-not-leak';
    let result;
    const started = Date.now();
    try {result = verification({directory, config});} finally {delete process.env.CLOUSEAU_R2_TOKEN;}
    assert.ok(Date.now() - started < 15000, `returned after ${Date.now() - started} ms with a 2 s limit`);
    assert.equal(result.commands[0].error?.code, 'ETIMEDOUT');
    assert.equal(result.commands[0].timeout_seconds, 2);
    assert.equal(result.commands[1].stdout, 'filtered\n');
    const pid = Number(fs.readFileSync(path.join(directory, 'background.pid'), 'utf8'));
    assert.ok(pid > 0, 'the background child started');
    const deadline = Date.now() + 5000;
    while (alive(pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    try {assert.equal(alive(pid), false, `the installation command's background child ${pid} outlived the timeout`);} finally {
      try {process.kill(pid, 'SIGKILL');} catch {/* already gone */}
    }
  }));
