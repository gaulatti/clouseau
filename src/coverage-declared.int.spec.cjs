'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');
const declared = require('./coverage-declared.cjs');
const {validateConfig} = require('./config.cjs');
const valid = require('../examples/colombo.json');

const pkg = value => JSON.stringify(value);
const cause = (text, name, fragment) => {
  assert.throws(() => declared.parse(text), error => {
    assert.ok(error instanceof declared.DeclaredError, `${name}: ${error.message}`);
    assert.ok(error.message.startsWith(`Declared coverage (cause: \`${error.declared_cause}\`): `), error.message);
    assert.ok(error.message.includes(fragment), `${name}: ${error.message}`);
    assert.match(error.message, /\n\n1\. /);
    assert.ok(!/[{}]/.test(error.message.replace(/\{[^}]*\}/g, '')), 'no unfilled placeholder');
    return true;
  }, name);
  try {declared.parse(text);} catch (error) {return error.declared_cause;}
};

const detail = entries => new Map(entries.map(([file, lines, branches]) => [file, {lines: new Map(lines), branches: branches.map(covered => ({from: 1, to: 1, covered}))}]));

const istanbulFile = (source, hits) => ({path: source,
  statementMap: {0: {start: {line: 1, column: 0}, end: {line: 1, column: 9}}, 1: {start: {line: 2, column: 0}, end: {line: 2, column: 9}}},
  s: {0: 1, 1: hits}, branchMap: {0: {loc: {start: {line: 2}}, locations: [{start: {line: 2}}, {start: {line: 2}}]}}, b: {0: [1, hits]}});
const SOURCE = 'const a = 1;\nconst b = a ? 1 : 2;\n';
const PART1 = 'coverage part 1 (istanbul, source src, declaration package.json)';
const THRESHOLDS = lines => pkg({jest: {coverageThreshold: {global: {lines, branches: lines}}}});

const SHA = 'a'.repeat(40); const BASE = 'b'.repeat(40);
function world(texts, fail) {
  return {rest: {repos: {getContent: async ({ref, path: file}) => {
    assert.equal(file, 'package.json');
    if (fail) throw fail;
    const text = texts[ref];
    if (text === undefined) throw Object.assign(new Error('Not Found'), {status: 404});
    return {data: {encoding: 'base64', size: text.length, content: Buffer.from(text).toString('base64')}};
  }}}};
}
const pr = (repo = {owner: {login: 'o'}, name: 'r'}) => ({head: {sha: SHA, repo}, base: {sha: BASE}});
const protectedFor = (texts, files, {config = {coverage: {mode: 'declared'}}, fail, request = pr()} = {}) =>
  declared.protect({github: world(texts, fail), repo: {owner: 'o', repo: 'r'}, pr: request, files, config});

const util = require('./coverage-util.cjs');
const {coverageParts} = require('./coverage-plan.cjs');
const C8 = (lines, extra = {}) => pkg({name: 'p', c8: {'check-coverage': true, lines, branches: lines, ...extra}});
const MONO = {'backend/src/a.ts': SOURCE, 'frontend/src/b.ts': SOURCE, 'package.json': C8(1), 'backend/package.json': C8(100), 'frontend/package.json': pkg({jest: {coverageThreshold: {global: {lines: 50, branches: 50}}}})};
const BACKEND = 'coverage part 1 (istanbul, source backend/src, declaration backend/package.json)';
const FRONTEND = 'coverage part 2 (istanbul, source frontend/src, declaration frontend/package.json)';
const PARTS = [
  {format: 'istanbul', report: 'backend/cov.json', source_directory: 'backend/src', package_directory: 'backend'},
  {format: 'istanbul', report: 'frontend/cov.json', source_directory: 'frontend/src', package_directory: 'frontend'}];
const without = (files, ...names) => Object.fromEntries(Object.entries(files).filter(([name]) => !names.includes(name)));
const plan = (directory, parts = PARTS, ref = 'base') => gate.declaredPlan(parts, directory, ref);
const failure = (directory, parts, ref) => {
  try {plan(directory, parts, ref);} catch (error) {return error;}
  assert.fail('expected the plan to fail');
};

const sh = (cwd, ...argv) => cp.execFileSync(argv[0], argv.slice(1), {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});

