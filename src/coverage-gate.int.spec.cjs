'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');

const GO_FIXTURES = path.join(__dirname, '..', 'test', 'fixtures', 'go');
const withGoTree = run => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-go-coverage-')));
  try {
    fs.cpSync(path.join(GO_FIXTURES, 'app'), directory, {recursive: true});
    return run(directory);
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
};
const messages = (run, pattern) => assert.throws(run, pattern);

// Integration test: runs a real Go toolchain to validate generated coverage output.
test('real go test output measures a changed tree and the gate follows real execution', {skip: require('node:child_process').spawnSync('go', ['version']).status !== 0}, () => withGoTree(directory => {
  const {spawnSync} = require('node:child_process');
  fs.writeFileSync(path.join(directory, 'service_test.go'), 'package app\n\nimport "testing"\n\nfunc TestChoose(t *testing.T) {\n\tif Choose(true) != 1 {\n\t\tt.Fatal("x")\n\t}\n}\n');
  for (const name of ['util', 'idle']) {
    fs.writeFileSync(path.join(directory, name, `${name}_test.go`), `package ${name}\n\nimport "testing"\n\nfunc TestNothing(t *testing.T) {}\n`);
  }
  const run = spawnSync('go', ['test', '-covermode=set', '-coverpkg=./...', '-coverprofile=cover.out', './...'], {cwd: directory, encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const counts = gate.measure(fs.readFileSync(path.join(directory, 'cover.out'), 'utf8'), directory, 'go', directory);
  assert.ok(counts.lines[0] > counts.lines[1] && counts.lines[1] > 0);
  messages(() => gate.check(fs.readFileSync(path.join(directory, 'cover.out'), 'utf8'), directory, 'go', directory), /uncovered/);
}));
