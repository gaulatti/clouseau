'use strict';

// Process-lifecycle regressions for the verification supervisor (#276 follow-up): every process a verification command
// starts ends within the command's limit, whatever happens to the command, its output or the review that runs it. Each test
// runs the command as local review's runner does (src/local-cli.cjs executeVerification): `supervised(cp.spawnSync, argv,
// seconds, settings)`, in-process or in a review process of its own.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {supervised} = require('./verification-supervisor.cjs');

const skip = process.platform === 'win32';
const SUPERVISOR = path.join(__dirname, 'verification-supervisor.cjs');
// The settings the runner passes for every command.
const settings = directory => ({cwd: directory, encoding: 'utf8', maxBuffer: 3000000, env: process.env});
// One command under the supervisor, in this process, reported as the runner records it: exit code, error and signal.
function command(directory, argv, seconds = 300) {
  const result = supervised(cp.spawnSync, argv, seconds, settings(directory));
  return {exit_code: Number.isInteger(result.status) ? result.status : null, ...(result.error ? {error: {code: result.error.code}} : {}),
    ...(result.signal ? {signal: result.signal} : {})};
}
const alive = pid => {try {process.kill(pid, 0); return true;} catch {return false;}};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// `promise`'s value, or null when it has not settled within `ms`; the timer never keeps the test process alive.
const within = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms, null).unref())]);

async function until(condition, ms) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await pause(50);
  return condition();
}

function readPid(directory, name) {
  try {return Number(fs.readFileSync(path.join(directory, name), 'utf8')) || null;} catch {return null;}
}

// A disposable checkout; every pid recorded in it is killed afterwards, so a failing assertion leaves nothing running.
async function checkout(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-lifecycle-'));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.writeFileSync(path.join(directory, 'lcov.info'), '');
  try {return await run(directory);} finally {
    for (const name of fs.readdirSync(directory).filter(name => name.endsWith('.pid'))) {
      const pid = readPid(directory, name);
      if (pid) try {process.kill(pid, 'SIGKILL');} catch {/* already gone */}
    }
    fs.rmSync(directory, {recursive: true, force: true});
  }
}

// A review in a process group of its own, running one verification command under the supervisor.
function review(directory, verification, seconds) {
  const script = `const r = require(${JSON.stringify(SUPERVISOR)}).supervised(require('node:child_process').spawnSync, ` +
    `${JSON.stringify(verification)}, ${seconds}, ${JSON.stringify({cwd: directory, encoding: 'utf8', maxBuffer: 3000000})});` +
    'process.stdout.write(JSON.stringify({code: r.error ? r.error.code : null, signal: r.signal || null}));';
  const child = cp.spawn(process.execPath, ['-e', script], {detached: true, stdio: ['ignore', 'pipe', 'ignore']});
  child.stdout.setEncoding('utf8');
  child.output = '';
  child.stdout.on('data', chunk => {child.output += chunk;});
  child.ended = new Promise(resolve => child.on('close', (status, signal) => resolve({status, signal})));
  return child;
}

// Starts a process in a session (and so a process group) of its own that keeps the command's stdout open.
const escapee = (seconds, name) => [process.execPath, '-e',
  `const c = require('node:child_process').spawn('sleep', ['${seconds}'], {detached: true, stdio: ['ignore', 1, 'ignore']});` +
  `require('node:fs').writeFileSync('${name}', String(c.pid)); c.unref();`];

test('G1: a descendant that holds the output open, inside or outside the process group, is ended at the limit, and nothing outlives the command',
  {skip}, () => checkout(async directory => {
    const run = (verification, seconds) => {
      const started = Date.now();
      return {command: command(directory, verification, seconds), elapsed: Date.now() - started};
    };

    const escaped = run(escapee(15, 'escaped.pid'), 2);
    assert.ok(escaped.elapsed < 10000, `returned after ${escaped.elapsed} ms with a 2 s limit`);
    assert.equal(escaped.command.error?.code, 'ETIMEDOUT');
    assert.equal(await until(() => !alive(readPid(directory, 'escaped.pid')), 5000), true, 'the escaped descendant is still running');

    const background = run(['sh', '-c', 'sleep 15 & echo $! > background.pid'], 2);
    assert.ok(background.elapsed < 10000, `returned after ${background.elapsed} ms with a 2 s limit`);
    assert.equal(background.command.error?.code, 'ETIMEDOUT');
    assert.equal(await until(() => !alive(readPid(directory, 'background.pid')), 5000), true, 'the background child is still running');

    const quiet = run(['sh', '-c', 'sleep 600 > /dev/null 2>&1 & echo $! > quiet.pid'], 30);
    assert.deepEqual([quiet.command.exit_code, quiet.command.error], [0, undefined]);
    assert.equal(await until(() => !alive(readPid(directory, 'quiet.pid')), 5000), true, 'a background child outlived its finished command');
  }));