// A git repository with branch `base` holding `base` files and HEAD holding `head` files (name -> text, null removes).
function repository(base, head, run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-declared-')));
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
    sh(directory, 'git', 'branch', 'base');
    apply(head);
    return run(directory);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
}

test('the declaration is read from the base revision, never from the head', () => repository(
  {'package.json': pkg({jest: {coverageThreshold: {global: {lines: 90}}}})},
  {'package.json': pkg({jest: {coverageThreshold: {global: {lines: 1}}}, c8: {'check-coverage': true, lines: 1}})}, directory => {
    assert.deepEqual(declared.declaration(directory, 'base').thresholds, {lines: 90});
    assert.deepEqual(declared.declaration(directory, 'HEAD').tools, ['jest', 'c8']);
    // A base without the file, or a revision the checkout lacks, is a missing declaration, never a default.
    for (const ref of ['0'.repeat(40), 'no-such-branch']) assert.throws(() => declared.readBase(directory, ref), /declared_missing.*cannot be read at the base revision/s);
    for (const ref of ['', null, 'a..b', '--help', 'a b']) assert.throws(() => declared.readBase(directory, ref), /requires a plain base revision/);
    assert.equal(declared.readBase(directory, 'base', (command, argv) => `${command} ${argv.join(' ')}`), 'git cat-file blob base:package.json');
  }));

test('a base without package.json is a missing declaration', () => repository({'README.md': 'x\n'}, {'package.json': pkg({jest: {coverageThreshold: {global: {lines: 1}}}})}, directory => {
  assert.throws(() => declared.declaration(directory, 'base'), error => error.declared_cause === 'declared_missing');
}));

// ---- the gate over real adapters ----

test('the single-artifact gate enforces the base declaration against measured totals', () => repository(
  {'src/a.ts': SOURCE, 'src/b.ts': SOURCE, 'package.json': THRESHOLDS(75)}, {'package.json': THRESHOLDS(1)}, directory => {
    const a = path.join(directory, 'src/a.ts'); const b = path.join(directory, 'src/b.ts');
    const report = (aHits, bHits) => ({[a]: istanbulFile(a, aHits), [b]: istanbulFile(b, bHits)});
    const check = (value, format = 'istanbul') => gate.declaredCheck(value, path.join(directory, 'src'), format, directory, 'base');
    // 3/4 lines and 3/4 branches is exactly 75%.
    assert.deepEqual(check(report(1, 0)), ['declared lines: 75.00% (3/4), minimum 75%', 'declared branches: 75.00% (3/4), minimum 75%']);
    assert.throws(() => check({[a]: istanbulFile(a, 0), [b]: istanbulFile(b, 0)}), /lines: 50\.00% \(2\/4\) is below the declared minimum 75%; branches: 50\.00% \(2\/4\) is below/);
    // The head lowered its own threshold to 1 and is still held to the base's 75.
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).jest.coverageThreshold.global.lines, 1);
  }));

test('per-file declarations use per-file counts and reject formats without them', () => repository(
  {'src/a.ts': SOURCE, 'src/b.ts': SOURCE, 'package.json': pkg({c8: {'check-coverage': true, 'per-file': true, lines: 100}})}, {'README.md': 'x\n'}, directory => {
    const a = path.join(directory, 'src/a.ts'); const b = path.join(directory, 'src/b.ts');
    const check = (value, format = 'istanbul') => gate.declaredCheck(value, path.join(directory, 'src'), format, directory, 'base');
    assert.deepEqual(check({[a]: istanbulFile(a, 1), [b]: istanbulFile(b, 1)}), ['declared per file: 2 files checked against lines 100%']);
    assert.throws(() => check({[a]: istanbulFile(a, 1), [b]: istanbulFile(b, 0)}), /src\/b\.ts: lines 50\.00% \(1\/2\) is below the declared minimum 100%/);
    // A per-file minimum is not met by a good average.
    assert.throws(() => gate.declaredCheck({type: 'llvm.coverage.json.export'}, directory, 'llvm', directory, 'base'), /llvm coverage format/);
    assert.throws(() => gate.declaredCheck('mode: set\n', directory, 'go', directory, 'base'), /go coverage format/);
  }));

