'use strict';
// Integration spec: the cases below run real Git in temporary repositories or otherwise need real files, so they are named by
// the integration convention and no CI workflow or script runs them. The CI unit counterparts stay in src/coverage-lcov-suffixes.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');

const sh = (cwd, ...argv) => cp.execFileSync(argv[0], argv.slice(1), {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});

// A committed repository: `base` on main, `head` on top of it.
function repository(base, head, run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-suffix-')));
  try {
    sh(directory, 'git', 'init', '-q', '-b', 'main');
    sh(directory, 'git', 'config', 'user.email', 'a@example.test');
    sh(directory, 'git', 'config', 'user.name', 'A');
    for (const files of [base, head]) {
      for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(directory, name)), {recursive: true});
        fs.writeFileSync(path.join(directory, name), text);
      }
      sh(directory, 'git', 'add', '-A');
      sh(directory, 'git', 'commit', '-q', '-m', 'x');
    }
    sh(directory, 'git', 'branch', 'base', 'HEAD~1');
    return run(directory);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
}

// llvm-cov export -format=lcov: absolute SF paths, DA lines, and BRF:0/BRH:0 with no BRDA records.
const swift = (file, hits = [1, 1, 1]) => ['TN:', `SF:${file}`, ...hits.map((count, index) => `DA:${index + 1},${count}`),
  'BRF:0', 'BRH:0', `LF:${hits.length}`, `LH:${hits.filter(Boolean).length}`, 'end_of_record', ''].join('\n');
const rust = (file, hits = [1, 1], branches = []) => ['SF:' + file, 'FN:1,main', 'FNDA:1,main', 'FNF:1', 'FNH:1',
  ...branches.map(([line, taken]) => `BRDA:${line},0,0,${taken}`), `BRF:${branches.length}`, `BRH:${branches.filter(([, taken]) => taken !== '-' && taken > 0).length}`,
  ...hits.map((count, index) => `DA:${index + 1},${count}`), `LF:${hits.length}`, `LH:${hits.filter(Boolean).length}`, 'end_of_record', ''].join('\n');

const SWIFT = ['.swift'];

const LIB = 'let a = 1\nlet b = 2\nlet c = 3\n';
const files = {'Sources/A.swift': LIB, '.github/x': '1'};

test('changed plans gate Swift lines, report branches as not measured, and the CLI mirrors the recipe', () => repository(
  files, {'Sources/A.swift': 'let a = 1\nlet b = 20\nlet c = 3\n'}, directory => {
    const write = (name, value) => fs.writeFileSync(path.join(directory, name), typeof value === 'string' ? value : JSON.stringify(value));
    const run = (...argv) => {
      let out = ''; let err = '';
      const status = gate.main(argv, {cwd: directory, stdout: text => {out += text;}, stderr: text => {err += text;}});
      return {status, out, err};
    };
    const source = path.join(directory, 'Sources/A.swift');
    const recipe = suffixes => ({version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['true']],
      coverage: [{format: 'lcov', report: 'llvm.lcov', source_directory: 'Sources', ...(suffixes ? {source_suffixes: suffixes} : {})}]});
    write('recipe.json', recipe(SWIFT));
    write('base.json', {lines: [3, 3], branches: [0, 0]});
    write('llvm.lcov', swift(source));
    const passed = run('changed-plan', 'recipe.json', '.', 'base', 'base.json');
    assert.equal(passed.status, 0, passed.err);
    assert.match(passed.out, /^changed lines: 1\/1\nchanged branches: 0\/0\nnote: coverage part 1 \(lcov, source Sources\): the lcov report has no BRDA records, so branches are not measured and only lines are gated\n$/);
    assert.match(run('totals-plan', 'recipe.json').err, /^note: coverage part 1 .*only lines are gated/);
    assert.equal(run('totals-plan', 'recipe.json').out, '{"lines":[3,3],"branches":[0,0]}\n');
    // The same gate through the single-report command line.
    assert.equal(run('changed-check', 'llvm.lcov', 'Sources', 'lcov', 'base', 'base.json', '--source-suffixes=.swift').out, passed.out.replace('coverage part 1 (lcov, source Sources): ', ''));
    assert.equal(run('totals', 'llvm.lcov', 'Sources', 'lcov', '--source-suffixes=.swift').out, '{"lines":[3,3],"branches":[0,0]}\n');
    assert.equal(run('declared-check', 'llvm.lcov', 'Sources', 'lcov', 'base', '--source-suffixes=.swift').status, 1);
    const exact = run('check', 'llvm.lcov', 'Sources', 'lcov', '--source-suffixes=.swift');
    assert.equal(exact.status, 1);
    assert.equal(exact.out, 'lines: 3/3\nbranches: 0/0\nnote: the lcov report has no BRDA records, so branches are not measured and only lines are gated\n');
    assert.match(exact.err, /No branches measured/);
    // An uncovered changed line fails with its file:line.
    write('llvm.lcov', swift(source, [1, 0, 1]));
    const failed = run('changed-plan', 'recipe.json', '.', 'base', 'base.json');
    assert.equal(failed.status, 1);
    assert.match(failed.err, /lines: 1 changed uncovered.*uncovered: Sources\/A\.swift:2 line/);
    // A declared source missing from the report fails; so does a recipe without the declaration.
    write('llvm.lcov', swift(path.join(directory, 'Sources/Other.swift')));
    assert.match(run('changed-plan', 'recipe.json', '.', 'base', 'base.json').err, /Unexpected or duplicate|Missing application source coverage/);
    write('recipe.json', recipe(undefined));
    write('llvm.lcov', swift(source));
    assert.match(run('changed-plan', 'recipe.json', '.', 'base', 'base.json').err, /No application JS\/TS sources found/);
    // The flag is rejected where it cannot apply, and a bad flag value is refused.
    assert.match(run('totals-plan', 'recipe.json', '.', '--source-suffixes=.swift').err, /single-report commands/);
    assert.match(run('totals', 'llvm.lcov', 'Sources', 'lcov', '--source-suffixes=swift').err, /source_suffixes must be/);
    assert.match(run('totals', 'llvm.lcov', 'Sources', 'lcov', '--source-suffixes=.rs', '--source-suffixes=.swift').err, /once/);
    // The recipe itself rejects invalid declarations before any report is read.
    write('recipe.json', recipe(['.swift', '.swift']));
    assert.match(run('changed-plan', 'recipe.json', '.', 'base', 'base.json').err, /Each coverage part requires/);
  }));

