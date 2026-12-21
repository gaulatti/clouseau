'use strict';
// Filesystem/process scenarios are preserved in coverage-gate-filesystem.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const path = require('node:path');

const gate = require('./coverage-gate.cjs');

const cwd = process.cwd();

const messages = (run, expected) => assert.throws(run, expected);

const llvm = ({lines = 10, coveredLines = 10, branches = 4, coveredBranches = 4, filename = path.resolve('src/main.rs')} = {}) => ({
  type: 'llvm.coverage.json.export',
  data: [{files: [{filename, summary: {lines: {count: lines, covered: coveredLines}, branches: {count: branches, covered: coveredBranches}}}]}]});

const checkLlvm = (report, source = 'src') => gate.check(report, source, 'llvm', cwd);

test('mode loads trusted configuration through mocked reads and reports invalid input', t => {
  const fs = require('node:fs');
  const valid = require('../examples/colombo.json');
  // Load modules before replacing readFileSync so the mock only handles configuration data.
  require('./config.cjs');
  const filename = path.resolve('/virtual/clouseau', 'config.json');
  let contents;
  t.mock.method(fs, 'readFileSync', (name, encoding) => {
    assert.equal(name, filename);
    assert.equal(encoding, 'utf8');
    return contents;
  });
  const run = () => {
    const out = [], err = [];
    const status = gate.main(['mode', 'config.json'], {cwd: path.dirname(filename),
      stdout: text => out.push(text), stderr: text => err.push(text)});
    return {status, out, err};
  };
  contents = JSON.stringify(valid);
  assert.deepEqual(run(), {status: 0, out: ['exact\n'], err: []});
  for (const mode of ['changed_lines', 'declared']) {
    contents = JSON.stringify({...valid, coverage: {mode}});
    assert.deepEqual(run(), {status: 0, out: [`${mode}\n`], err: []});
  }
  contents = '{}';
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.deepEqual(invalid.out, []);
  assert.match(invalid.err.join(''), /Coverage gate failed: Invalid Clouseau configuration/);
});

test('exact LLVM coverage passes and partial native counts stay measurable without passing the gate', () => {
  assert.deepEqual(checkLlvm(llvm()), {lines: [10, 10], branches: [4, 4]});
  const partial = llvm({coveredLines: 7, coveredBranches: 1});
  assert.deepEqual(gate.measure(partial, 'src', 'llvm', cwd), {lines: [10, 7], branches: [4, 1]});
  messages(() => checkLlvm(partial), /3 uncovered/);
  const branchless = llvm({branches: 0, coveredBranches: 0});
  assert.deepEqual(gate.measure(branchless, 'src', 'llvm', cwd), {lines: [10, 10], branches: [0, 0]});
  messages(() => checkLlvm(branchless), /No branches measured/);
  messages(() => checkLlvm(llvm({lines: 1000000, coveredLines: 999999})), /1 uncovered/);
  messages(() => checkLlvm(llvm({coveredBranches: 3})), /branches: 1 uncovered/);
  messages(() => checkLlvm(llvm({lines: 0, coveredLines: 0})), /No lines measured/);
  messages(() => gate.measure(llvm({lines: 0, coveredLines: 0}), 'src', 'llvm', cwd), /No lines measured/);
});

test('missing, empty and malformed LLVM exports and counts fail closed', () => {
  for (const value of [{}, [], null, {type: 'llvm.coverage.json.export'}, {type: 'llvm.coverage.json.export', data: []}]) {
    messages(() => checkLlvm(value), /Expected an LLVM|Coverage data is missing/);
  }
  for (const files of [[], null, 'files']) {
    const value = llvm(); value.data[0].files = files;
    messages(() => checkLlvm(value), /Per-file coverage is missing/);
  }
  messages(() => checkLlvm({type: 'llvm.coverage.json.export', data: [null]}), /Per-file coverage is missing/);
  const missing = llvm(); delete missing.data[0].files[0].summary.branches;
  messages(() => checkLlvm(missing), /Missing integer branches/);
  const noSummary = llvm(); delete noSummary.data[0].files[0].summary;
  messages(() => checkLlvm(noSummary), /Missing integer lines/);
  for (const [count, covered] of [[-1, 0], [1, 2], [1, -1], [true, 1], ['1', 1]]) {
    const value = llvm(); value.data[0].files[0].summary.lines = {count, covered};
    assert.throws(() => checkLlvm(value), /Missing integer lines|Invalid lines/);
  }
});

test('LLVM dependency and external sources cannot mask application gaps or replace it', () => {
  const value = llvm({coveredLines: 9});
  for (const dependency of ['vendor/library/src/lib.rs', '.cargo/registry/src/lib.rs']) {
    value.data[0].files.push({...value.data[0].files[0], filename: path.resolve('src', dependency),
      summary: {lines: {count: 1000000, covered: 1000000}, branches: {count: 1, covered: 1}}});
  }
  messages(() => checkLlvm(value), /lines: 1 uncovered/);
  messages(() => checkLlvm(llvm({filename: '/another/repo/src/main.rs'})), /No application source/);
  messages(() => checkLlvm(llvm({filename: 5})), /No application source/);
  const anonymous = llvm(); delete anonymous.data[0].files[0].filename;
  messages(() => checkLlvm(anonymous), /No application source/);
  messages(() => checkLlvm(llvm({filename: path.resolve('application/service.py')})), /No application source/);
  assert.deepEqual(checkLlvm(llvm({filename: path.resolve('application/service.py')}), 'application'), {lines: [10, 10], branches: [4, 4]});
});

test('an unknown coverage format fails closed', () => {
  messages(() => gate.counters({}, 'src', 'percentages', cwd), /Unknown coverage format/);
});
