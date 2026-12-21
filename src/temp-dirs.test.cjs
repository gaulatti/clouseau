'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const temp = require('./temp-dirs.cjs');
const attestation = require('./verification-attestation.cjs');
const {digest} = require('./acceptance.cjs');
const {askHarness} = require('./local-harness.cjs');

const recipe = {version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['run', 'tests']],
  coverage: [{format: 'lcov', report: 'cov/lcov.info', source_directory: 'src', source_suffixes: ['.rs']}]};
const DAY = 24 * 60 * 60 * 1000;

function scratch(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-temp-test-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

// Runs `body` with the system temp directory and the home directory pointed at empty private ones and returns
// what was left in the temp directory and in the work directory under that home.
async function leftBehind(t, body) {
  const root = scratch(t);
  const home = scratch(t);
  const previous = {TMPDIR: process.env.TMPDIR, HOME: process.env.HOME};
  process.env.TMPDIR = root; process.env.HOME = home;
  try {await body();} finally {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  const work = path.join(home, '.local/share/clouseau/work');
  return [...fs.readdirSync(root), ...(fs.existsSync(work) ? fs.readdirSync(work).map(name => `work/${name}`) : [])];
}

function old(directory, ageMs = 2 * DAY) {
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(directory, when, when);
}

test('create returns a private directory under the temp directory and dispose removes it, twice without error', t => {
  const root = scratch(t);
  const previous = process.env.TMPDIR; process.env.TMPDIR = root;
  t.after(() => {if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous;});
  const directory = temp.create('clouseau-base-');
  assert.equal(path.dirname(directory), root);
  assert.match(path.basename(directory), temp.OWNED);
  fs.writeFileSync(path.join(directory, 'file'), 'x');
  temp.dispose(directory);
  assert.equal(fs.existsSync(directory), false);
  temp.dispose(directory);
  temp.dispose('not\0valid');
});

test('the state and work directories live under the home directory, never under the system temp directory', t => {
  // The real temp and home directories depend on the machine (TMPDIR may sit above HOME), so both are mocked.
  const home = '/clouseau-home';
  const tmp = '/clouseau-tmp';
  t.mock.method(os, 'homedir', () => home);
  t.mock.method(os, 'tmpdir', () => tmp);
  t.mock.method(fs, 'realpathSync', target => (target === tmp ? '/clouseau-private-tmp' : target));
  assert.equal(temp.stateDirectory(), path.join(home, '.local/share/clouseau'));
  assert.equal(temp.workDirectory(), path.join(home, '.local/share/clouseau/work'));
  assert.equal(temp.workDirectory('/state'), path.join('/state', 'work'));
  for (const directory of new Set([os.tmpdir(), fs.realpathSync(os.tmpdir())])) assert.ok(!temp.workDirectory().startsWith(directory + path.sep));
});

// The exit and signal listeners are registered once, on the first create, so a fresh module instance is loaded with
// process.on, process.exit and the filesystem mocked. Nothing real is signalled, spawned or removed.
test('the exit and signal listeners dispose live directories and end with the conventional status', t => {
  const listeners = new Map();
  t.mock.method(process, 'on', (event, listener) => { listeners.set(event, listener); return process; });
  const exits = [];
  t.mock.method(process, 'exit', code => { exits.push(code); });
  const made = [];
  const removed = [];
  let sequence = 0;
  t.mock.method(fs, 'mkdirSync', () => undefined);
  t.mock.method(fs, 'mkdtempSync', prefix => `${prefix}${String(sequence++).padStart(6, '0')}`);
  t.mock.method(fs, 'rmSync', target => { removed.push(target); });
  const file = require.resolve('./temp-dirs.cjs');
  const cached = require.cache[file];
  delete require.cache[file];
  t.after(() => { require.cache[file] = cached; });
  const fresh = require(file);
  const create = () => { const directory = fresh.create('clouseau-base-'); made.push(directory); return directory; };

  const first = create(); const second = create();
  assert.deepEqual([...listeners.keys()].sort(), ['SIGHUP', 'SIGINT', 'SIGTERM', 'exit']);
  listeners.get('SIGINT')();
  assert.deepEqual(exits, [130]);
  assert.deepEqual(removed, [first, second]);

  const third = create();
  listeners.get('exit')();
  assert.deepEqual(removed, [first, second, third]);

  for (const [signal, status] of [['SIGTERM', 143], ['SIGHUP', 129]]) {
    const directory = create();
    listeners.get(signal)();
    assert.equal(exits.at(-1), status, signal);
    assert.equal(removed.at(-1), directory, signal);
  }
  assert.deepEqual(exits, [130, 143, 129]);
  assert.equal(made.length, 5);
});

test('create under a stated root makes a missing root private and the directory inside it', t => {
  const root = path.join(scratch(t), 'state', 'work');
  const directory = temp.create('clouseau-base-', root);
  assert.equal(path.dirname(directory), root);
  assert.match(path.basename(directory), temp.OWNED);
  assert.equal(fs.statSync(root).mode & 0o777, 0o700);
  assert.equal(temp.create('clouseau-base-', root).startsWith(root + path.sep), true);
  temp.dispose(directory);
  assert.equal(fs.existsSync(directory), false);
});

test('sweepStale removes only owned directories older than a day and never follows a link', t => {
  const root = scratch(t);
  const make = name => {const directory = path.join(root, name); fs.mkdirSync(directory); fs.writeFileSync(path.join(directory, 'f'), 'x'); return directory;};
  const stale = ['clouseau-v8-AbC123', 'clouseau-v8-empty-xYz789', 'clouseau-base-aaaaaa', 'clouseau-harness-bbbbbb'].map(make);
  const fresh = make('clouseau-v8-fresh1'); const foreign = make('clouseau-record-abcdef'); const wrongTail = make('clouseau-v8-toolong1');
  const unregistered = make('clouseau-base-recent');
  const outside = scratch(t); fs.writeFileSync(path.join(outside, 'precious'), 'keep');
  fs.symlinkSync(outside, path.join(root, 'clouseau-v8-linked'));
  fs.writeFileSync(path.join(root, 'clouseau-v8-afile1'), 'x');
  for (const directory of [...stale, foreign, wrongTail]) old(directory);
  old(path.join(root, 'clouseau-v8-afile1'));
  fs.lutimesSync(path.join(root, 'clouseau-v8-linked'), new Date(0), new Date(0));
  const previous = process.env.TMPDIR; process.env.TMPDIR = root;
  const claimed = temp.create('clouseau-base-');
  process.env.TMPDIR = previous === undefined ? '' : previous; if (previous === undefined) delete process.env.TMPDIR;
  old(claimed);

  assert.equal(temp.sweepStale({root}), 4);
  for (const directory of stale) assert.equal(fs.existsSync(directory), false);
  for (const directory of [fresh, foreign, wrongTail, unregistered, claimed]) assert.equal(fs.existsSync(directory), true);
  assert.equal(fs.readFileSync(path.join(outside, 'precious'), 'utf8'), 'keep');
  assert.equal(fs.lstatSync(path.join(root, 'clouseau-v8-linked')).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(root, 'clouseau-v8-afile1')), true);
  temp.dispose(claimed);
  assert.equal(temp.sweepStale({root, now: Date.now() + 3 * DAY, maxAgeMs: DAY}), 2);
});

test('sweepStale ignores an unreadable temp directory and entries it cannot remove', t => {
  const root = scratch(t);
  assert.equal(temp.sweepStale({root: path.join(root, 'missing')}), 0);
  const stuck = path.join(root, 'clouseau-v8-stuck1'); fs.mkdirSync(stuck); fs.writeFileSync(path.join(stuck, 'f'), 'x');
  old(stuck); fs.chmodSync(root, 0o500);
  try {assert.equal(temp.sweepStale({root}), 0);} finally {fs.chmodSync(root, 0o700);}
  assert.equal(fs.existsSync(stuck), true);
});

test('a base revision that cannot be checked out leaves nothing in the temp or work directory', async t => {
  const left = await leftBehind(t, () => {
    const technical = {commands: [{argv: ['run', 'tests'], exit_code: 0}], verification_status: 'passed', local_config_digest: digest(recipe),
      coverage: {status: 'exact', passed: true, artifact_freshness: 'observed_current_run'}};
    assert.throws(() => attestation.evaluate({directory: '/x', config: recipe, technical, ciConfig: {coverage: {mode: 'changed_lines'}},
      baseSha: 'b'.repeat(40), verify: () => {}, exec: () => {throw new Error('no such revision');}}), /no such revision/);
  });
  assert.deepEqual(left, []);
});

test('a harness that fails leaves no temporary directory', async t => {
  const left = await leftBehind(t, async () => {
    await assert.rejects(askHarness({harness: 'claude', schema: {}, prompt: 'fixture', execute: async () => {throw new Error('transport down');}}), /transport down/);
  });
  assert.deepEqual(left, []);
});