test('a part with BRDA is measured on branches and mixed plans label only the branchless part', () => repository(
  {'swift/A.swift': LIB, 'rust/src/lib.rs': 'fn a() {}\nfn b() {}\n'}, {'rust/src/lib.rs': 'fn a() {}\nfn c() {}\n'}, directory => {
    const write = (name, value) => fs.writeFileSync(path.join(directory, name), typeof value === 'string' ? value : JSON.stringify(value));
    write('swift.lcov', swift(path.join(directory, 'swift/A.swift')));
    write('rust.lcov', rust(path.join(directory, 'rust/src/lib.rs'), [1, 1], [[2, 1], [2, 0]]));
    const parts = [{format: 'lcov', report: 'swift.lcov', source_directory: 'swift', source_suffixes: SWIFT},
      {format: 'lcov', report: 'rust.lcov', source_directory: 'rust/src', source_suffixes: ['.rs']}];
    const notes = [];
    const result = gate.measurePlan(parts, directory, undefined, notes);
    assert.deepEqual(result.totals, {lines: [5, 5], branches: [2, 1]});
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^coverage part 1 \(lcov, source swift\): /);
    assert.deepEqual(result.parts[0].notes, notes);
    assert.equal('notes' in result.parts[1], false);
    write('base.json', {lines: [5, 5], branches: [2, 2]});
    assert.throws(() => gate.changedPlan(parts, directory, 'base', path.join(directory, 'base.json')), /branches: 1 changed uncovered; branches: repository-wide coverage fell below/);
    // The exact plan gate rejects the uncovered Rust branch and accepts a fully taken one beside a branchless Swift part.
    assert.throws(() => gate.checkPlan(parts, directory), /uncovered branches/);
    write('rust.lcov', rust(path.join(directory, 'rust/src/lib.rs'), [1, 1], [[2, 1], [2, 3]]));
    assert.deepEqual(gate.checkPlan(parts, directory).totals, {lines: [5, 5], branches: [2, 2]});
    // A plan whose every part lacks BRDA is never exact: nothing measures a branch.
    assert.throws(() => gate.checkPlan(parts.slice(0, 1), directory), /No branches measured/);
    // The plan is exposed through the command line and the notes reach the declared plan output channel too.
    let out = '';
    write('recipe.json', {version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['true']], coverage: parts});
    assert.equal(gate.main(['plan', 'recipe.json', '.'], {cwd: directory, stdout: text => {out += text;}, stderr: () => {}}), 0);
    assert.match(JSON.parse(out).parts[0].notes[0], /only lines are gated/);
  }));