test('declared plans measure every part and reject per-file minimums on Go parts', () => repository(
  {'src/a.js': SOURCE, 'package.json': THRESHOLDS(100)}, {'README.md': 'x\n'}, directory => {
    const source = path.join(directory, 'src/a.js');
    fs.writeFileSync(path.join(directory, 'cov.json'), JSON.stringify({[source]: istanbulFile(source, 1)}));
    const parts = [{format: 'istanbul', report: 'cov.json', source_directory: 'src', package_directory: '.'}];
    assert.deepEqual(gate.declaredPlan(parts, directory, 'base'), [`${PART1}: declared lines: 100.00% (2/2), minimum 100%`, `${PART1}: declared branches: 100.00% (2/2), minimum 100%`]);
    fs.writeFileSync(path.join(directory, 'cov.json'), JSON.stringify({[source]: istanbulFile(source, 0)}));
    assert.throws(() => gate.declaredPlan(parts, directory, 'base'), /declared_below_threshold/);
    fs.writeFileSync(path.join(directory, 'package.json'), pkg({c8: {'check-coverage': true, 'per-file': true, lines: 1}}));
    sh(directory, 'git', 'commit', '-q', '-am', 'per file');
    sh(directory, 'git', 'branch', '-f', 'base', 'HEAD');
    assert.deepEqual(gate.declaredPlan(parts, directory, 'base').length, 1);
    fs.mkdirSync(path.join(directory, 'g'));
    fs.writeFileSync(path.join(directory, 'g/go.mod'), 'module example.test/m\n\ngo 1.21\n');
    fs.writeFileSync(path.join(directory, 'g/m.go'), 'package m\n\nfunc F() {\n\t_ = 1\n}\n');
    fs.writeFileSync(path.join(directory, 'g/cover.out'), 'mode: set\nexample.test/m/m.go:3.10,5.2 1 1\n');
    assert.throws(() => gate.declaredPlan([{format: 'go', report: 'g/cover.out', source_directory: 'g', package_directory: '.'}], directory, 'base'), /go coverage format/);
  }));

test('the command line exposes declared-check and declared-plan with fail-closed notices', () => repository(
  {'src/a.js': SOURCE, 'package.json': THRESHOLDS(100), '.github/clouseau.json': JSON.stringify({...valid, coverage: {mode: 'declared'}})},
  {'README.md': 'x\n'}, directory => {
    const source = path.join(directory, 'src/a.js');
    const run = (...argv) => {
      let out = ''; let err = '';
      const status = gate.main(argv, {cwd: directory, stdout: text => {out += text;}, stderr: text => {err += text;}});
      return {status, out, err};
    };
    const write = (name, value) => fs.writeFileSync(path.join(directory, name), typeof value === 'string' ? value : JSON.stringify(value));
    write('cov.json', {[source]: istanbulFile(source, 1)});
    write('recipe.json', {version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['true']],
      coverage: [{format: 'istanbul', report: 'cov.json', source_directory: 'src', package_directory: '.'}]});
    assert.equal(run('mode', '.github/clouseau.json').out, 'declared\n');
    const passed = run('declared-check', 'cov.json', 'src', 'istanbul', 'base');
    assert.equal(passed.status, 0, passed.err);
    assert.equal(passed.out, 'declared lines: 100.00% (2/2), minimum 100%\ndeclared branches: 100.00% (2/2), minimum 100%\n');
    assert.equal(run('declared-plan', 'recipe.json', '.', 'base').out, passed.out.split('\n').filter(Boolean).map(line => `${PART1}: ${line}\n`).join(''));
    write('cov.json', {[source]: istanbulFile(source, 0)});
    const failed = run('declared-check', 'cov.json', 'src', 'istanbul', 'base');
    assert.equal(failed.status, 1);
    assert.match(failed.err, /^Coverage gate failed: Declared coverage \(cause: `declared_below_threshold`\): lines: 50\.00% \(1\/2\)/);
    assert.equal(run('declared-plan', 'recipe.json', '.', 'base').status, 1);
    const missing = run('declared-check', 'cov.json', 'src', 'istanbul', '0'.repeat(40));
    assert.match(missing.err, /cause: `declared_missing`/);
    assert.match(run('declared-check', 'cov.json').err, /Usage/);
  }));

// ---- the approval hold ----

