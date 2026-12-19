'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {memoryFs, loadWithFs} = require('../test/helpers/memory-fs.cjs');
const fs = memoryFs();
const path = require('node:path');
const gate = loadWithFs(require.resolve('./coverage-gate.cjs'), fs);
const adapter = loadWithFs(require.resolve('./coverage-cobertura.cjs'), fs);
const {coverageParts} = loadWithFs(require.resolve('./coverage-plan.cjs'), fs);
const {readLocalConfig} = loadWithFs(require.resolve('./local-git.cjs'), fs);
const {validPartShape} = loadWithFs(require.resolve('./coverage-util.cjs'), fs);
const {scopeFor} = loadWithFs(require.resolve('./coverage-scope.cjs'), fs);
const {candidates} = loadWithFs(require.resolve('./coverage-istanbul.cjs'), fs);
const declared = loadWithFs(require.resolve('./coverage-declared.cjs'), fs);

// Deliberately schema-derived, not native Coverlet output; see the fixture README.
const reports = {"full": "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<coverage line-rate=\"1\" branch-rate=\"1\" version=\"1.9\" timestamp=\"0\" lines-covered=\"4\" lines-valid=\"4\" branches-covered=\"2\" branches-valid=\"2\">\n  <sources><source>src</source></sources>\n  <packages><package name=\"Fixture\" line-rate=\"1\" branch-rate=\"1\" complexity=\"2\"><classes>\n    <class name=\"Fixture.Decision\" filename=\"App/Decision.cs\" line-rate=\"1\" branch-rate=\"1\" complexity=\"2\">\n      <methods><method name=\"Choose\" signature=\"(System.Boolean)\" line-rate=\"1\" branch-rate=\"1\" complexity=\"2\"><lines>\n        <line number=\"4\" hits=\"1\" branch=\"True\" condition-coverage=\"100% (2/2)\"><conditions><condition number=\"0\" type=\"jump\" coverage=\"100%\" /></conditions></line>\n        <line number=\"5\" hits=\"1\" branch=\"False\" />\n      </lines></method></methods>\n      <lines>\n        <line number=\"4\" hits=\"1\" branch=\"True\" condition-coverage=\"100% (2/2)\"><conditions><condition number=\"0\" type=\"jump\" coverage=\"100%\" /></conditions></line>\n        <line number=\"5\" hits=\"1\" branch=\"False\" />\n      </lines>\n    </class>\n    <class name=\"Fixture.Helper\" filename=\"App/Helper.cs\" line-rate=\"1\" branch-rate=\"1\" complexity=\"1\"><methods /><lines><line number=\"2\" hits=\"1\" branch=\"False\" /></lines></class>\n    <class name=\"Fixture.Kept\" filename=\"bin/Kept.cs\" line-rate=\"1\" branch-rate=\"1\" complexity=\"1\"><methods /><lines><line number=\"2\" hits=\"1\" branch=\"False\" /></lines></class>\n  </classes></package></packages>\n</coverage>\n", "partial": "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<coverage line-rate=\"0.5\" branch-rate=\"0.5\" version=\"1.9\" timestamp=\"0\" lines-covered=\"2\" lines-valid=\"4\" branches-covered=\"1\" branches-valid=\"2\">\n  <sources><source>src</source></sources>\n  <packages><package name=\"Fixture\" line-rate=\"0.5\" branch-rate=\"0.5\" complexity=\"2\"><classes>\n    <class name=\"Fixture.Decision\" filename=\"App/Decision.cs\" line-rate=\"0.5\" branch-rate=\"0.5\" complexity=\"2\"><methods /><lines>\n      <line number=\"4\" hits=\"1\" branch=\"True\" condition-coverage=\"50% (1/2)\"><conditions><condition number=\"0\" type=\"jump\" coverage=\"50%\" /></conditions></line>\n      <line number=\"5\" hits=\"0\" branch=\"False\" />\n    </lines></class>\n    <class name=\"Fixture.Helper\" filename=\"App/Helper.cs\" line-rate=\"0\" branch-rate=\"1\" complexity=\"1\"><methods /><lines><line number=\"2\" hits=\"0\" branch=\"False\" /></lines></class>\n    <class name=\"Fixture.Kept\" filename=\"bin/Kept.cs\" line-rate=\"1\" branch-rate=\"1\" complexity=\"1\"><methods /><lines><line number=\"2\" hits=\"1\" branch=\"False\" /></lines></class>\n  </classes></package></packages>\n</coverage>\n"};
const sources = {"src/App/App.csproj": "<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>\n</Project>\n", "src/App/Decision.cs": "namespace Fixture;\npublic static class Decision {\n    public static int Choose(bool yes) {\n        if (yes) return 1;\n        return 0;\n    }\n}\n", "src/App/Helper.cs": "namespace Fixture;\npublic static class Helper { public static int Value() => 1; }\n", "src/bin/Kept.cs": "namespace Fixture;\npublic static class Kept { public static int Value() => 2; }\n", "src/App/obj/Debug/Fixture.AssemblyInfo.cs": "// Schema-derived fixture representing generated build output; never application coverage.\n[assembly: System.Reflection.AssemblyTitle(\"Fixture\")]\n", "src/App/bin/Debug/Fixture.AssemblyInfo.cs": "// Schema-derived fixture representing generated build output; never application coverage.\n[assembly: System.Reflection.AssemblyTitle(\"Fixture\")]\n"};
const load = (name = 'full') => reports[name];
function tree(run) {
  const directory = fs.mkdtempSync('/mock/cobertura-');
  for (const [name, text] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(directory, name)), {recursive: true});
    fs.writeFileSync(path.join(directory, name), text);
  }
  try {return run(directory);} finally {fs.rmSync(directory, {recursive: true, force: true});}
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


test('report loading refuses non-files and oversized data before reading contents', () => tree(directory => {
  const filename = path.join(directory, 'report.xml');
  fs.writeFileSync(filename, load());
  assert.equal(adapter.readReport(filename), load());
  assert.throws(() => adapter.readReport(directory), /regular Cobertura report/);
  fs.writeFileSync(filename, ' '.repeat(16 * 1024 * 1024 + 1));
  assert.throws(() => adapter.readReport(filename), /at most 16 MiB/);
}));
