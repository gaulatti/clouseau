'use strict';

// The verification supervisor on its own (src/verification-supervisor.cjs). Tests call it as local review's runner does,
// `supervised(cp.spawnSync, argv, seconds, settings)`, or start the supervisor executable directly; none goes through
// src/local-cli.cjs, so they hold whatever runner the engine wires to it.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {supervised, signalGroup, processes, track, related, holders, fifoHolders, fifo, channels, sweep, watch} = require('./verification-supervisor.cjs');

const alive = pid => {try {process.kill(pid, 0); return true;} catch {return false;}};

function checkout(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-supervisor-'));
  const clean = () => fs.rmSync(directory, {recursive: true, force: true});
  let result;
  try {result = run(directory);} catch (error) {clean(); throw error;}
  if (result instanceof Promise) return result.finally(clean);
  clean();
  return result;
}

// One command under the supervisor, with the settings local review's runner passes (src/local-cli.cjs executeVerification).
const settings = directory => ({cwd: directory, encoding: 'utf8', maxBuffer: 3000000, env: process.env});
const command = (directory, argv, seconds = 300) => supervised(cp.spawnSync, argv, seconds, settings(directory));

test('a command that ends on its own, by status or by signal, or never starts, gets the result spawnSync gives for the command itself', {skip: process.platform === 'win32'}, () => checkout(directory => {
  const both = argv => {
    const direct = cp.spawnSync(argv[0], argv.slice(1), settings(directory));
    const through = command(directory, argv);
    assert.equal(Object.hasOwn(through, 'output'), false);
    return [direct, through].map(result => [result.status, result.signal, result.stdout, result.stderr, result.error?.code]);
  };
  const [direct, through] = both(['sh', '-c', 'echo out; echo err >&2']);
  assert.deepEqual(through, direct);
  assert.deepEqual(through, [0, null, 'out\n', 'err\n', undefined]);
  assert.deepEqual(...both(['sh', '-c', 'exit 3']));
  assert.deepEqual(...both(['sh', '-c', 'kill -9 $$']));
  const missing = command(directory, ['clouseau-no-such-tool']);
  assert.deepEqual([missing.status, missing.error.code], [null, 'ENOENT']);
}));

