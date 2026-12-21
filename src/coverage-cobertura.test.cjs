'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');
const adapter = require('./coverage-cobertura.cjs');
const {coverageParts} = require('./coverage-plan.cjs');
const {readLocalConfig} = require('./local-git.cjs');
const {validPartShape} = require('./coverage-util.cjs');
const {scopeFor} = require('./coverage-scope.cjs');
// Verification commands are answered in-process (test/fake-process.cjs): this unit file starts no child process.
require('../test/fake-process.cjs').fakeProcesses();
const {candidates} = require('./coverage-istanbul.cjs');
const declared = require('./coverage-declared.cjs');

// Deliberately schema-derived, not native Coverlet output; see the fixture README.
const FIXTURES = path.join(__dirname, '..', 'test/fixtures/cobertura');
const load = (name = 'full') => fs.readFileSync(path.join(FIXTURES, name + '.xml'), 'utf8');
function tree(run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-cobertura-')));
  try {
    fs.cpSync(path.join(FIXTURES, 'app'), directory, {recursive: true});
    return run(directory);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
}
const measure = (text, directory, detail, options) => gate.counters(text, 'src', 'cobertura', directory, detail, options);
const reject = (text, expected, directory) => assert.throws(() => measure(text, directory), expected);
const full = {lines: [4, 4], branches: [2, 2]};
const recipe = coverage => ({version: 2, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md',
  verification: [['node', '--version']], coverage});
const part = {format: 'cobertura', report: 'full.xml', source_directory: 'src'};

test('schema-derived full and partial reports measure distinct class lines and branch outcomes', () => tree(directory => {
  assert.deepEqual(measure(load(), directory), full);
  assert.deepEqual(adapter.counters(load(), 'src', directory), full);
  const detail = new Map();
  assert.deepEqual(measure(load('partial'), directory, detail), {lines: [4, 2], branches: [2, 1]});
  const decision = detail.get(path.join(directory, 'src/App/Decision.cs'));
  assert.deepEqual([...decision.lines], [[4, true], [5, false]]);
  assert.deepEqual(decision.branches, [{from: 4, to: 4, covered: true}, {from: 4, to: 4, covered: false}]);
  assert.deepEqual(detail.get(path.join(directory, 'src/bin/Kept.cs')).branches, []);
  assert.deepEqual(gate.check(load(), 'src', 'cobertura', directory), full);
  assert.throws(() => gate.check(load('partial'), 'src', 'cobertura', directory), /require exactly 100%/);
}));

test('duplicate and partial classes union lines and branch aggregates by maxima, never by summation', () => tree(directory => {
  const duplicate = '<class filename="App/Decision.cs"><lines>' +
    '<line number="4" hits="0" branch="True" condition-coverage="50% (1/2)" />' +
    '<line number="5" hits="3" /></lines></class>';
  const report = load().replace('</classes>', duplicate + '</classes>');
  assert.deepEqual(measure(report, directory, new Map()), full);
  assert.deepEqual(measure(report.replace('<classes>', '<classes>' + duplicate), directory), full);
  // Identical partial aggregates cannot prove complementary outcomes ran.
  const partialDuplicate = '<class filename="App/Decision.cs"><lines>' +
    '<line number="4" hits="1" branch="True" condition-coverage="50% (1/2)" /></lines></class>';
  assert.deepEqual(measure(load('partial').replace('</classes>', partialDuplicate + '</classes>'), directory), {lines: [4, 2], branches: [2, 1]});
}));

test('relative, absolute, multiple and XML-escaped source roots resolve to the inventory', () => tree(directory => {
  const root = path.join(directory, 'src');
  assert.deepEqual(measure(load().replace('<source>src</source>', `<source>${root}</source>`), directory), full);
  assert.deepEqual(measure(load().replace('<source>src</source>', '<source>missing</source><source>src</source><source>src</source>'), directory), full);
  assert.deepEqual(measure(load().replaceAll('filename="', `filename="${root}/`), directory), full);
  const escaped = path.join(directory, 'src/App/A&B.cs');
  fs.renameSync(path.join(directory, 'src/App/Helper.cs'), escaped);
  assert.deepEqual(measure(load().replace('App/Helper.cs', 'App/A&amp;B.cs').replace('name="Fixture.Helper"', "name='&quot;&lt;&gt;&apos;'"), directory), full);
}));

test('an ambiguous source root cannot select a different in-inventory file', () => tree(directory => {
  fs.mkdirSync(path.join(directory, 'src/Other/App'), {recursive: true});
  fs.writeFileSync(path.join(directory, 'src/Other/App/Decision.cs'), 'class Duplicate {}');
  reject(load().replace('<source>src</source>', '<source>src</source><source>src/Other</source>'), /ambiguous/, directory);
}));

test('nested bin and obj are excluded only beside a csproj, and only when Cobertura opts in', () => tree(directory => {
  const root = path.join(directory, 'src');
  const names = scope => candidates(root, scope).map(({file}) => path.relative(root, file));
  const scope = scopeFor(['.cs'], root, {dotnet: true});
  assert.deepEqual(names(scope), ['App/Decision.cs', 'App/Helper.cs', 'bin/Kept.cs']);
  assert.equal(names(scopeFor(['.cs'], root)).length, 5);
  assert.equal(scopeFor(['.cs'], undefined, {dotnet: true}).excludesDirectories(['bin']), false);
  fs.renameSync(path.join(root, 'App/App.csproj'), path.join(root, 'App/App.other'));
  reject(load(), /Missing application source coverage: .*AssemblyInfo\.cs/, directory);
  fs.mkdirSync(path.join(root, 'App/directory.csproj'));
  reject(load(), /Missing application source coverage/, directory);
}));

test('an uncovered inventory file is missing even when the root claims full coverage', () => tree(directory => {
  reject(load().replace(/<lines>[\s\S]*?<\/lines>/g, '<lines />'), /Missing application source coverage/, directory);
  fs.writeFileSync(path.join(directory, 'src/Idle.cs'), 'class Idle {}');
  reject(load(), /Missing application source coverage: .*Idle\.cs/, directory);
}));

test('report paths must identify exactly one in-tree inventoried source', () => tree(directory => {
  for (const filename of ['', '../outside.cs', 'App/../App/Decision.cs', 'App\\Decision.cs', '/outside.cs', 'https://example.test/code.cs', 'App/Absent.cs', 'App/bin/Debug/Fixture.AssemblyInfo.cs']) {
    reject(load().replace('filename="App/Decision.cs"', `filename="${filename}"`), /filename|Unexpected, escaped/, directory);
  }
  reject(load().replace('filename="App/Decision.cs"', ''), /filename/, directory);
}));

test('symbolic source files and ignore directives fail closed; an empty inventory is refused', () => tree(directory => {
  const helper = path.join(directory, 'src/App/Helper.cs');
  fs.unlinkSync(helper);
  fs.symlinkSync(path.join(directory, 'src/App/Decision.cs'), helper);
  reject(load(), /Symbolic or escaped/, directory);
  fs.unlinkSync(helper);
  fs.writeFileSync(helper, '// LCOV_EXCL_LINE');
  reject(load(), /ignore directives/, directory);
  fs.rmSync(path.join(directory, 'src'), {recursive: true});
  fs.mkdirSync(path.join(directory, 'src'));
  reject(load(), /No application Cobertura sources/, directory);
}));

test('C# ExcludeFromCodeCoverage in any spelling is rejected like an ignore directive', () => tree(directory => {
  const helper = path.join(directory, 'src/App/Helper.cs');
  const original = fs.readFileSync(helper, 'utf8');
  for (const marker of ['[ExcludeFromCodeCoverage]', '[ExcludeFromCodeCoverageAttribute]',
    '[System.Diagnostics.CodeAnalysis.ExcludeFromCodeCoverage(Justification = "x")]',
    '[assembly: ExcludeFromCodeCoverage]', '[method: ExcludeFromCodeCoverage]']) {
    fs.writeFileSync(helper, `${marker}\n${original}`);
    reject(load(), /ignore directives/, directory);
  }
  fs.writeFileSync(helper, original);
  assert.ok(load());
}));

test('DTD, entities, malformed XML, duplicate attributes and unsupported structures are refused', () => tree(directory => {
  const broken = [
    '<!DOCTYPE coverage SYSTEM "file:///etc/passwd">' + load(), '<!ENTITY x "boom">' + load(),
    load().replace('src</source>', '&unknown;</source>'), load().replace('src</source>', '&</source>'),
    load().replace('src</source>', '&#115;rc</source>'), load().replace('src</source>', '\x01</source>'),
    ' ' + load(), load().replace('<?xml', '<?XML'),
    load().replace('src</source>', 'src]]></source>'), load() + '<', load() + '</coverage>', load().replace('</coverage>', ''), '', ' \n',
    load().replace('</source>', '</sources>'), load().replace('</source>', '</source x>'),
    '<wrong />', '<!bogus>', '<coverage />' + load(), '<packages />',
    load().replace('<classes>', '<classes><packages />'), load().replace('</sources>', '</sources><sources />'),
    load().replace('src</source>', 'src</source>unexpected'), 'unexpected' + load(),
    load().replace('lines-valid="4"', 'lines-valid=4'), load().replace('lines-valid="4"', 'lines-valid="4" lines-valid="4"'),
    load().replace('<packages>', '<!-- bad -- comment --><packages>'), load().replace('<packages>', '<!-- bad ><packages>'),
  ];
  for (const text of broken) reject(text, /Cobertura/, directory);
  assert.deepEqual(measure(load().replace('<packages>', '<!-- a harmless comment --><packages>'), directory), full);
  assert.deepEqual(measure('\uFEFF' + load(), directory), full);
  assert.deepEqual(measure(load().replace(/<\?xml[^>]+>/, ''), directory), full);
  assert.deepEqual(measure(load().replace('lines-valid="4"', "lines-valid = '4' "), directory), full);
}));

test('required containers, source roots and measured numbers cannot be omitted or malformed', () => tree(directory => {
  for (const [before, after] of [
    ['<sources><source>src</source></sources>', ''], ['<sources><source>src</source></sources>', '<sources />'],
    ['<classes>', ''], ['</classes>', ''], ['<lines>', '<lines-bad>'],
    ['number="4"', ''], ['number="4"', 'number="0"'], ['number="4"', 'number="1.5"'], ['hits="1"', 'hits="-1"'],
    ['lines-valid="4"', 'lines-valid="9007199254740992"'], ['branches-covered="2"', 'branches-covered="x"'],
    ['branch="True"', 'branch="maybe"'], ['branch="True"', 'branch="False"'],
    ['condition-coverage="100% (2/2)"', ''], ['100% (2/2)', '101% (2/2)'],
    ['100% (2/2)', '100% (3/2)'], ['100% (2/2)', '0% (0/0)'], ['100% (2/2)', '100% (10001/10001)'],
    ['100% (2/2)', '1e2% (2/2)'], ['lines-valid="4"', 'lines-valid="5"'], ['branches-covered="2"', 'branches-covered="1"'],
  ]) reject(load().replaceAll(before, after), /Cobertura/, directory);
  reject(load().replace(/<packages>[\s\S]*<\/packages>/, ''), /Missing Cobertura packages/, directory);
  reject(load().replace(/<classes>[\s\S]*<\/classes>/, ''), /Missing Cobertura classes/, directory);
  reject(load().replace(/<lines>[\s\S]*?<\/lines>/g, ''), /Missing Cobertura lines/, directory);
  assert.throws(() => adapter.counters(null, 'src', directory), /Expected Cobertura/);
  reject(' '.repeat(16 * 1024 * 1024 + 1), /at most 16 MiB/, directory);
  reject('é'.repeat(8 * 1024 * 1024 + 1), /at most 16 MiB/, directory);
}));

test('branch allocations have a bounded report-wide total', () => tree(directory => {
  const many = Array.from({length: 101}, (_, index) => `<line number="${index + 1}" hits="1" branch="True" condition-coverage="100% (10000/10000)" />`).join('');
  reject(load().replace(/<lines>[\s\S]*?<\/lines>/g, '<lines>' + many + '</lines>'), /exceeds 1000000/, directory);
}));

test('Cobertura source suffixes are opt-in and validated without enabling v1 or other formats', () => tree(directory => {
  const other = {suffixes: ['.csharp']};
  for (const file of ['App/Decision', 'App/Helper', 'bin/Kept']) {
    fs.renameSync(path.join(directory, 'src', file + '.cs'), path.join(directory, 'src', file + '.csharp'));
  }
  assert.deepEqual(measure(load().replaceAll('.cs"', '.csharp"'), directory, undefined, other), full);
  for (const suffixes of [[], null]) assert.throws(() => measure(load(), directory, undefined, {suffixes}), /source_suffixes/);
  assert.equal(validPartShape({...part, source_suffixes: ['.cs']}), true);
  assert.deepEqual(coverageParts(recipe([{...part, source_suffixes: ['.cs']}]))[0].source_suffixes, ['.cs']);
  assert.equal(readLocalConfig(recipe([part])).version, 2);
  assert.throws(() => coverageParts({...recipe(part), version: 1}), /Invalid local-only/);
  for (const format of ['istanbul', 'go', 'coveragepy', 'llvm', 'gooutcomes']) {
    assert.equal(validPartShape({...part, format, source_suffixes: ['.cs']}), false);
    assert.throws(() => gate.counters({}, 'src', format, directory, undefined, {suffixes: ['.cs']}), /only for the lcov format/);
  }
  assert.doesNotThrow(() => declared.requirePerFile({per_file: true}, 'cobertura'));
}));

test('CLI entry and v2 plans read XML as text and enforce exact counts end to end', () => tree(directory => {
  fs.writeFileSync(path.join(directory, 'full.xml'), load());
  fs.writeFileSync(path.join(directory, 'partial.xml'), load('partial'));
  fs.writeFileSync(path.join(directory, 'recipe.json'), JSON.stringify(recipe([part])));
  // The entry point's own `main`, in process, with the same arguments, directory and output channels the bin script passes it.
  const cli = (...args) => {
    let stdout = '', stderr = '';
    const status = gate.main(args, {cwd: directory, stdout: text => {stdout += text;}, stderr: text => {stderr += text;}});
    return {status, stdout, stderr};
  };
  assert.deepEqual(gate.checkPlan([part], directory).totals, full);
  assert.deepEqual(gate.measurePlan([{...part, source_suffixes: ['.cs']}], directory, new Map()).totals, full);
  assert.throws(() => gate.checkPlan([{...part, report: 'partial.xml'}], directory), /uncovered lines/);
  const check = cli('check', 'full.xml', 'src', 'cobertura');
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, 'lines: 4/4\nbranches: 2/2\n');
  const totals = cli('totals', 'full.xml', 'src', 'cobertura', '--source-suffixes=.cs');
  assert.equal(totals.status, 0, totals.stderr);
  assert.deepEqual(JSON.parse(totals.stdout), full);
  const plan = cli('plan', 'recipe.json');
  assert.equal(plan.status, 0, plan.stderr);
  assert.deepEqual(JSON.parse(plan.stdout).totals, full);
  const partial = cli('check', 'partial.xml', 'src', 'cobertura');
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /require exactly 100%/);
  fs.writeFileSync(path.join(directory, 'large.xml'), '');
  fs.truncateSync(path.join(directory, 'large.xml'), 16 * 1024 * 1024 + 1);
  const oversized = cli('totals', 'large.xml', 'src', 'cobertura');
  assert.equal(oversized.status, 1);
  assert.match(oversized.stderr, /at most 16 MiB/);
  assert.throws(() => gate.readReport('cobertura', directory), /regular Cobertura report/);
}));