test('a changed declaration is held at the protected-control boundary, only in declared mode', async () => {
  const file = {filename: 'package.json', status: 'modified'};
  const lowered = {[BASE]: THRESHOLDS(90), [SHA]: THRESHOLDS(10)};
  const held = await protectedFor(lowered, [file]);
  assert.deepEqual([...held.protect], ['package.json']);
  assert.deepEqual(held.notices, ['package.json is a protected-control hold: the declared coverage thresholds changed.']);
  // Unrelated edits and untouched files never hold.
  const unrelated = await protectedFor({[BASE]: THRESHOLDS(90), [SHA]: pkg({name: 'z', jest: {coverageThreshold: {global: {lines: 90, branches: 90}}}})}, [file]);
  assert.deepEqual([[...unrelated.protect], unrelated.notices], [[], []]);
  assert.deepEqual([...(await protectedFor(lowered, [{filename: 'src/a.js', status: 'modified'}])).protect], []);
  // Other modes read nothing: the fetch below would throw.
  for (const config of [{}, {coverage: {mode: 'exact'}}, {coverage: {mode: 'changed_lines'}}]) {
    assert.deepEqual([...(await protectedFor(lowered, [file], {config, fail: new Error('must not be read')})).protect], []);
  }
  // Added, deleted and renamed files compare against an absent side.
  assert.deepEqual([...(await protectedFor({[SHA]: THRESHOLDS(10)}, [{filename: 'package.json', status: 'added'}])).protect], ['package.json']);
  assert.deepEqual([...(await protectedFor({[BASE]: THRESHOLDS(10)}, [{filename: 'package.json', status: 'removed'}])).protect], ['package.json']);
  assert.deepEqual([...(await protectedFor({[BASE]: THRESHOLDS(10)}, [{filename: 'other.json', previous_filename: 'package.json', status: 'renamed'}])).protect], ['package.json']);
  // Unreadable evidence holds; a failure that is not about availability propagates.
  const unreadable = await protectedFor(lowered, [file], {fail: Object.assign(new Error('x'), {unavailable: true})});
  assert.match(unreadable.notices[0], /the base or head file is unavailable as complete text/);
  const forkless = await protectedFor(lowered, [file], {request: pr(null)});
  assert.match(forkless.notices[0], /the head repository is unavailable/);
  assert.match((await protectedFor(lowered, [file], {request: pr({owner: {login: 'o'}})})).notices[0], /the head repository is unavailable/);
  await assert.rejects(protectedFor(lowered, [file], {fail: Object.assign(new Error('boom'), {status: 500})}), /boom/);
});

const monorepo = (base, run, head = {'README.md': 'x\n'}) => repository(base, head, directory => {
  const measure = (backendHits, frontendHits) => {
    for (const [name, hits] of [['backend', backendHits], ['frontend', frontendHits]]) {
      const source = path.join(directory, name, 'src', name === 'backend' ? 'a.ts' : 'b.ts');
      fs.writeFileSync(path.join(directory, name, 'cov.json'), JSON.stringify({[source]: istanbulFile(source, hits)}));
    }
  };
  return run(directory, measure);
});
test('every part is enforced against ITS OWN package.json, never the root or another part', () => monorepo(MONO, (directory, measure) => {
  measure(1, 0);
  // Backend 100% meets its 100; frontend 50% meets its 50; the root's 1 and the others' minimums are not mixed.
  assert.deepEqual(plan(directory), [`${BACKEND}: declared lines: 100.00% (2/2), minimum 100%`, `${BACKEND}: declared branches: 100.00% (2/2), minimum 100%`,
    `${FRONTEND}: declared lines: 50.00% (1/2), minimum 50%`, `${FRONTEND}: declared branches: 50.00% (1/2), minimum 50%`]);
  // Backend below ITS 100 fails although it would pass the frontend's 50 and the root's 1; the frontend part is not blamed.
  measure(0, 1);
  const one = failure(directory);
  assert.equal(one.declared_cause, 'declared_below_threshold');
  assert.ok(one.message.startsWith(`Declared coverage (cause: \`declared_below_threshold\`) for ${BACKEND}: lines: 50.00% (1/2) is below the declared minimum 100%`), one.message);
  assert.ok(!one.message.includes('coverage part 2'), one.message);
  // Both parts failing are reported separately, each under its own class and name.
  fs.writeFileSync(path.join(directory, 'frontend/package.json'), pkg({name: 'f'}));
  sh(directory, 'git', 'commit', '-qam', 'frontend declares nothing');
  sh(directory, 'git', 'branch', '-f', 'base', 'HEAD');
  const both = failure(directory);
  assert.deepEqual(both.declared_parts, [{part: BACKEND, cause: 'declared_below_threshold'}, {part: FRONTEND, cause: 'declared_missing'}]);
  assert.ok(both.message.includes(`for ${BACKEND}: lines`) && both.message.includes(`for ${FRONTEND}: package.json declares no coverage threshold`), both.message);
}));

