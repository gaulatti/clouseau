'use strict';
// Runs the documented Swift recipe with the installed toolchain (docs/swift-coverage.md). It needs macOS with Swift and llvm-cov, starts
// real processes, and is not invoked by any workflow; the unit tests in coverage-swift.test.cjs measure the committed reports instead.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');

const fixtures = path.join(__dirname, '..', 'test', 'fixtures', 'swift');
const SWIFT = ['.swift'];

function withPackage(run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-swift-')));
  try {
    fs.cpSync(path.join(fixtures, 'pkg'), directory, {recursive: true});
    return run(directory);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
}

const measure = (text, directory, source, notes) => gate.counters(text, source, 'lcov', directory, undefined, {suffixes: SWIFT, notes});

const toolchain = cp.spawnSync('xcrun', ['--find', 'llvm-cov'], {encoding: 'utf8'}).status === 0 && cp.spawnSync('swift', ['--version']).status === 0;

test('the documented recipe, run with the installed Swift toolchain, yields the committed measurements', {skip: !toolchain}, () => withPackage(directory => {
  const run = (...argv) => cp.execFileSync(argv[0], argv.slice(1), {cwd: directory, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe']});
  const export_ = () => {
    run('swift', 'test', '--enable-code-coverage');
    const products = path.dirname(path.dirname(run('swift', 'test', '--show-codecov-path').trim().split('\n').pop()));
    const bundle = fs.readdirSync(products).find(name => name.endsWith('.xctest'));
    const executable = path.join(products, bundle, 'Contents', 'MacOS', path.basename(bundle, '.xctest'));
    return run('xcrun', 'llvm-cov', 'export', '-format=lcov', `-instr-profile=${path.join(products, 'codecov', 'default.profdata')}`, executable);
  };
  assert.deepEqual(measure(export_(), directory, 'Sources'), {lines: [9, 9], branches: [0, 0]});
}));