test('a timed-out command is reported as ETIMEDOUT within its limit, and its sleeping grandchild is gone afterwards', {skip: process.platform === 'win32'}, () => checkout(directory => {
  const started = Date.now();
  const result = command(directory, ['sh', '-c', 'sleep 600 & echo $! > grandchild.pid; wait'], 1);
  assert.ok(Date.now() - started < 30000);
  assert.deepEqual([result.status, result.error.code, result.error.message], [null, 'ETIMEDOUT', 'timed out after 1 s']);
  const grandchild = Number(fs.readFileSync(path.join(directory, 'grandchild.pid'), 'utf8'));
  const deadline = Date.now() + 5000;
  while (alive(grandchild) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  assert.equal(alive(grandchild), false);
}));

test('a signal goes to the process group, and a group that is already gone is not an error', () => {
  const sent = [];
  signalGroup(4321, 'SIGTERM', (pid, signal) => sent.push([pid, signal]));
  assert.deepEqual(sent, [[-4321, 'SIGTERM']]);
  const gone = () => {throw Object.assign(new Error('kill ESRCH'), {code: 'ESRCH'});};
  assert.doesNotThrow(() => signalGroup(4321, 'SIGKILL', gone));
});

test('the process table is read from /proc on Linux and from ps elsewhere, with start times, and unreadable entries are skipped', () => {
  const stat = (pid, name, ppid, start) => `${pid} (${name}) S ${ppid} ${pid} ${pid} 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 ${start} 1 1`;
  const files = {'/proc/10/stat': stat(10, 'a b', 1, 500), '/proc/10/environ': 'A=1\0CLOUSEAU_VERIFICATION_RUN=x,tok\0',
    '/proc/11/stat': stat(11, 'c) d', 10, 501), '/proc/11/environ': 'A=1\0'};
  const read = [];
  const readFile = name => {read.push(name); if (name in files) return files[name]; throw Object.assign(new Error('gone'), {code: 'ENOENT'});};
  assert.deepEqual(processes('tok', {platform: 'linux', readdir: () => ['self', '10', '11', '12'], readFile}),
    [{pid: 10, ppid: 1, start: '500', marked: true}, {pid: 11, ppid: 10, start: '501', marked: false}]);
  read.length = 0;
  assert.deepEqual(processes(null, {platform: 'linux', readdir: () => ['10'], readFile}), [{pid: 10, ppid: 1, start: '500', marked: false}]);
  assert.deepEqual(read, ['/proc/10/stat'], 'without a token no environment is read');
  const calls = [];
  const ps = stdout => (program, args, options) => {calls.push([args, options.env.LC_ALL]); return {stdout};};
  const listing = '  20     1 Wed Dec  2 14:03:11 2026     node x CLOUSEAU_VERIFICATION_RUN=tok\n   21    20 Wed Dec  2 14:03:12 2026     sleep 5\nnoise\n';
  assert.deepEqual(processes('tok', {platform: 'darwin', run: ps(listing)}),
    [{pid: 20, ppid: 1, start: 'Wed Dec  2 14:03:11 2026', marked: true}, {pid: 21, ppid: 20, start: 'Wed Dec  2 14:03:12 2026', marked: false}]);
  assert.deepEqual(processes(null, {platform: 'darwin', run: ps(listing)}).map(entry => entry.marked), [false, false]);
  assert.deepEqual(calls.map(([args, locale]) => [args.includes('-E'), locale]), [[true, 'C'], [false, 'C']]);
  assert.deepEqual(processes('tok', {platform: 'darwin', run: ps(null)}), []);
});

// Made-up pids are above any Linux pid_max (4194304), so the real test process can never be one of them.
const table = rows => ({platform: 'darwin', run: () => ({stdout: rows.map(([pid, ppid, start, command = 'x']) =>
  `${pid} ${ppid} Wed Dec  2 14:03:${start} 2026 ${command}`).join('\n')})});

test('tracking remembers every descendant of the command by pid and start time, so a reparented one stays known', () => {
  const known = new Map();
  // 5000040 is the command; 5000041 its child, 5000042 a grandchild; 5000043 unrelated; the supervisor itself is never tracked.
  const first = track(5000040, known, table([[5000043, 1, 10], [5000042, 5000041, 12], [5000041, 5000040, 11], [5000040, process.pid, 10], [process.pid, 5000040, 10]]));
  assert.deepEqual(first.map(entry => entry.pid).sort(), [5000040, 5000041, 5000042]);
  assert.deepEqual([...known].sort(), [[5000040, 'Wed Dec  2 14:03:10 2026'], [5000041, 'Wed Dec  2 14:03:11 2026'], [5000042, 'Wed Dec  2 14:03:12 2026']]);
  // 5000041 exited and 5000042 was reparented to init; 5000044 is a new child of 5000042; 5000045 names as parent a pid (5000041) that is now another process.
  const second = track(5000040, known, table([[5000042, 1, 12], [5000044, 5000042, 13], [5000041, 1, 50], [5000045, 5000041, 51]]));
  assert.deepEqual(second.map(entry => entry.pid), [5000044]);
  assert.equal(known.has(5000045), false);
  assert.deepEqual(track(5000040, known, table([[5000042, 1, 12], [5000044, 5000042, 13]])), []);
});

test('related processes are the marked ones, the tracked ones still alive as themselves, and every live descendant of either or of the roots, never the caller', () => {
  const rows = [[5000030, 1, 10], [5000031, 5000030, 11], [5000032, 5000031, 12], [5000033, 1, 13, 'd tok'], [5000034, 5000033, 14], [5000035, 1, 15], [5000036, 1, 16], [5000037, 5000036, 17], [5000038, 1, 18], [process.pid, 5000030, 19]];
  const known = new Map([[5000036, 'Wed Dec  2 14:03:16 2026'], [5000038, 'Wed Dec  2 14:03:99 2026']]);
  assert.deepEqual(related('tok', [5000030], {...table(rows), known}).sort(), [5000030, 5000031, 5000032, 5000033, 5000034, 5000036, 5000037]);
  assert.deepEqual(related('tok', [5000030], table(rows)).sort(), [5000030, 5000031, 5000032, 5000033, 5000034]);
});

test('holders are the other processes on the far end of the given descriptors', () => {
  assert.deepEqual(holders([4], {platform: 'linux'}), []);
  const me = process.pid;
  const lsof = ['dorphan', `p${me}`, 'f4', 'd0xa', 'n->0xb', 'f5', 'd0xc', 'n->0xd', 'f6', 'd0xe', 'n/dev/null',
    'p40', 'f1', 'd0xb', 'n->0xa', 'f2', 'd0xb', 'p41', 'f1', 'd0xd', 'p42', 'f7', 'tunix', ''].join('\n');
  assert.deepEqual(holders([4, 6], {platform: 'darwin', run: () => ({stdout: lsof})}), [40]);
  assert.deepEqual(holders([4], {platform: 'darwin', run: () => ({stdout: null})}), []);
});

test('FIFO holders are the other processes with a descriptor on one of the FIFOs, read from /proc', () => {
  const fds = {'/proc/5000060/fd': ['0', '1', '2'], '/proc/5000061/fd': ['1'], [`/proc/${process.pid}/fd`]: ['5'], '/proc/5000063/fd': ['1']};
  const files = {'/proc/5000060/fd/1': {dev: 7, ino: 9}, '/proc/5000061/fd/1': {dev: 8, ino: 9}, [`/proc/${process.pid}/fd/5`]: {dev: 7, ino: 9}, '/proc/5000063/fd/1': {dev: 7, ino: 10}};
  const readdir = name => {
    if (name === '/proc') return ['self', '5000060', '5000061', '5000062', String(process.pid), '5000063'];
    if (name in fds) return fds[name];
    throw Object.assign(new Error('denied'), {code: 'EACCES'});
  };
  const stat = name => {if (name in files) return files[name]; throw Object.assign(new Error('gone'), {code: 'ENOENT'});};
  assert.deepEqual(fifoHolders(['7:9', '7:10'], {readdir, stat}), [5000060, 5000063]);
  assert.deepEqual(fifoHolders(['8:9'], {readdir, stat}), [5000061]);
  assert.deepEqual(fifoHolders(['7:9'], {readdir: () => {throw Object.assign(new Error('no /proc'), {code: 'ENOENT'});}, stat}), []);
});

test('a FIFO is made in a private directory that is gone at once, and its ends carry the data and its end', {skip: process.platform === 'win32'}, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-fifo-test-'));
  try {
    const end = fifo({directory});
    assert.deepEqual(fs.readdirSync(directory), []);
    const {dev, ino} = fs.fstatSync(end.read);
    assert.equal(end.id, `${dev}:${ino}`);
    assert.ok(fs.fstatSync(end.write).isFIFO());
    fs.writeSync(end.write, 'through');
    fs.closeSync(end.write);
    const chunks = [];
    for await (const chunk of fs.createReadStream(null, {fd: end.read})) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'through');
    assert.throws(() => fifo({directory, run: () => ({status: 1})}), /mkfifo is unavailable/);
    assert.deepEqual(fs.readdirSync(directory), []);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});