test('changed-line and declared per-file consumers use Cobertura detail and preserve their failure boundaries', () => tree(directory => {
  const baseline = path.join(directory, 'baseline.json');
  fs.writeFileSync(baseline, JSON.stringify({lines: [4, 2], branches: [2, 1]}));
  const diff = () => '+++ b/src/App/Decision.cs\n@@ -4 +4 @@\n-old\n+new\n';
  assert.deepEqual(gate.changedCheck(load(), 'src', 'cobertura', directory, 'base', baseline, diff), {lines: [1, 1], branches: [2, 2]});
  assert.throws(() => gate.changedCheck(load('partial'), 'src', 'cobertura', directory, 'base', baseline, diff), /branches: 1 changed uncovered/);
  fs.writeFileSync(path.join(directory, 'full.xml'), load());
  assert.deepEqual(gate.changedPlan([part], directory, 'base', baseline, diff), {lines: [1, 1], branches: [2, 2]});

  // The injected reader supplies the immutable base declaration, never live thresholds.
  const declaration = () => JSON.stringify({c8: {'check-coverage': true, 'per-file': true, lines: 100, branches: 100}});
  assert.deepEqual(gate.declaredCheck(load(), 'src', 'cobertura', directory, 'base', declaration),
    ['declared per file: 3 files checked against lines 100%, branches 100%']);
  assert.throws(() => gate.declaredCheck(load('partial'), 'src', 'cobertura', directory, 'base', declaration), /declared_below_threshold/);
  assert.match(gate.declaredPlan([part], directory, 'base', declaration)[0], /declared per file: 3 files/);
  fs.writeFileSync(path.join(directory, 'full.xml'), load('partial'));
  assert.throws(() => gate.declaredPlan([part], directory, 'base', declaration), /declared_below_threshold/);
}));

