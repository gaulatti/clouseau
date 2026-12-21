'use strict';
// CI unit test for src/native-test-report.cjs. child_process.spawn and every fs call the reporter makes are mocked:
// nothing is spawned, no git command runs and no artifact is written to disk. The reporter's own bytes are read by
// Node's module loader before any mock is installed. The real-process behaviour is covered by
// src/native-test-report.int.spec.cjs, which no workflow runs.
const {test, mock} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const {EventEmitter} = require('node:events');
const {Readable, Writable} = require('node:stream');

const reporter = path.join(__dirname, 'native-test-report.cjs');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const ARTIFACTS = '/virtual/artifacts';
const DESTINATION = '--test-reporter-destination=';

let world = null;
// The reporter destructures spawn when it loads, so the dispatcher is mocked in around every load and reads `world` at call time.
// The coverage step preloads every src module (test/load-sources.mjs) before this file runs, which would leave the real spawn
// bound in the cache, so the cached copy is evicted and the reporter is evaluated again under the dispatcher.
// The reporter's source bytes are captured from the `_compile` call that Node's CommonJS loader makes for the same require();
// this file issues no fs call of its own.
const dispatch = (file, argv, options) => world.spawn(file, argv, options);
function loadReporter() {
  let source = null;
  const loadJs = Module._extensions['.js'];
  const spawnMock = mock.method(cp, 'spawn', dispatch);
  const loaderMock = mock.method(Module._extensions, '.js', function loadWithCapture(mod, filename) {
    if (filename === reporter) {
      const compile = mod._compile;
      mod._compile = function captureSource(content, name) {
        source = content;
        return compile.call(this, content, name);
      };
    }
    return loadJs.call(this, mod, filename);
  });
  try {
    delete require.cache[require.resolve(reporter)];
    const exported = require(reporter);
    if (typeof source !== 'string') throw new Error('the reporter source was not captured from the module loader');
    return {reportTests: exported.reportTests, source};
  } finally {
    loaderMock.mock.restore();
    spawnMock.mock.restore();
  }
}
const {reportTests, source: reporterSource} = loadReporter();

function newWorld(overrides) {
  const plan = {pid: 4242, stdout: [], stderr: [], spec: null, error: null, code: 0, signal: null, manual: false, ...overrides};
  const w = {files: new Map([[reporter, Buffer.from(reporterSource)]]), dirs: new Set(), fds: new Map(), calls: [], kills: [], runs: 0};
  w.spawn = (file, argv, options) => {
    w.calls.push({file, argv, options});
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = plan.pid;
    child.kill = signal => {
      w.kills.push(signal);
      setImmediate(() => child.emit('close', null, signal));
    };
    const destination = argv.find(arg => arg.startsWith(DESTINATION)).slice(DESTINATION.length);
    setImmediate(() => {
      if (plan.spec !== null) w.files.set(destination, Buffer.from(plan.spec));
      if (plan.error) child.emit('error', plan.error);
      for (const chunk of plan.stdout) child.stdout.emit('data', Buffer.from(chunk));
      for (const chunk of plan.stderr) child.stderr.emit('data', Buffer.from(chunk));
      if (!plan.manual) child.emit('close', plan.code, plan.signal);
    });
    return child;
  };
  return w;
}

