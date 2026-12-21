'use strict';
// A scripted stand-in for child_process.spawnSync, for unit tests of the local verification runner: it answers the fixed
// commands those tests declare in this process, so no child process starts. `node --version` answers this Node's version;
// `node -e SCRIPT` evaluates SCRIPT with a captured process (stdout, stderr, exitCode, exit) and console, and a require rooted
// at the command's cwd; `node .../bin/coverage-gate.cjs ...` calls the gate's main; any other program is absent (ENOENT), as
// spawnSync reports a missing executable. Real-process behavior is checked by the *.int.spec.cjs integration specs.
const path = require('node:path');
const {createRequire} = require('node:module');

class Exit {constructor(code) {this.code = code;}}
const isNode = program => program === process.execPath || program === 'node';

function evaluate(script, cwd) {
  let stdout = ''; let stderr = ''; let exitCode = 0;
  const stream = append => ({write: (text, callback) => {append(String(text)); if (typeof callback === 'function') callback(); return true;}});
  const captured = {stdout: stream(text => {stdout += text;}), stderr: stream(text => {stderr += text;}), env: {}, cwd: () => cwd,
    get exitCode() {return exitCode;}, set exitCode(value) {exitCode = value;}, exit: code => {throw new Exit(code ?? exitCode);}};
  const previous = process.cwd();
  const local = createRequire(path.join(cwd, '[eval]'));
  process.chdir(cwd);
  const {format} = require('node:util');
  const output = {log: (...items) => {stdout += `${format(...items)}\n`;}, error: (...items) => {stderr += `${format(...items)}\n`;}};
  try {new Function('process', 'require', 'console', script)(captured, local, output);} catch (error) {
    if (error instanceof Exit) exitCode = error.code;
    else {stderr += `${error && error.stack || error}\n`; exitCode = 1;}
  } finally {
    process.chdir(previous);
    for (const key of Object.keys(require.cache)) if (key.startsWith(cwd + path.sep)) delete require.cache[key];
  }
  return {status: exitCode, signal: null, stdout, stderr};
}

function spawnSync(program, args = [], options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  if (isNode(program) && args.length === 1 && args[0] === '--version') return {status: 0, signal: null, stdout: `${process.version}\n`, stderr: ''};
  if (isNode(program) && args[0] === '-e') return evaluate(args[1], cwd);
  if (isNode(program) && path.basename(args[0] || '') === 'coverage-gate.cjs') {
    let stdout = ''; let stderr = '';
    const status = require('../src/coverage-gate.cjs').main(args.slice(1), {cwd, stdout: text => {stdout += text;}, stderr: text => {stderr += text;}});
    return {status, signal: null, stdout, stderr};
  }
  const error = Object.assign(new Error(`spawnSync ${program} ENOENT`), {errno: -2, code: 'ENOENT', syscall: `spawnSync ${program}`, path: program, spawnargs: args});
  return {status: null, signal: null, output: null, pid: 0, stdout: null, stderr: null, error};
}

// The asynchronous form (child_process.spawn) of the same answers: a child whose stdout and stderr carry the answer, then
// `close` with its status, or `error` for an absent program. kill() before the answer closes it with the signal.
function spawn(program, args = [], options = {}) {
  const {EventEmitter} = require('node:events');
  const {PassThrough, Writable} = require('node:stream');
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let done = false;
  const close = (code, signal) => {if (!done) {done = true; child.emit('close', code, signal);}};
  child.kill = signal => {setImmediate(() => close(null, signal || 'SIGTERM')); return true;};
  child.stdin = new Writable({write: (chunk, encoding, callback) => callback()});
  child.stdin.on('finish', () => setImmediate(() => {
    if (done) return;
    const result = spawnSync(program, args, options);
    if (result.error) {done = true; child.emit('error', result.error); return;}
    let open = 2;
    for (const stream of [child.stdout, child.stderr]) stream.on('end', () => {if (!--open) close(result.status, null);});
    child.stdout.end(result.stdout); child.stderr.end(result.stderr);
  }));
  return child;
}

// Replaces child_process.spawnSync and spawn for the rest of the calling test process (or until the returned function restores them).
function fakeProcesses() {
  const cp = require('node:child_process');
  const original = {spawnSync: cp.spawnSync, spawn: cp.spawn};
  Object.assign(cp, {spawnSync, spawn});
  return () => Object.assign(cp, original);
}

module.exports = {spawnSync, spawn, fakeProcesses};
