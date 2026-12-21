'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const changed = require('./coverage-changed.cjs');
const {validateConfig} = require('./config.cjs');
const valid = require('../examples/colombo.json');

// git is an in-memory fake: no unit test spawns a real process.
const {install, sh} = require('../test/fake-git.cjs');

// A git repository whose `main` holds `base` and whose HEAD holds `head` (file name -> text).
function repository(base, head, run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-changed-')));
  const restore = install();
  try {
    sh(directory, 'git', 'init', '-q', '-b', 'main');
    sh(directory, 'git', 'config', 'user.email', 'a@example.test');
    sh(directory, 'git', 'config', 'user.name', 'A');
    const apply = files => {
      for (const [name, text] of Object.entries(files)) {
        if (text === null) fs.rmSync(path.join(directory, name));
        else {
          fs.mkdirSync(path.dirname(path.join(directory, name)), {recursive: true});
          fs.writeFileSync(path.join(directory, name), text);
        }
      }
      sh(directory, 'git', 'add', '-A');
      sh(directory, 'git', 'commit', '-q', '-m', 'x');
    };
    apply(base);
    apply(head);
    return run(directory);
  } finally {
    restore();
    fs.rmSync(directory, {recursive: true, force: true});
  }
}

test('the mode defaults to exact, is validated, and selects wording without altering the default text', () => {
  assert.equal(changed.modeOf(undefined), 'exact');
  assert.equal(changed.modeOf({}), 'exact');
  assert.equal(changed.modeOf({coverage: {mode: 'changed_lines'}}), 'changed_lines');
  assert.equal(changed.requirement({}).full, 'exact 100% line and branch coverage');
  assert.equal(changed.requirement({}).waiting, 'exact 100% coverage');
  assert.equal(changed.requirement({}).brief, 'exact coverage');
  assert.match(changed.requirement({coverage: {mode: 'changed_lines'}}).full, /changed lines and branches/);
  for (const mode of ['exact', 'changed_lines']) assert.deepEqual(validateConfig({...valid, coverage: {mode}}).coverage, {mode});
  assert.equal(validateConfig(valid).coverage, undefined);
  for (const coverage of [null, [], 'changed_lines', {}, {mode: 'all'}, {mode: 'exact', extra: 1}, {mode: 7}]) {
    assert.throws(() => validateConfig({...valid, coverage}), /coverage\.mode/);
  }
});

test('diffs yield added and modified lines only and reject what cannot be read exactly', () => {
  const text = ['diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -1,2 +3,2 @@', '-x', '-w', '+y', '+v', '@@ -9 +11 @@', '-a', '+z', '@@ -20,2 +20,0 @@', '-p', '-o',
    'diff --git a/gone.js b/gone.js', '--- a/gone.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-q', ''].join('\n');
  assert.deepEqual([...changed.parseDiff(text)], [['a.js', new Set([3, 4, 11])]]);
  assert.deepEqual([...changed.parseDiff('')], []);
  // A path with a space carries a trailing tab; an added line that looks like a header stays content.
  const spaced = ['--- a/my file.ts\t', '+++ b/my file.ts\t', '@@ -1,2 +1,3 @@', '-old', '-x', '++ b/sneaky.ts', '+++ b/other.ts', '\\ No newline at end of file',
    '+more', '@@ -9,0 +12,1 @@', '+last', ''].join('\n');
  assert.deepEqual([...changed.parseDiff(spaced)], [['my file.ts', new Set([1, 2, 3, 12])]]);
  assert.throws(() => changed.parseDiff('+++ "b/odd\\tname.js"\n@@ -1 +1 @@\n'), /quoted path/);
  assert.throws(() => changed.parseDiff('+++ b/a.js\n@@ nonsense @@\n'), /Malformed diff hunk/);
});