test('G2: a timeout ends the process group even when nobody reads the report', {skip}, () => checkout(async directory => {
  const supervisor = cp.spawn(process.execPath, [SUPERVISOR, '1', 'sh', '-c', 'sleep 600 & echo $! > grandchild.pid; wait'],
    {cwd: directory, stdio: ['ignore', 'ignore', 'ignore', 'pipe']});
  supervisor.stdio[3].destroy();
  const ended = new Promise(resolve => supervisor.on('close', resolve));
  assert.equal(await until(() => readPid(directory, 'grandchild.pid'), 5000) > 0, true);
  await within(ended, 10000);
  assert.equal(await until(() => !alive(readPid(directory, 'grandchild.pid')), 5000), true, 'the grandchild outlived the timeout');
}));

test('G3: a command ends with the review, even when the whole review process group is killed', {skip}, () => checkout(async directory => {
  const child = review(directory, ['sh', '-c', 'echo $$ > leader.pid; sleep 600 & echo $! > grandchild.pid; wait'], 60);
  try {
    assert.equal(await until(() => readPid(directory, 'grandchild.pid'), 10000) > 0, true);
    process.kill(-child.pid, 'SIGKILL');
    await child.ended;
    assert.equal(await until(() => !alive(readPid(directory, 'grandchild.pid')) && !alive(readPid(directory, 'leader.pid')), 5000), true,
      'the command outlived the killed review');
  } finally {try {process.kill(-child.pid, 'SIGKILL');} catch {/* already gone */}}
}));

// The supervisor in a review process of its own group, with a spawn that SIGKILLs that whole group the moment the command's
// process exists, before anything else the supervisor does: a deterministic stand-in for a group kill that lands between
// the command's start and the rest of the supervisor's startup.
function killedAtStart(directory, verification) {
  const script = `const cp = require('node:child_process'); const fs = require('node:fs');` +
    `require(${JSON.stringify(SUPERVISOR)}).supervise(['60', ...${JSON.stringify(verification)}], {spawn: (file, args, options) => {` +
    `const child = cp.spawn(file, args, options);` +
    `if (args[1] !== 'watch') {fs.writeFileSync('spawned.pid', String(child.pid)); process.kill(-process.pid, 'SIGKILL');}` +
    `return child;}});`;
  const child = cp.spawn(process.execPath, ['-e', script], {cwd: directory, detached: true, stdio: 'ignore'});
  child.ended = new Promise(resolve => child.on('close', (status, signal) => resolve({status, signal})));
  return child;
}

test('G3: a review group killed the moment the command exists, before the supervisor finished starting, leaves nothing running',
  {skip}, () => checkout(async directory => {
    const child = killedAtStart(directory, ['sh', '-c', 'echo $$ > leader.pid; sleep 600 & echo $! > grandchild.pid; wait']);
    try {
      assert.deepEqual(await child.ended, {status: null, signal: 'SIGKILL'});
      const spawned = readPid(directory, 'spawned.pid');
      assert.ok(spawned > 0, 'the command was started');
      assert.equal(await until(() => !alive(spawned) && !alive(readPid(directory, 'leader.pid')) && !alive(readPid(directory, 'grandchild.pid')), 5000), true,
        'the command outlived a review group killed during the supervisor\'s startup');
    } finally {try {process.kill(-child.pid, 'SIGKILL');} catch {/* already gone */}}
  }));

