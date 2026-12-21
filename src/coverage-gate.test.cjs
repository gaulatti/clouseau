'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');
const {loadReport, realPath, isInside} = require('./coverage-util.cjs');
const {inventory} = require('./coverage-coveragepy.cjs');

// The coverage.py reports below are format-3 branch-aware measurements of the small Python trees
// the tests write. They are built inline, so these unit tests read no committed report or profile.
const pyEntry = ({executed = [], missing = [], excluded = [], taken = [], untaken = [], summary = {}} = {}) => ({
  excluded_lines: excluded, executed_branches: taken, missing_branches: untaken, executed_lines: executed, missing_lines: missing,
  summary: {covered_branches: taken.length, covered_lines: executed.length, excluded_lines: excluded.length,
    missing_branches: untaken.length, missing_lines: missing.length, num_branches: taken.length + untaken.length,
    num_partial_branches: untaken.filter(([origin]) => executed.includes(origin)).length,
    num_statements: executed.length + missing.length, ...summary},
});
const pyReport = (files, meta = {}) => ({
  files: {'__init__.py': pyEntry(), ...files},
  meta: {branch_coverage: true, format: 3, show_contexts: false, version: '7.13.0', ...meta},
});
const SERVICE = () => pyEntry({executed: [1, 2, 3, 4], taken: [[2, 3], [2, 4]]});
const PY_REPORTS = {
  full: () => pyReport({'service.py': SERVICE()}),
  partial: () => pyReport({'service.py': pyEntry({executed: [1, 2, 3], missing: [4], taken: [[2, 3]], untaken: [[2, 4]]})}),
  unloaded: () => pyReport({'service.py': SERVICE(), 'unloaded.py': pyEntry({missing: [1, 2]})}),
  nobranch: () => pyReport({'service.py': pyEntry({executed: [1, 2, 3, 4]})}, {branch_coverage: false}),
  'exclude-line': () => pyReport({'service.py': pyEntry({executed: [1, 2, 3], excluded: [4]})}),
  'exclude-partial': () => pyReport({'service.py': pyEntry({executed: [1, 2, 3], missing: [4], taken: [[2, 3]], summary: {covered_branches: 2, num_branches: 2}})}),
  loop: () => pyReport({'service.py': SERVICE(), 'loop.py': pyEntry({executed: [1, 2, 3, 4], taken: [[2, -1], [2, 3], [3, 2], [3, 4]]})}),
  documented: () => pyReport({'service.py': SERVICE(), 'documented.py': pyEntry({executed: [1, 2], summary: {num_statements: 1, covered_lines: 1}})}),
  'launch-full': () => pyReport({'service.py': SERVICE(), launch: pyEntry({executed: [2, 3, 4, 5], taken: [[3, 4], [3, 5]]})}),
  'launch-partial': () => pyReport({'service.py': SERVICE(), launch: pyEntry({executed: [2, 3, 4], missing: [5], taken: [[3, 4]], untaken: [[3, 5]]})}),
};
const inlineReport = name => PY_REPORTS[name]();
const SOURCE = 'def choose(ok):\n    if ok:\n        return 1\n    return 0\n';
const LOOP = 'def walk(items):\n    for item in items:\n        if item:\n            return item\n';
const cwd = process.cwd();

const checkPy = (report, root, at = root) => gate.check(report, root, 'coveragepy', at);
const messages = (run, expected) => assert.throws(run, expected);

// ---- LLVM and dispatch ----

const llvm = ({lines = 10, coveredLines = 10, branches = 4, coveredBranches = 4, filename = path.resolve('src/main.rs')} = {}) => ({
  type: 'llvm.coverage.json.export',
  data: [{files: [{filename, summary: {lines: {count: lines, covered: coveredLines}, branches: {count: branches, covered: coveredBranches}}}]}]});
const checkLlvm = (report, source = 'src') => gate.check(report, source, 'llvm', cwd);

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

// ---- strict JSON and path helpers ----