test('channels are FIFOs on Linux, read until every writer is gone, and Node pipes elsewhere or when a FIFO cannot be made', {skip: process.platform === 'win32'}, async () => {
  const read = stream => new Promise(resolve => {let text = ''; stream.on('data', chunk => {text += chunk;}); stream.on('close', () => resolve(text));});
  const io = channels({platform: 'linux'});
  assert.equal(io.stdio[0], 'inherit');
  assert.deepEqual(io.stdio.slice(1).map(Number.isInteger), [true, true]);
  assert.deepEqual(io.ids.map(id => /^\d+:\d+$/.test(id)), [true, true]);
  const child = cp.spawn('sh', ['-c', 'echo out; echo err >&2'], {stdio: io.stdio});
  const output = io.streams(child).map(read);
  // On Linux, /proc names the command if it still holds its output; where there is no /proc, nobody.
  assert.ok(io.holders(child).every(pid => pid === child.pid));
  assert.deepEqual(await Promise.all(output), ['out\n', 'err\n']);

  // A second FIFO that cannot be made: the first one's descriptors are closed and the pipes are used instead.
  const made = [];
  const failing = () => {if (made.length) throw new Error('mkfifo is unavailable'); const end = fifo(); made.push(end); return end;};
  const closed = [];
  const close = fs.closeSync;
  fs.closeSync = fd => {closed.push(fd); close(fd);};
  let fallback;
  try {fallback = channels({platform: 'linux', make: failing});} finally {fs.closeSync = close;}
  assert.deepEqual([fallback.stdio, fallback.ids], [['inherit', 'pipe', 'pipe'], []]);
  assert.deepEqual(closed.slice(-2), [made[0].read, made[0].write]);

  const pipes = channels({platform: 'darwin'});
  assert.deepEqual([pipes.stdio, pipes.ids], [['inherit', 'pipe', 'pipe'], []]);
  const piped = cp.spawn('sh', ['-c', 'echo piped'], {stdio: pipes.stdio});
  const streams = pipes.streams(piped);
  assert.deepEqual(streams, [piped.stdout, piped.stderr]);
  assert.ok(Array.isArray(pipes.holders(piped)));
  assert.equal(await read(streams[0]), 'piped\n');
});