test('the local v2 recipe records fresh Cobertura measurements, partial counts and missing inventory honestly', () => tree(directory => {
  const {executeVerification} = require('./local-cli.cjs');
  const config = {...recipe([part]), verification: [[process.execPath, '-e', "require('node:fs').copyFileSync('input.xml', 'full.xml')"]]};
  const verify = () => executeVerification({directory, config, log: null});
  // Copying schema-derived evidence tests the integration, not native Coverlet qualification.
  fs.writeFileSync(path.join(directory, 'input.xml'), load());
  const passing = verify();
  assert.equal(passing.verification_status, 'passed');
  assert.deepEqual(passing.exact_coverage, full);
  assert.deepEqual(passing.coverage_reports[0].exact_coverage, full);
  assert.deepEqual(passing.coverage, {status: 'exact', passed: true, artifact_freshness: 'observed_current_run'});
  fs.writeFileSync(path.join(directory, 'input.xml'), load('partial'));
  const partial = verify();
  assert.equal(partial.coverage.status, 'below_threshold');
  assert.equal(partial.coverage.passed, false);
  assert.deepEqual(partial.exact_coverage, {lines: [4, 2], branches: [2, 1]});
  fs.writeFileSync(path.join(directory, 'src/Idle.cs'), 'class Idle {}');
  const missing = verify();
  assert.equal(missing.coverage.status, 'unavailable');
  assert.equal(missing.exact_coverage, null);
  assert.match(missing.coverage.error, /Missing application source coverage/);
}));