function installFs(w) {
  const missing = (p, op) => Object.assign(new Error(`ENOENT: no such file or directory, ${op} '${p}'`), {code: 'ENOENT'});
  const exists = p => Object.assign(new Error(`EEXIST: file already exists, '${p}'`), {code: 'EEXIST'});
  const bytes = data => (Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
  mock.method(fs, 'mkdirSync', () => undefined);
  mock.method(fs, 'chmodSync', () => undefined);
  mock.method(fs, 'closeSync', () => undefined);
  mock.method(fs, 'mkdtempSync', prefix => {
    const dir = `${prefix}${++w.runs}`;
    w.dirs.add(dir);
    return dir;
  });
  mock.method(fs, 'openSync', (p, flags) => {
    if (w.files.has(p) && flags.includes('x')) throw exists(p);
    w.files.set(p, Buffer.alloc(0));
    const fd = 100 + w.fds.size;
    w.fds.set(fd, p);
    return fd;
  });
  mock.method(fs, 'writeFileSync', (target, data, options) => {
    if (typeof target === 'number') {
      const p = w.fds.get(target);
      w.files.set(p, Buffer.concat([w.files.get(p), bytes(data)]));
      return;
    }
    if (w.files.has(target) && options && options.flag === 'wx') throw exists(target);
    w.files.set(target, bytes(data));
  });
  mock.method(fs, 'readFileSync', (p, encoding) => {
    if (!w.files.has(p)) throw missing(p, 'open');
    const content = w.files.get(p);
    return encoding ? content.toString(encoding) : Buffer.from(content);
  });
  mock.method(fs, 'existsSync', p => w.files.has(p) || w.dirs.has(p));
  mock.method(fs, 'statSync', p => {
    if (!w.files.has(p)) throw missing(p, 'stat');
    return {size: w.files.get(p).length};
  });
  mock.method(fs, 'createReadStream', p => {
    if (!w.files.has(p)) throw missing(p, 'open');
    return Readable.from([w.files.get(p)]);
  });
}

async function withWorld(overrides, body) {
  const w = newWorld(overrides);
  const streams = ['stdout', 'stderr'].map(name => [name, Object.getOwnPropertyDescriptor(process, name)]);
  world = w;
  installFs(w);
  try {
    await body(w);
  } finally {
    mock.restoreAll();
    for (const [name, descriptor] of streams) Object.defineProperty(process, name, descriptor);
    world = null;
  }
}

function sink() {
  const chunks = [];
  const stream = new Writable({write(chunk, encoding, done) {chunks.push(String(chunk)); done();}});
  return {stream, text: () => chunks.join('')};
}

// The process stream properties are replaced, not their write methods, so the test runner's own TAP output is not captured.
// withWorld restores the original property descriptors.
function captureStreams() {
  const captured = {stdout: '', stderr: ''};
  for (const name of ['stdout', 'stderr']) {
    const stream = new Writable({write(chunk, encoding, done) {captured[name] += String(chunk); done();}});
    Object.defineProperty(process, name, {value: stream, configurable: true, writable: true, enumerable: true});
  }
  return captured;
}

// Runs the reporter file as the main module, so its `require.main === module` guard calls main() with process.argv.
function runAsMain(argv) {
  const module = new Module(reporter, null);
  module.filename = reporter;
  module.paths = Module._nodeModulePaths(path.dirname(reporter));
  const savedArgv = process.argv;
  const savedMain = process.mainModule;
  process.argv = argv;
  process.mainModule = module;
  const spawnMock = mock.method(cp, 'spawn', dispatch);
  try {
    module._compile(reporterSource, reporter);
  } finally {
    process.argv = savedArgv;
    process.mainModule = savedMain;
    spawnMock.mock.restore();
  }
}

async function until(predicate) {
  for (let count = 0; !predicate() && count < 1000; count++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(predicate(), 'the expected outcome did not arrive');
}

const manifestOf = (w, directory) => JSON.parse(w.files.get(path.join(directory, 'manifest.json')).toString());

test('arguments that are not a labelled --test run are rejected before any process or file is touched', () => withWorld({}, async w => {
  for (const args of [[], null, ['--no-such-flag'], [1, '--test'], ['--test', '--test-reporter=spec'], ['--test', '--test-reporter', 'spec']]) {
    await assert.rejects(reportTests({label: 'native', args, artifacts: ARTIFACTS}), /reporting requires/);
  }
  await assert.rejects(reportTests({label: '../escape', args: ['--test'], artifacts: ARTIFACTS}), /reporting requires/);
  assert.equal(w.calls.length, 0);
  assert.equal(w.files.size, 1, 'only the reporter bytes are known to the virtual filesystem');
}));

test('a passing native run writes a complete manifest, streams the child bytes and reports the spec trace', () => withWorld(
  {stdout: ['ok 1\n'], spec: 'spec passed ✓\n', code: 0}, async w => {
    const stdout = sink(), stderr = sink();
    const result = await reportTests({label: 'native', artifacts: ARTIFACTS, args: ['--test', 'a.test.cjs'],
      cwd: '/virtual/project', stdout: stdout.stream, stderr: stderr.stream});
    assert.deepEqual({code: result.code, signal: result.signal, spawnError: result.spawnError}, {code: 0, signal: null, spawnError: null});
    const directory = path.dirname(result.manifestPath);
    const spec = path.join(directory, 'native.spec.log');
    const record = manifestOf(w, directory);
    assert.equal(record.native_exit_code, 0); assert.equal(record.native_signal, null); assert.equal(record.native_pid, 4242);
    assert.equal(record.cwd, '/virtual/project'); assert.equal(record.reporter.sha256, sha(reporterSource));
    assert.deepEqual(record.argv, ['--test-reporter=spec', `${DESTINATION}${spec}`, '--test', 'a.test.cjs']);
    assert.equal(record.traces.spec.sha256, sha('spec passed ✓\n')); assert.equal(record.traces.spec.bytes, Buffer.byteLength('spec passed ✓\n'));
    assert.equal(record.traces.stdout.sha256, sha('ok 1\n')); assert.equal(record.traces.stderr.bytes, 0);
    assert.equal(JSON.parse(w.files.get(path.join(directory, 'started.json'))).run_id, record.run_id);
    assert.equal(w.calls[0].file, process.execPath);
    assert.equal(stdout.text().startsWith('ok 1\n'), true);
    assert.ok(stdout.text().includes('Native tests passed.'));
    assert.ok(stdout.text().includes(`Native trace: ${spec} sha256=${record.traces.spec.sha256}`));
    assert.ok(stdout.text().includes(`Native manifest: ${result.manifestPath} sha256=${sha(w.files.get(result.manifestPath))}`));
    assert.equal(stderr.text(), '');
    assert.deepEqual(w.kills, []);
  }));

test('the lcov reporter is the only reporter flag a caller may pass through', () => withWorld({spec: 'lcov\n', code: 0}, async w => {
  const result = await reportTests({label: 'coverage', artifacts: ARTIFACTS, args: ['--test', '--test-reporter=lcov'],
    stdout: sink().stream, stderr: sink().stream});
  assert.equal(result.code, 0);
  assert.ok(w.calls[0].argv.includes('--test-reporter=lcov'));
}));

test('a failing native run keeps exit code and the complete same-run trace on stderr', () => withWorld(
  {stderr: ['diagnostic\n'], spec: 'failing spec\n', code: 1}, async w => {
    const stdout = sink(), stderr = sink();
    const result = await reportTests({label: 'native', artifacts: ARTIFACTS, args: ['--test'], stdout: stdout.stream, stderr: stderr.stream});
    assert.equal(result.code, 1);
    assert.ok(stderr.text().includes('diagnostic\n'));
    assert.ok(stderr.text().includes('Native tests failed (1); full same-run trace follows.'));
    assert.ok(stderr.text().includes('failing spec\n'));
    assert.ok(stdout.text().includes('Native tests failed.'));
    const record = manifestOf(w, path.dirname(result.manifestPath));
    assert.equal(record.native_exit_code, 1);
  }));

test('a failing native run without a spec trace says so and still returns its exit code', () => withWorld(
  {stderr: ['only stderr\n'], code: 2}, async w => {
    const stdout = sink(), stderr = sink();
    const result = await reportTests({label: 'native', artifacts: ARTIFACTS, args: ['--test'], stdout: stdout.stream, stderr: stderr.stream});
    assert.equal(result.code, 2);
    assert.ok(stderr.text().includes('Native tests failed (2)'));
    assert.ok(stderr.text().includes('only stderr'));
    assert.ok(stdout.text().includes('Native trace unavailable; inspect retained stdout/stderr'));
    assert.equal(manifestOf(w, path.dirname(result.manifestPath)).traces.spec, null);
  }));

test('a zero native exit without a spec trace is a reporting failure, not a fabricated success', () => withWorld(
  {code: 0}, async w => {
    await assert.rejects(reportTests({label: 'native', artifacts: ARTIFACTS, args: ['--test'], stdout: sink().stream, stderr: sink().stream}),
      /no complete trace/);
    const [directory] = w.dirs;
    const record = manifestOf(w, directory);
    assert.equal(record.native_exit_code, 0); assert.equal(record.traces.spec, null);
  }));

test('a spawn error is retained as an execution error without an invented pid or exit status', () => withWorld(
  {pid: undefined, code: -2, error: Object.assign(new Error('spawn node ENOENT'), {code: 'ENOENT'})}, async w => {
    const stdout = sink(), stderr = sink();
    const result = await reportTests({label: 'native', artifacts: ARTIFACTS, args: ['--test'], stdout: stdout.stream, stderr: stderr.stream});
    assert.equal(result.code, 1); assert.equal(result.spawnError.code, 'ENOENT');
    assert.ok(stderr.text().includes('Native tests failed (ENOENT)'));
    assert.ok(stderr.text().includes('ENOENT: spawn node ENOENT'));
    const record = manifestOf(w, path.dirname(result.manifestPath));
    assert.equal(record.native_pid, null); assert.equal(record.native_exit_code, null); assert.equal(record.traces.spec, null);
    assert.equal(record.spawn_error.code, 'ENOENT');
  }));

test('a forwarded signal reaches the child, is recorded, and the child exit signal is retained', () => withWorld(
  {manual: true}, async w => {
    const stderr = sink();
    const listenersBefore = process.listenerCount('SIGTERM');
    const pending = reportTests({label: 'native', artifacts: ARTIFACTS, args: ['--test'], stdout: sink().stream, stderr: stderr.stream});
    process.emit('SIGTERM');
    const result = await pending;
    assert.equal(result.signal, 'SIGTERM'); assert.equal(result.code, null);
    assert.deepEqual(w.kills, ['SIGTERM']);
    const record = manifestOf(w, path.dirname(result.manifestPath));
    assert.deepEqual(record.forwarded_signals, ['SIGTERM']); assert.equal(record.native_signal, 'SIGTERM');
    assert.ok(stderr.text().includes('Native tests failed (SIGTERM)'));
    assert.equal(process.listenerCount('SIGTERM'), listenersBefore, 'the signal handlers are removed after the run');
  }));

test('main reports a usage error through stderr and sets exit code 1 without starting a native run', () => withWorld({}, async w => {
  const captured = captureStreams();
  process.exitCode = undefined;
  try {
    runAsMain([process.execPath, reporter, 'native', ARTIFACTS, 'not-separator', '--test']);
    await until(() => process.exitCode === 1);
    assert.match(captured.stderr, /Usage: native-test-report\.cjs LABEL ARTIFACT_DIRECTORY -- NODE_TEST_ARGUMENTS/);
    assert.equal(w.calls.length, 0);
  } finally {
    process.exitCode = undefined;
  }
}));

test('main runs the native test through the process streams and sets the exit code from the result', () => withWorld(
  {stdout: ['from child\n'], spec: 'main spec\n', code: 0}, async w => {
    const captured = captureStreams();
    process.exitCode = undefined;
    try {
      runAsMain([process.execPath, reporter, 'native', ARTIFACTS, '--', '--test', 'x.test.cjs']);
      await until(() => process.exitCode === 0);
      assert.match(captured.stdout, /from child/);
      assert.match(captured.stdout, /Native tests passed\./);
      assert.equal(w.calls[0].argv.at(-1), 'x.test.cjs');
    } finally {
      process.exitCode = undefined;
    }
  }));

test('main re-raises a forwarded signal on its own process so the exit status is the signal', () => withWorld(
  {manual: true}, async () => {
    const captured = captureStreams();
    const killed = [];
    mock.method(process, 'kill', (pid, signal) => {killed.push([pid, signal]);});
    runAsMain([process.execPath, reporter, 'native', ARTIFACTS, '--', '--test', 'y.test.cjs']);
    process.emit('SIGTERM');
    await until(() => killed.length === 1);
    assert.deepEqual(killed, [[process.pid, 'SIGTERM']]);
    assert.match(captured.stderr, /Native tests failed \(SIGTERM\)/);
  }));