test('baseline totals are validated and compared exactly', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-baseline-'));
  try {
    const file = path.join(temp, 'base.json');
    const read = value => {fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return changed.readBaseline(file);};
    assert.deepEqual(read({lines: [10, 6], branches: [0, 0]}), {lines: [10, 6], branches: [0, 0]});
    assert.throws(() => changed.readBaseline(path.join(temp, 'missing.json')), /readable JSON baseline/);
    for (const value of ['{', '[]', {lines: [1, 1]}, {lines: [1, 1], branches: [1, 1], extra: 1}, {lines: 'x', branches: [1, 1]},
      {lines: [1, 1, 1], branches: [1, 1]}, {lines: [1.5, 1], branches: [1, 1]}, {lines: [-1, 0], branches: [1, 1]},
      {lines: [2, 3], branches: [1, 1]}, {lines: [2, -1], branches: [1, 1]}]) {
      assert.throws(() => read(value), /baseline/);
    }
  } finally {fs.rmSync(temp, {recursive: true, force: true});}
});

const detail = (lines, branches = []) => new Map([['/w/a.js', {lines: new Map(lines), branches}]]);
const baseline = {lines: [10, 5], branches: [4, 2]};
const enforce = (options) => changed.enforceChanged({directory: '/w', baseline, totals: {lines: [10, 5], branches: [4, 2]},
  changed: new Map([['/w/a.js', new Set([2, 3])], ['/w/other.js', new Set([1])]]), ...options});

test('every changed line and branch must be covered and totals must not regress', () => {
  const lines = [[1, false], [2, true], [3, true]];
  const branches = [{from: 2, to: 2, covered: true}, {from: 9, to: 9, covered: false}, {from: 1, to: 3, covered: true}];
  assert.deepEqual(enforce({detail: detail(lines, branches)}), {lines: [2, 2], branches: [2, 2]});
  assert.deepEqual(enforce({detail: detail([[1, false]]), changed: new Map([['/w/a.js', new Set([7])]])}), {lines: [0, 0], branches: [0, 0]});
  assert.throws(() => enforce({detail: detail([[2, false], [3, true]], branches)}), /lines: 1 changed uncovered; uncovered: a\.js:2 line$/);
  assert.throws(() => enforce({detail: detail(lines, [{from: 3, to: 5, covered: false}])}), /branches: 1 changed uncovered; uncovered: a\.js:3 branch$/);
  assert.throws(() => enforce({detail: detail(lines), totals: {lines: [10, 4], branches: [4, 2]}}), /lines: repository-wide coverage fell below the base revision \(base 5\/10, now 4\/10\)/);
  assert.throws(() => enforce({detail: detail(lines), totals: {lines: [10, 5], branches: [8, 3]}}), /branches: repository-wide coverage fell below the base revision \(base 2\/4, now 3\/8\)/);
  assert.deepEqual(enforce({detail: detail(lines), totals: {lines: [20, 11], branches: [4, 3]}}), {lines: [2, 2], branches: [0, 0]});
  const many = Array.from({length: 25}, (_, index) => [index + 1, false]);
  assert.throws(() => enforce({detail: detail(many), changed: new Map([['/w/a.js', new Set(many.map(([line]) => line))]])}), /a\.js:20 line, \.\.\.$/);
});

// ---- adapters expose per-line detail and the gate applies it ----

function ts(run) {
  return repository({'src/a.ts': 'const a = 1;\nconst b = a ? 1 : 2;\n', 'README.md': 'x\n'}, {'src/a.ts': 'const a = 1;\nconst b = a ? 3 : 2;\n'}, directory => {
    sh(directory, 'git', 'branch', 'base', 'HEAD~1');
    const baselineFile = path.join(directory, 'base.json');
    fs.writeFileSync(baselineFile, JSON.stringify({lines: [2, 2], branches: [2, 2]}));
    return run({directory, baselineFile, source: path.join(directory, 'src/a.ts'), report: path.join(directory, 'cov.json')});
  });
}

// Guard: the gate reads `.clouseau-local.json` itself (loadRecipe, for plan, totals-plan, changed-plan and declared-plan) on
// the base branch's file in consumer CI. Every documented optional field must change nothing for any of them, and an unknown
// field must still fail every one with the recipe error. The samples are the shared list (test/local-optional-keys.cjs).