// The supervisor in a process of its own, with a spawn that starts `watchdog` (a stand-in [file, args]) in place of the real
// watchdog, or the real one when it is null; `kill` (source of a function) replaces the supervisor's own kills when given.
function startup(directory, verification, seconds, {watchdog = null, kill = null} = {}) {
  const script = `const cp = require('node:child_process'); const fs = require('node:fs');` +
    `require(${JSON.stringify(SUPERVISOR)}).supervise([${JSON.stringify(String(seconds))}, ...${JSON.stringify(verification)}], {spawn: (file, args, options) => {` +
    `const stand = ${JSON.stringify(watchdog)}; const child = args[1] === 'watch' && stand ? cp.spawn(stand[0], stand.slice(1), options) : cp.spawn(file, args, options);` +
    `if (args[1] === 'watch') fs.writeFileSync('watchdog.pid', String(child.pid || 0)); return child;}` +
    `${kill ? `, kill: ${kill}` : ''}});`;
  const result = cp.spawnSync(process.execPath, ['-e', script], {cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'], timeout: 60000});
  return {status: result.status, signal: result.signal, report: result.output[3] ? JSON.parse(result.output[3]) : null};
}

test('G3: the command stays at its gate unless the watchdog answers that it holds it: a watchdog that exits, cannot start or never answers leaves the command unrun',
  {skip}, () => checkout(async directory => {
    const verification = ['sh', '-c', 'echo $$ > leader.pid; echo ran > ran.txt'];
    for (const [watchdog, seconds, code] of [
      // Exits at once without answering (its input closes before, or as, the supervisor writes the command's identity).
      [[process.execPath, '-e', ''], 30, 'EWATCHDOG'],
      // Cannot be started at all.
      [['/clouseau-missing/node'], 30, 'EWATCHDOG'],
      // Keeps running, reads what it is told, and never answers: the limit ends the run with the gate still shut.
      [[process.execPath, '-e', 'process.stdin.resume()'], 2, 'ETIMEDOUT'],
    ]) {
      const outcome = startup(directory, verification, seconds, {watchdog});
      assert.equal(outcome.report?.code, code, `${watchdog.join(' ')}: ${JSON.stringify(outcome)}`);
      if (code === 'EWATCHDOG') {
        assert.equal(outcome.status, 127);
        assert.match(outcome.report.message, /^the watchdog did not take over cleanup: /);
      }
      assert.equal(fs.existsSync(path.join(directory, 'ran.txt')), false, `${watchdog.join(' ')}: the command ran without a watchdog that holds it`);
      assert.equal(readPid(directory, 'leader.pid'), null);
    }
  }));

test('G3: a sweep never selects the watchdog: a supervisor killed in the middle of its sweep leaves the watchdog to finish it',
  {skip}, () => checkout(async directory => {
    // A command that keeps running past its 2 s limit, with a descendant in a session of its own that carries the token.
    const verification = [process.execPath, '-e', `const c = require('node:child_process').spawn(${JSON.stringify(process.execPath)},` +
      ` ['-e', 'setInterval(() => {}, 1000)'], {detached: true, stdio: 'ignore'}); require('node:fs').writeFileSync('escaped.pid', String(c.pid));` +
      ' c.unref(); setInterval(() => {}, 1000);'];
    // The supervisor's kills are recorded, and it SIGKILLs itself just before it would signal the escaped descendant.
    const kill = `(pid, signal) => {` +
      `if (pid === Number(fs.readFileSync('escaped.pid', 'utf8'))) {fs.writeFileSync('interrupted', ''); process.kill(process.pid, 'SIGKILL');}` +
      `fs.appendFileSync('kills', pid + '\\n'); process.kill(pid, signal);}`;
    const outcome = startup(directory, verification, 2, {kill});
    assert.equal(outcome.signal, 'SIGKILL', JSON.stringify(outcome));
    assert.equal(fs.existsSync(path.join(directory, 'interrupted')), true, 'the sweep was not interrupted');
    const watchdog = readPid(directory, 'watchdog.pid');
    const kills = fs.readFileSync(path.join(directory, 'kills'), 'utf8').split('\n').filter(Boolean).map(Number);
    assert.equal(kills.some(pid => Math.abs(pid) === watchdog), false, `the supervisor signalled its watchdog ${watchdog}: ${kills}`);
    const escaped = readPid(directory, 'escaped.pid');
    assert.equal(await until(() => !alive(escaped), 5000), true, `the escaped descendant ${escaped} outlived the interrupted sweep`);
    assert.equal(await until(() => !alive(watchdog), 5000), true, 'the watchdog did not finish');
  }));

test('G4: a forwarded signal is followed by SIGKILL after a bounded grace, and an interrupted command leaves nothing behind',
  {skip}, () => checkout(async directory => {
    const stubborn = review(directory, ['sh', '-c',
      'trap "" INT TERM HUP; echo $PPID > supervisor.pid; echo $$ > leader.pid; sleep 600 & echo $! > grandchild.pid; while :; do sleep 1; done'], 60);
    try {
      assert.equal(await until(() => readPid(directory, 'grandchild.pid'), 10000) > 0, true);
      const started = Date.now();
      process.kill(readPid(directory, 'supervisor.pid'), 'SIGTERM');
      const outcome = await within(stubborn.ended, 20000);
      assert.ok(outcome, 'the review did not return within 20 s of SIGTERM with a 60 s limit');
      assert.ok(Date.now() - started < 15000, `returned ${Date.now() - started} ms after SIGTERM`);
      assert.deepEqual(JSON.parse(stubborn.output), {code: null, signal: 'SIGKILL'});
      assert.equal(await until(() => !alive(readPid(directory, 'grandchild.pid')) && !alive(readPid(directory, 'leader.pid')), 5000), true,
        'the command ignored SIGTERM and kept running');
    } finally {try {process.kill(-stubborn.pid, 'SIGKILL');} catch {/* already gone */}}

    for (const name of ['grandchild.pid', 'leader.pid']) fs.rmSync(path.join(directory, name), {force: true});
    const interrupted = review(directory, ['sh', '-c', 'echo $$ > leader.pid; sleep 600 & echo $! > grandchild.pid; wait'], 60);
    try {
      assert.equal(await until(() => readPid(directory, 'grandchild.pid'), 10000) > 0, true);
      process.kill(-interrupted.pid, 'SIGINT');
      await interrupted.ended;
      assert.equal(await until(() => !alive(readPid(directory, 'grandchild.pid')), 5000), true, 'a background child survived Ctrl-C');
    } finally {try {process.kill(-interrupted.pid, 'SIGKILL');} catch {/* already gone */}}
  }));

// R2 (#276, second repair round): descendants that escape every marker the supervisor used to rely on.

// Starts a Node helper (an unprotected binary on every platform) in a session of its own with an empty environment, so it
// carries no token and leaves the process group. It holds the command's stdout when `output` is set, otherwise nothing.
const unmarked = (name, {output, parentMs = 0}) => [process.execPath, '-e',
  `const c = require('node:child_process').spawn(${JSON.stringify(process.execPath)}, ['-e', 'setInterval(() => {}, 1000)'],` +
  ` {detached: true, env: {}, stdio: ['ignore', ${output ? 1 : "'ignore'"}, 'ignore']});` +
  `require('node:fs').writeFileSync('${name}', String(c.pid)); c.unref(); setTimeout(() => {}, ${parentMs});`];

test('R2-1: at the limit, an escaped descendant with an empty environment that holds the output is ended, though its parent exited at once',
  {skip}, () => checkout(async directory => {
    const started = Date.now();
    const holder = command(directory, unmarked('holder.pid', {output: true}), 2);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 10000, `returned after ${elapsed} ms with a 2 s limit`);
    assert.equal(holder.error?.code, 'ETIMEDOUT');
    const pid = readPid(directory, 'holder.pid');
    assert.ok(pid > 0, 'the helper started');
    assert.equal(await until(() => !alive(pid), 5000), true, `the escaped output holder ${pid} is still running`);
  }));

// A command that keeps running while a child of it starts `unmarked` and exits, so the helper is reparented before the limit.
const outliving = (name, options) => {
  const [program, ...args] = unmarked(name, options);
  return [process.execPath, '-e', `require('node:child_process').spawn(${JSON.stringify(program)}, ${JSON.stringify(args)}, {stdio: 'ignore'});` +
    'setInterval(() => {}, 1000);'];
};

test('R2-1: at the limit, an escaped descendant with an empty environment and no output is ended once the supervisor has seen it, after its parent exits',
  {skip}, () => checkout(async directory => {
    assert.equal(command(directory, outliving('orphan.pid', {parentMs: 1000}), 3).error?.code, 'ETIMEDOUT');
    const pid = readPid(directory, 'orphan.pid');
    assert.ok(pid > 0, 'the helper started');
    assert.equal(await until(() => !alive(pid), 5000), true, `the reparented descendant ${pid} is still running`);
  }));

test('R2-1: a finished command leaves no reparented, unmarked descendant behind', {skip}, () => checkout(async directory => {
  const quiet = command(directory, unmarked('quiet.pid', {parentMs: 1000}));
  assert.deepEqual([quiet.exit_code, quiet.error], [0, undefined]);
  const pid = readPid(directory, 'quiet.pid');
  assert.ok(pid > 0, 'the helper started');
  assert.equal(await until(() => !alive(pid), 5000), true, `the reparented descendant ${pid} outlived its finished command`);
}));

// R2-2 (initial installation under the same supervisor) runs installation's own route, so it lives with that route
// (src/verification-timeout.test.cjs).

test('R2-3: a background service no longer outlives the command that started it, so the change that introduced the supervisor is declared incompatible',
  {skip}, () => checkout(async directory => {
    // Under the engine before the supervisor, the second command passed: the service was still running.
    const commands = [
      ['sh', '-c', 'sleep 600 > /dev/null 2>&1 & echo $! > service.pid'],
      ['sh', '-c', 'kill -0 "$(cat service.pid)"'],
    ];
    assert.deepEqual(commands.map(argv => command(directory, argv).exit_code), [0, 1]);
    // So earlier receipts attest a different verification and must not be carried forward (docs/receipt-compatibility.md).
    const root = path.join(__dirname, '..');
    const {inspect, parseManifest, MANIFEST} = require('./compat-declarations.cjs');
    const folded = parseManifest(fs.readFileSync(path.join(root, MANIFEST), 'utf8')).entries.some(([file]) => file === 'src/verification-supervisor.cjs');
    if (!folded) {
      const declaration = inspect(root).declarations.find(found => found.changes.some(change => change.path === 'src/verification-supervisor.cjs'));
      assert.equal(declaration?.decision, 'incompatible', 'the declaration that introduces the supervisor carries earlier receipts forward');
    }
  }));