// The Go module and profiles below are the go test -coverpkg=./... -coverprofile output (Go 1.27.3)
// for that module, written inline. Profiles keep Go's repeated per-package-binary rows.
const GO_MODULE = {
  "go.mod": [
    "module example.com/fixture\n" +
    "\n" +
    "go 1.22\n"
  ].join(''),
  "service.go": [
    "package app\n" +
    "\n" +
    "// Choose returns one for a truthy value and zero otherwise.\n" +
    "func Choose(ok bool) int {\n" +
    "\tif ok {\n" +
    "\t\treturn 1\n" +
    "\t}\n" +
    "\treturn 0\n" +
    "}\n" +
    "\n" +
    "// Both has a short-circuit operand.\n" +
    "func Both(a, b bool) bool {\n" +
    "\treturn a && b\n" +
    "}\n"
  ].join(''),
  "idle/idle.go": [
    "package idle\n" +
    "\n" +
    "// Never is not loaded by any test.\n" +
    "func Never() int {\n" +
    "\treturn 1\n" +
    "}\n"
  ].join(''),
  "idle/types.go": [
    "package idle\n" +
    "\n" +
    "// Name has no executable statements.\n" +
    "type Name string\n"
  ].join(''),
  "util/util.go": [
    "package util\n" +
    "\n" +
    "// Pick selects a label.\n" +
    "func Pick(n int) string {\n" +
    "\tswitch n {\n" +
    "\tcase 1:\n" +
    "\t\treturn \"one\"\n" +
    "\tdefault:\n" +
    "\t\treturn \"many\"\n" +
    "\t}\n" +
    "}\n"
  ].join(''),
};
const GO_PROFILES = {
  "full-set": [
    "mode: set\n" +
    "example.com/fixture/service.go:5.2,5.8 1 0\n" +
    "example.com/fixture/service.go:6.3,7.1 1 0\n" +
    "example.com/fixture/service.go:8.2,8.10 1 0\n" +
    "example.com/fixture/service.go:13.2,14.1 1 0\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 1\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 0\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 0\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 0\n" +
    "example.com/fixture/service.go:5.2,5.8 1 1\n" +
    "example.com/fixture/service.go:6.3,7.1 1 1\n" +
    "example.com/fixture/service.go:8.2,8.10 1 1\n" +
    "example.com/fixture/service.go:13.2,14.1 1 1\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 0\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 0\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 0\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 0\n" +
    "example.com/fixture/service.go:5.2,5.8 1 0\n" +
    "example.com/fixture/service.go:6.3,7.1 1 0\n" +
    "example.com/fixture/service.go:8.2,8.10 1 0\n" +
    "example.com/fixture/service.go:13.2,14.1 1 0\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 0\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 1\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 1\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 1\n"
  ].join(''),
  "full-atomic": [
    "mode: atomic\n" +
    "example.com/fixture/service.go:5.2,5.8 1 2\n" +
    "example.com/fixture/service.go:6.3,7.1 1 1\n" +
    "example.com/fixture/service.go:8.2,8.10 1 1\n" +
    "example.com/fixture/service.go:13.2,14.1 1 2\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 0\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 0\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 0\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 0\n" +
    "example.com/fixture/service.go:5.2,5.8 1 0\n" +
    "example.com/fixture/service.go:6.3,7.1 1 0\n" +
    "example.com/fixture/service.go:8.2,8.10 1 0\n" +
    "example.com/fixture/service.go:13.2,14.1 1 0\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 0\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 2\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 1\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 1\n" +
    "example.com/fixture/service.go:5.2,5.8 1 0\n" +
    "example.com/fixture/service.go:6.3,7.1 1 0\n" +
    "example.com/fixture/service.go:8.2,8.10 1 0\n" +
    "example.com/fixture/service.go:13.2,14.1 1 0\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 1\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 0\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 0\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 0\n"
  ].join(''),
  "partial-count": [
    "mode: count\n" +
    "example.com/fixture/service.go:5.2,5.8 1 2\n" +
    "example.com/fixture/service.go:6.3,7.1 1 1\n" +
    "example.com/fixture/service.go:8.2,8.10 1 1\n" +
    "example.com/fixture/service.go:13.2,14.1 1 2\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 0\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 0\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 0\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 0\n" +
    "example.com/fixture/util/util.go:5.2,5.11 1 0\n" +
    "example.com/fixture/util/util.go:7.3,7.15 1 0\n" +
    "example.com/fixture/util/util.go:9.3,9.16 1 0\n" +
    "example.com/fixture/idle/idle.go:5.2,6.1 1 0\n"
  ].join(''),
};
const inlineProfile = name => GO_PROFILES[name];
const checkGo = (report, directory) => gate.check(report, directory, 'go', directory);
