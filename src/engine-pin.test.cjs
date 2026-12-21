'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const pinning = require('./engine-pin.cjs');
const {engineDigest} = require('./local-version.cjs');

// Unit tests: git and the engine process are mocked. The same behavior against a real git cache and real `node` engines is
// checked by src/engine-pin.int.spec.cjs, which no CI workflow runs.
const write = (filename, text) => { fs.mkdirSync(path.dirname(filename), {recursive: true}); fs.writeFileSync(filename, text); };

// A cache laid out as scripts/install-agent leaves it (a source.git directory and a checkout per revision), with git answered
// from `state`: the checkout's HEAD, its porcelain status and its common git directory.
function mockedCache(root, run) {
  const sha = 'a'.repeat(40);
  const cache = path.join(root, 'cache'), checkout = path.join(cache, 'revisions', sha);
  fs.mkdirSync(path.join(cache, 'source.git'), {recursive: true});
  for (const name of ['action.yml', 'src/a.cjs', 'policy/p.md', 'bin/clouseau.cjs', 'skills/clouseau/SKILL.md', 'scripts/s.sh']) write(path.join(checkout, name), name);
  const state = {head: sha, status: '', common: path.join(cache, 'source.git')};
  const calls = [];
  const original = cp.execFileSync;
  cp.execFileSync = (program, args) => {
    assert.equal(program, 'git');
    calls.push(args);
    assert.equal(args[1], checkout);
    const command = args.slice(2).join(' ');
    if (command === 'rev-parse --path-format=absolute --git-common-dir') return `${state.common}\n`;
    if (command === 'rev-parse HEAD') return `${state.head}\n`;
    if (command === 'status --porcelain') return state.status;
    throw new Error(`unexpected git ${command}`);
  };
  try {return run({cache, checkout, state, calls, pin: {reviewer_sha: sha, reviewer_digest: engineDigest(checkout)}});} finally {cp.execFileSync = original;}
}

// A stand-in for spawnSync that runs `script` (the engine's bin/clouseau.cjs) with a captured stdout, stderr and exit code.
const engine = (calls, answer) => (program, args, options) => {
  calls.push({program, args, options});
  return answer(args.slice(1));
};

test('a pin is private, validated and removable', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-pin-'));
  try {
    const key = pinning.pinKey({head: 'a'});
    assert.equal(pinning.readPin(state, key), null);
    pinning.writePin(state, key, {sha: 'a'.repeat(40), digest: 'b'.repeat(64)});
    assert.deepEqual(pinning.readPin(state, key), {reviewer_sha: 'a'.repeat(40), reviewer_digest: 'b'.repeat(64)});
    assert.equal(fs.statSync(path.join(state, 'pins', `${key}.json`)).mode & 0o077, 0);
    pinning.clearPin(state, key); assert.equal(pinning.readPin(state, key), null);
    write(path.join(state, 'pins', `${key}.json`), JSON.stringify({reviewer_sha: 'x', reviewer_digest: 'y'}));
    assert.throws(() => pinning.readPin(state, key), /Invalid engine pin.*--engine latest/);
    write(path.join(state, 'pins', `${key}.json`), JSON.stringify({reviewer_sha: 'a'.repeat(40), reviewer_digest: 'b'.repeat(64), notified: 'x'}));
    assert.throws(() => pinning.readPin(state, key), /Invalid engine pin/);
  } finally {fs.rmSync(state, {recursive: true, force: true});}
});

test('a pinned engine that cannot even start is a failure, not a result', () => {
  assert.throws(() => pinning.execute('/nonexistent-clouseau-engine', ['review'], () => ({status: null})), /status null/);
});

test('the newer-engine notice is owed once per newer revision, then remembered in the pin', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-pin-notice-'));
  try {
    const key = pinning.pinKey({head: 'n'});
    pinning.writePin(state, key, {sha: 'a'.repeat(40), digest: 'b'.repeat(64)});
    const pin = pinning.readPin(state, key);
    assert.equal(pinning.noticeOwed(pin, 'c'.repeat(40)), true);
    pinning.markNotified(state, key, pin, 'c'.repeat(40));
    const noted = pinning.readPin(state, key);
    assert.deepEqual(noted, {reviewer_sha: 'a'.repeat(40), reviewer_digest: 'b'.repeat(64), notified: 'c'.repeat(40)});
    assert.equal(fs.statSync(path.join(state, 'pins', `${key}.json`)).mode & 0o077, 0);
    assert.equal(pinning.noticeOwed(noted, 'c'.repeat(40)), false, 'the same newer revision is not announced again');
    assert.equal(pinning.noticeOwed(noted, 'd'.repeat(40)), true, 'a revision newer still is');
  } finally {fs.rmSync(state, {recursive: true, force: true});}
});