test('a part without a readable declaration in its own directory fails closed naming the part, never falling back', () => monorepo(MONO, (directory, measure) => {
  measure(1, 1);
  const cases = [
    // The root declares 1 and would pass anything; the part directory has none at the base revision.
    ['no package.json in the part directory', without(MONO, 'backend/package.json'), PARTS, 'declared_missing', `for ${BACKEND}: backend/package.json cannot be read at the base revision`],
    ['no declaration in the part package.json', {...MONO, 'backend/package.json': pkg({name: 'b'})}, PARTS, 'declared_missing', `for ${BACKEND}: package.json declares no coverage threshold`],
    ['an unparseable declaration', {...MONO, 'frontend/package.json': '{"c8":'}, PARTS, 'declared_unsupported', `for ${FRONTEND}: package.json is not valid JSON`],
    ['a repeated key', {...MONO, 'frontend/package.json': '{"c8":{"lines":1},"c8":{"lines":2}}'}, PARTS, 'declared_conflict', `for ${FRONTEND}: package.json repeats a JSON key`],
    // Without package_directory the source directory itself is the package directory: nothing is inferred from a parent.
    ['the source directory is not a package directory', MONO, [{...PARTS[0], package_directory: undefined}, PARTS[1]].map(part => JSON.parse(JSON.stringify(part))), 'declared_missing',
      'for coverage part 1 (istanbul, source backend/src, declaration backend/src/package.json): backend/src/package.json cannot be read'],
  ];
  for (const [name, files, parts, expected, fragment] of cases) {
    // The base revision is rebuilt from `files`; the head only adds a harmless README.
    const result = repository(files, {'README.md': 'x\n'}, other => {
      for (const part of ['backend', 'frontend']) {
        const source = path.join(other, part, 'src', part === 'backend' ? 'a.ts' : 'b.ts');
        fs.writeFileSync(path.join(other, part, 'cov.json'), JSON.stringify({[source]: istanbulFile(source, 1)}));
      }
      return failure(other, parts);
    });
    assert.equal(result.declared_cause, expected, name);
    assert.ok(result.message.includes(fragment), `${name}: ${result.message}`);
    assert.match(result.message, /\n\n1\. /);
  }
}));

test('a pull request cannot add, replace or move a declaration to weaken its part', () => {
  const weak = pkg({jest: {coverageThreshold: {global: {lines: 1, branches: 1}}}});
  // Added in the pull request: the base has none, so the part fails closed.
  const added = repository(without(MONO, 'backend/package.json'), {'backend/package.json': weak}, directory => {
    const source = path.join(directory, 'backend/src/a.ts');
    fs.writeFileSync(path.join(directory, 'backend/cov.json'), JSON.stringify({[source]: istanbulFile(source, 0)}));
    const one = [PARTS[0]];
    assert.equal(declared.declaration(directory, 'HEAD', undefined, 'backend').thresholds.lines, 1);
    return failure(directory, one);
  });
  assert.equal(added.declared_cause, 'declared_missing');
  // Replaced in the pull request: the base declaration still decides.
  repository(MONO, {'backend/package.json': weak}, directory => {
    const source = path.join(directory, 'backend/src/a.ts');
    fs.writeFileSync(path.join(directory, 'backend/cov.json'), JSON.stringify({[source]: istanbulFile(source, 0)}));
    assert.match(failure(directory, [PARTS[0]]).message, /below the declared minimum 100%/);
  });
  // Moved: the recipe still names the base directory, which no longer exists, so the plan stops with a plain error.
  repository(MONO, {'server/src/a.ts': SOURCE, 'backend/src/a.ts': null, 'backend/package.json': null}, directory => {
    fs.rmSync(path.join(directory, 'backend'), {recursive: true, force: true});
    assert.throws(() => plan(directory, [PARTS[0]]), error => !(error instanceof declared.DeclaredError) && /existing application source directory/.test(error.message));
  });
});

