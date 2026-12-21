'use strict';
// Integration (real node process; no workflow runs it): bin/coverage-gate.cjs is a working command line.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FIXTURES = path.join(__dirname, '..', 'test/fixtures/cobertura');

test('the real command line reads XML as text and enforces exact counts', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-cobertura-')));
  try {
    fs.cpSync(path.join(FIXTURES, 'app'), directory, {recursive: true});
    fs.copyFileSync(path.join(FIXTURES, 'full.xml'), path.join(directory, 'full.xml'));
    fs.copyFileSync(path.join(FIXTURES, 'partial.xml'), path.join(directory, 'partial.xml'));
    const cli = (...args) => cp.spawnSync(process.execPath, [path.join(__dirname, '../bin/coverage-gate.cjs'), ...args], {cwd: directory, encoding: 'utf8'});
    const check = cli('check', 'full.xml', 'src', 'cobertura');
    assert.equal(check.status, 0, check.stderr);
    assert.equal(check.stdout, 'lines: 4/4\nbranches: 2/2\n');
    const partial = cli('check', 'partial.xml', 'src', 'cobertura');
    assert.equal(partial.status, 1);
    assert.match(partial.stderr, /require exactly 100%/);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