test('only an unmodified checkout the installer made from its own source, with the recorded bytes, is runnable (mocked git)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-pin-cache-'));
  try {
    mockedCache(root, ({cache, checkout, state, calls, pin}) => {
      assert.equal(pinning.verifiedRevision(cache, pin), checkout);
      assert.deepEqual(calls.map(args => args.slice(2).join(' ')), ['rev-parse --path-format=absolute --git-common-dir', 'rev-parse HEAD', 'status --porcelain']);
      assert.throws(() => pinning.verifiedRevision(cache, {...pin, reviewer_sha: 'c'.repeat(40)}), /not in the local cache.*--engine latest/);
      assert.throws(() => pinning.verifiedRevision(cache, {...pin, reviewer_digest: 'd'.repeat(64)}), /different from the verified engine bytes/);
      // A checkout that is not a worktree of the cached source (another common git directory) is refused even if it is clean.
      fs.mkdirSync(path.join(root, 'clone.git'));
      state.common = path.join(root, 'clone.git');
      assert.throws(() => pinning.verifiedRevision(cache, pin), /not an unmodified installation/);
      state.common = path.join(cache, 'source.git');
      assert.equal(pinning.verifiedRevision(cache, pin), checkout);
      // A modified or wrong-revision checkout is refused.
      state.status = ' M src/a.cjs\n';
      assert.throws(() => pinning.verifiedRevision(cache, pin), /not an unmodified installation/);
      state.status = '';
      state.head = 'b'.repeat(40);
      assert.throws(() => pinning.verifiedRevision(cache, pin), /not an unmodified installation/);
    });
  } finally {fs.rmSync(root, {recursive: true, force: true});}
});

test('a continuation is re-executed verbatim on the pinned engine, without the escape flag (mocked spawn)', () => {
  assert.deepEqual(pinning.argvFor({command: 'review', directory: '/r', engine: 'latest', agent: 'claude'}), ['review', '--directory', '/r', '--agent', 'claude']);
  for (const [status, ok] of [[0, true], [2, true], [3, true], [1, false]]) {
    const calls = [];
    const spawn = engine(calls, argv => ({status, stdout: JSON.stringify({argv}), stderr: ''}));
    if (ok) assert.deepEqual(pinning.execute('/engine', ['review', '--agent', 'claude'], spawn), {argv: ['review', '--agent', 'claude']});
    else assert.throws(() => pinning.execute('/engine', ['review'], spawn), /Pinned Clouseau engine failed \(status 1\)/);
    assert.deepEqual(calls[0].program, 'node');
    assert.deepEqual(calls[0].args[0], path.join('/engine', 'bin/clouseau.cjs'));
    assert.deepEqual(calls[0].options, {encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe']});
  }
  // Without a runner, execute uses child_process.spawnSync (mocked here).
  const original = cp.spawnSync; const calls = [];
  cp.spawnSync = engine(calls, argv => ({status: 0, stdout: JSON.stringify({argv}), stderr: ''}));
  try {assert.deepEqual(pinning.execute('/engine', ['review']), {argv: ['review']});} finally {cp.spawnSync = original;}
  assert.equal(calls.length, 1);
});

test('a failing pinned engine is reported with its own message, and a working one keeps its warnings visible (mocked spawn)', () => {
  const original = process.stderr.write; const written = [];
  try {
    const failing = stderr => engine([], () => ({status: 1, stdout: '', stderr}));
    assert.throws(() => pinning.execute('/engine', ['review'], failing('Usage: clouseau <command>\nunknown option --bogus\n')), error => {
      assert.match(error.message, /^Pinned Clouseau engine failed \(status 1\): Usage: clouseau <command>\nunknown option --bogus$/);
      return true;
    });
    // A long message keeps its end, where the cause is.
    assert.throws(() => pinning.execute('/engine', ['review'], failing('x'.repeat(5000) + 'the real cause')), error => {
      assert.ok(error.message.endsWith('the real cause')); assert.ok(error.message.length < 2100); return true;
    });
    // An engine that cannot start says why.
    assert.throws(() => pinning.execute('/engine', ['review'], () => ({status: null, error: new Error('spawn node ENOENT')})), /status null\): spawn node ENOENT/);
    // Warnings of a successful run still reach the person, and the result is still the engine's stdout.
    process.stderr.write = text => {written.push(String(text)); return true;};
    assert.deepEqual(pinning.execute('/engine', ['review'], engine([], () => ({status: 0, stdout: '{"ok":true}', stderr: 'notice: something'}))), {ok: true});
    process.stderr.write = original;
    assert.deepEqual(written, ['notice: something']);
  } finally {process.stderr.write = original;}
});

test('the engine is given exactly the argv a refresh continuation sends (mocked spawn)', () => {
  // What the continuation used to send for a refresh carries no command; the command sent now is the user's own.
  const old = pinning.argvFor({directory: '/r', base: 'origin/main', 'request-file': '/q', harness: undefined, agent: 'claude'});
  assert.deepEqual(old, [undefined, '--directory', '/r', '--base', 'origin/main', '--request-file', '/q', '--harness', undefined, '--agent', 'claude']);
  const calls = [];
  const spawn = engine(calls, () => ({status: 1, stdout: '', stderr: '--pr takes a pull request number\n'}));
  assert.throws(() => pinning.execute('/engine', pinning.argvFor({command: 'refresh', pr: 'x', engine: 'latest'}), spawn),
    /Pinned Clouseau engine failed \(status 1\): --pr takes a pull request number/);
  assert.deepEqual(calls[0].args.slice(1), ['refresh', '--pr', 'x']);
});