test('package directories that are symbolic links or escape the checkout never supply a declaration', () => {
  // A symbolic-link package.json is its link text, not JSON.
  repository({'a/src/a.ts': SOURCE, 'a/real.json': C8(1), 'x/package.json': C8(1)}, {'README.md': 'x\n'}, directory => {
    fs.symlinkSync('../x/package.json', path.join(directory, 'a/package.json'));
    sh(directory, 'git', 'add', '-A');
    sh(directory, 'git', 'commit', '-qm', 'link');
    sh(directory, 'git', 'branch', '-f', 'base', 'HEAD');
    assert.throws(() => declared.declaration(directory, 'base', undefined, 'a'), error => error.declared_cause === 'declared_unsupported');
  });
  // A directory that is a symbolic link is not traversed by the tree lookup.
  repository({'real/package.json': C8(1), 'real/src/a.ts': SOURCE}, {'README.md': 'x\n'}, directory => {
    fs.symlinkSync('real', path.join(directory, 'linked'));
    sh(directory, 'git', 'add', '-A');
    sh(directory, 'git', 'commit', '-qm', 'link');
    sh(directory, 'git', 'branch', '-f', 'base', 'HEAD');
    assert.throws(() => declared.declaration(directory, 'base', undefined, 'linked'), error => error.declared_cause === 'declared_missing');
    // The part's source may not leave the checkout through a link either.
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-outside-'));
    try {
      fs.symlinkSync(outside, path.join(directory, 'escape'));
      fs.writeFileSync(path.join(directory, 'cov.json'), '{}');
      assert.throws(() => plan(directory, [{format: 'istanbul', report: 'cov.json', source_directory: 'escape', package_directory: 'escape'}]), /cannot escape/);
    } finally {fs.rmSync(outside, {recursive: true, force: true});}
  });
  // Dot-dot, absolute, backslash and .git directories are rejected before any lookup; so is a directory that does not hold the source.
  for (const bad of ['../x', 'a/../x', '/x', 'a\\b', '.git', 'a/.git', '', 'a//b', './a', 'a\0', 7, null]) {
    assert.throws(() => declared.readBase('/nowhere', 'base', () => '{}', bad), /explicit repository-relative directory/, String(bad));
  }
});

test('per-file minimums apply to the files of their own part, and unsupported formats name the part', () => monorepo(
  {...MONO, 'frontend/package.json': C8(100, {'per-file': true})}, (directory, measure) => {
    measure(0, 1);
    // The backend is not per-file (its totals must reach 100, so it fails first); give it a lower bar to isolate the frontend.
    fs.writeFileSync(path.join(directory, 'backend/package.json'), C8(50));
    sh(directory, 'git', 'commit', '-qam', 'lower backend');
    sh(directory, 'git', 'branch', '-f', 'base', 'HEAD');
    assert.deepEqual(plan(directory).slice(0, 2), [`${BACKEND}: declared lines: 50.00% (1/2), minimum 50%`, `${BACKEND}: declared branches: 50.00% (1/2), minimum 50%`]);
    assert.ok(plan(directory).includes(`${FRONTEND}: declared per file: 1 files checked against lines 100%, branches 100%`));
    measure(1, 0);
    const error = failure(directory);
    assert.ok(error.message.includes(`for ${FRONTEND}: frontend/src/b.ts: lines 50.00% (1/2) is below the declared minimum 100%`), error.message);
    assert.ok(!error.message.includes('backend/src/a.ts'), error.message);
    fs.mkdirSync(path.join(directory, 'g'));
    fs.writeFileSync(path.join(directory, 'g/go.mod'), 'module example.test/m\n\ngo 1.21\n');
    fs.writeFileSync(path.join(directory, 'g/m.go'), 'package m\n\nfunc F() {\n\t_ = 1\n}\n');
    fs.writeFileSync(path.join(directory, 'g/cover.out'), 'mode: set\nexample.test/m/m.go:3.10,5.2 1 1\n');
    fs.writeFileSync(path.join(directory, 'g/package.json'), C8(100, {'per-file': true}));
    sh(directory, 'git', 'add', '-A');
    sh(directory, 'git', 'commit', '-qm', 'go');
    sh(directory, 'git', 'branch', '-f', 'base', 'HEAD');
    const go = failure(directory, [{format: 'go', report: 'g/cover.out', source_directory: 'g', package_directory: 'g'}]);
    assert.equal(go.declared_cause, 'declared_unsupported');
    assert.ok(go.message.includes('for coverage part 1 (go, source g, declaration g/package.json): per-file minimums need per-file line and branch counts'), go.message);
  }));