test('a sweep kills the group, what it found and what holds the output, repeats while it finds more, and stops after a bounded number of passes', () => {
  const kills = [];
  const kill = (pid, signal) => {kills.push([pid, signal]); if (pid === 7) throw Object.assign(new Error('kill ESRCH'), {code: 'ESRCH'});};
  sweep(50, 'tok', {kill, find: () => [50]});
  assert.deepEqual(kills, [[-50, 'SIGKILL'], [50, 'SIGKILL']]);
  kills.length = 0;
  const known = new Map([[9, 'x']]);
  const found = [[50, 7], [50]];
  const held = [[7], []];
  sweep(50, 'tok', {known, kill, find: (token, roots, options) => (assert.deepEqual([token, roots, options], ['tok', [50], {known}]), found.shift()), holding: () => held.shift()});
  assert.deepEqual(kills, [[-50, 'SIGKILL'], [50, 'SIGKILL'], [7, 'SIGKILL'], [-50, 'SIGKILL'], [50, 'SIGKILL']]);
  kills.length = 0;
  sweep(50, 'tok', {kill, find: () => [8]});
  assert.equal(kills.filter(([pid]) => pid === 8).length, 3);
});

test('the watchdog kills only when the supervisor went away without saying it was done, with what the supervisor told it', () => {
  const {EventEmitter} = require('node:events');
  for (const [args, chunks, expected] of [
    [['61', 'tok'], ['12 Wed', ' Dec  2 14:03:11 2026\n', 'do', 'ne\n'], null],
    [['61', 'tok'], [], [61, 'tok', [], []]],
    [['61', 'tok'], ['done'], null],
    // No process holds a FIFO with this made-up identity (and where there is no /proc, nobody is found).
    [['61', 'tok', '0:1'], ['12 500\n13 501\nnoise\npartial'], [61, 'tok', [[12, '500'], [13, '501']], []]],
  ]) {
    const input = new EventEmitter();
    const ended = []; const exits = [];
    watch(args, {input, end: (pgid, token, {known, holding}) => ended.push([pgid, token, [...known], holding()]),
      exit: code => exits.push(code)});
    for (const chunk of chunks) input.emit('data', Buffer.from(chunk));
    input.emit('end');
    assert.deepEqual([ended, exits], [expected ? [expected] : [], [0]]);
  }
});