test('parts may share a package directory, but duplicate reports, overlapping sources and bad shapes are rejected', () => monorepo(
  {...MONO, 'backend/src2/c.ts': SOURCE}, (directory, measure) => {
    measure(1, 1);
    const source = path.join(directory, 'backend/src2/c.ts');
    fs.writeFileSync(path.join(directory, 'backend/cov2.json'), JSON.stringify({[source]: istanbulFile(source, 1)}));
    const shared = [PARTS[0], {format: 'istanbul', report: 'backend/cov2.json', source_directory: 'backend/src2', package_directory: 'backend'}];
    const lines = plan(directory, shared);
    assert.equal(lines.length, 4);
    assert.ok(lines[2].startsWith('coverage part 2 (istanbul, source backend/src2, declaration backend/package.json): declared lines: 100.00%'), lines[2]);
    assert.throws(() => plan(directory, [PARTS[0], {...shared[1], report: 'backend/cov.json'}]), /Duplicate reports or overlapping/);
    assert.throws(() => plan(directory, [PARTS[0], {...shared[1], source_directory: 'backend/src/inner'}]), /Duplicate reports or overlapping|existing application source/);
    assert.throws(() => plan(directory, [PARTS[0], PARTS[0]]), /Duplicate reports or overlapping/);
    for (const part of [{...PARTS[0], package_directory: '../backend'}, {...PARTS[0], package_directory: 'frontend'}, {...PARTS[0], package_directory: 'backend/src/x'},
      {...PARTS[0], package_directory: 'back'}, {...PARTS[0], package_directory: null}, {...PARTS[0], extra: 1}]) {
      assert.throws(() => plan(directory, [part]), /package_directory must be an explicit|requires a supported native format/);
    }
    // A plain failure (not a declaration problem) is not dressed as a declared cause.
    assert.throws(() => plan(directory, shared, '--help'), error => !(error instanceof declared.DeclaredError) && /plain base revision/.test(error.message));
  }));

test('the package directory of a part is explicit, contains its source and is validated like every other path', () => {
  const part = (source, extra = {}) => ({format: 'istanbul', report: 'r.json', source_directory: source, ...extra});
  assert.equal(util.packageDirectory(part('backend/src', {package_directory: 'backend'})), 'backend');
  assert.equal(util.packageDirectory(part('backend/src', {package_directory: 'backend/src'})), 'backend/src');
  assert.equal(util.packageDirectory(part('backend/src')), 'backend/src');
  assert.equal(util.packageDirectory(part('.')), '.');
  assert.equal(util.packageDirectory(part('src', {package_directory: '.'})), '.');
  for (const bad of [part('backend/src', {package_directory: 'backend2'}), part('backend', {package_directory: 'backend/src'}), part('src', {package_directory: './'}),
    part('src', {package_directory: '..'}), part('.', {package_directory: 'x'}), part('../src'), part('src', {package_directory: 3}), part('src', {package_directory: 'a'.repeat(500)})]) {
    assert.throws(() => util.packageDirectory(bad), /explicit repository-relative directory that contains its source_directory/, JSON.stringify(bad));
  }
  const recipe = coverage => ({version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['true']], coverage});
  assert.deepEqual(coverageParts(recipe([part('backend/src', {package_directory: 'backend'})])), [part('backend/src', {package_directory: 'backend'})]);
  assert.deepEqual(coverageParts(recipe([part('backend/src')])).length, 1);
  assert.throws(() => coverageParts(recipe([part('backend/src', {package_directory: 'other'})])), /Invalid local-only/);
  assert.throws(() => coverageParts(recipe([part('backend/src', {package_directory: '../backend'})])), /Invalid local-only/);
  // A v1 single-artifact configuration keeps its fields and never reads a package directory.
  assert.equal(util.validPartShape({format: 'istanbul', report: 'r', source_directory: 's', package_directory: 'p'}), true);
  assert.equal(util.validPartShape({format: 'istanbul', report: 'r'}), false);
  assert.equal(util.validPartShape(null), false);
});