const pidIn = (directory, name) => {try {return Number(fs.readFileSync(path.join(directory, name), 'utf8')) || null;} catch {return null;}};
const settle = async (condition, ms = 10000) => {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  return Boolean(condition());
};
const supervisorPath = require.resolve('./verification-supervisor.cjs');

test('output nobody reads any more is dropped and the command still runs to its end', {skip: process.platform === 'win32'}, () => checkout(async directory => {
  const supervisor = cp.spawn(process.execPath, [supervisorPath, '30', 'sh', '-c', 'sleep 0.5; i=0; while [ $i -lt 200 ]; do echo line; i=$((i+1)); done; exit 4'],
    {cwd: directory, stdio: ['ignore', 'pipe', 'ignore', 'ignore']});
  supervisor.stdout.destroy();
  const [status] = await new Promise(resolve => supervisor.on('close', (...outcome) => resolve(outcome)));
  assert.equal(status, 4);
}));

test('repeated signals keep the first grace period, and a supervisor whose review vanished ends the command',
  {skip: process.platform === 'win32'}, () => checkout(async directory => {
    const processes = [];
    try {await signalsAndOrphans(directory, processes);} finally {
      for (const child of processes) try {child.kill('SIGKILL');} catch {/* already gone */}
      const leader = pidIn(directory, 'leader.pid');
      if (leader) try {process.kill(-leader, 'SIGKILL');} catch {/* already gone */}
    }
  }));

async function signalsAndOrphans(directory, processes) {
  const stubborn = cp.spawn(process.execPath, [supervisorPath, '60', 'sh', '-c', 'trap "" INT TERM HUP; echo $$ > leader.pid; while :; do sleep 1; done'],
    {cwd: directory, stdio: ['ignore', 'ignore', 'ignore', 'ignore']});
  processes.push(stubborn);
  const ended = new Promise(resolve => stubborn.on('close', (status, signal) => resolve(signal)));
  assert.equal(await settle(() => pidIn(directory, 'leader.pid')), true);
  const started = Date.now();
  stubborn.kill('SIGTERM');
  await new Promise(resolve => setTimeout(resolve, 1000));
  stubborn.kill('SIGINT');
  assert.equal(await ended, 'SIGKILL');
  assert.ok(Date.now() - started < 9000, `ended ${Date.now() - started} ms after the first signal`);

  // A review killed alone (its pid, not its group) leaves the supervisor with a new parent; the supervisor then ends the command.
  fs.rmSync(path.join(directory, 'leader.pid'));
  const script = `require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(supervisorPath)}, '60', 'sh', '-c', 'echo $$ > leader.pid; sleep 600'], {stdio: 'ignore'});`;
  const review = cp.spawn(process.execPath, ['-e', script], {cwd: directory, stdio: 'ignore'});
  processes.push(review);
  assert.equal(await settle(() => pidIn(directory, 'leader.pid')), true);
  review.kill('SIGKILL');
  assert.equal(await settle(() => !alive(pidIn(directory, 'leader.pid')), 5000), true, 'the command outlived its review');
}

test('a supervisor finishes as the command did even when its watchdog is already gone', {skip: process.platform === 'win32'}, () => checkout(directory => {
  assert.equal(command(directory, ['sh', '-c', 'sleep 1; pkill -9 -f "verification-supervisor.cjs watch $$ "; sleep 0.5; exit 5']).status, 5);
}));
