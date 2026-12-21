'use strict';
// Mocked unit tests for the LCOV reader and the coverage gate's text-report path. Every filesystem call the production code
// makes (realpathSync, readdirSync, statSync, readFileSync, existsSync) is served from an in-memory tree installed with
// node:test mock.method, so nothing touches the disk. The filesystem-backed counterpart is coverage-lcov.int.spec.cjs, which
// no CI unit-test command runs.
const {test, mock, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gate = require('./coverage-gate.cjs');
const {evaluate, toLcov} = require('./v8-coverage.cjs');

afterEach(() => mock.restoreAll());

const ROOT = path.resolve('/virtual/checkout');
const enoent = (operation, file) => Object.assign(new Error(`ENOENT: no such file or directory, ${operation} '${file}'`), {code: 'ENOENT'});

// The in-memory tree. Keys of `files` are relative to ROOT/src; a string is a file's text, and {link} is a symbolic link to
// another file under ROOT/src. Returns `write`, which adds or replaces a file given a path relative to ROOT.
function install(files) {
  const nodes = new Map();
  const ensureDirectory = directory => {
    if (nodes.has(directory)) return;
    if (directory !== path.dirname(directory)) ensureDirectory(path.dirname(directory));
    nodes.set(directory, {kind: 'dir'});
  };
  const put = (file, value) => {
    ensureDirectory(path.dirname(file));
    nodes.set(file, value);
  };
  const source = name => path.join(ROOT, 'src', name);
  ensureDirectory(source(''));
  for (const [name, value] of Object.entries(files)) {
    put(source(name), typeof value === 'string' ? {kind: 'file', text: value} : {kind: 'link', target: source(value.link)});
  }
  const follow = file => {
    let node = nodes.get(file);
    for (let hops = 0; node?.kind === 'link' && hops < 8; hops++) node = nodes.get(node.target);
    return node?.kind === 'link' ? undefined : node;
  };
  const realpath = file => {
    const node = nodes.get(file);
    if (!node) throw enoent('realpath', file);
    return node.kind === 'link' ? realpath(node.target) : file;
  };
  mock.restoreAll();
  mock.method(fs, 'realpathSync', file => realpath(path.resolve(file)));
  mock.method(fs, 'statSync', (file, options) => {
    const node = follow(path.resolve(file));
    if (!node) {
      if (options?.throwIfNoEntry === false) return undefined;
      throw enoent('stat', file);
    }
    return {isFile: () => node.kind === 'file', isDirectory: () => node.kind === 'dir'};
  });
  mock.method(fs, 'existsSync', file => follow(path.resolve(file)) !== undefined);
  mock.method(fs, 'readFileSync', file => {
    const node = follow(path.resolve(file));
    if (node?.kind !== 'file') throw enoent('open', file);
    return node.text;
  });
  mock.method(fs, 'readdirSync', (directory, options) => {
    const folder = path.resolve(directory);
    if (nodes.get(folder)?.kind !== 'dir') throw enoent('scandir', directory);
    const children = [...nodes.keys()].filter(file => file !== folder && path.dirname(file) === folder).map(file => ({file, name: path.basename(file)}))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    if (!options?.withFileTypes) return children.map(child => child.name);
    return children.map(({file, name}) => {
      const node = nodes.get(file);
      return {name, isDirectory: () => node.kind === 'dir', isFile: () => node.kind === 'file', isSymbolicLink: () => node.kind === 'link'};
    });
  });
  return {write: (relative, text) => put(path.join(ROOT, relative), {kind: 'file', text})};
}

// Runs `run` against the in-memory checkout ROOT, whose src holds `files`.
function tree(run, files = {'a.cjs': 'module.exports = 1;\n', 'b.mjs': 'export default 2;\n'}) {
  const memory = install(files);
  return run(ROOT, memory);
}

const record = (file, {da = ['1,1'], br = ['1,0,0,1'], extra = [], lf = da.length, lh = da.filter(row => !row.endsWith(',0')).length,
  brf = br.length, brh = br.filter(row => !/,(?:0|-)$/.test(row)).length} = {}) =>
  ['TN:', `SF:${file}`, ...extra, ...da.map(row => `DA:${row}`), `LF:${lf}`, `LH:${lh}`, ...br.map(row => `BRDA:${row}`),
    `BRF:${brf}`, `BRH:${brh}`, 'end_of_record', ''].join('\n');
const both = options => record('src/a.cjs', options) + record('src/b.mjs');
const measure = (directory, text) => gate.counters(text, 'src', 'lcov', directory);
const rejects = (text, expected, files) => tree(directory => assert.throws(() => measure(directory, text), expected), files);

test('exact and partial LCOV counts are measured per distinct line and branch', () => tree(directory => {
  assert.deepEqual(measure(directory, both()), {lines: [2, 2], branches: [2, 2]});
  assert.deepEqual(measure(directory, both({da: ['1,1', '1,0', '2,0'], br: ['1,0,0,-', '1,0,1,2'], extra: ['FN:1,f', 'FNDA:1,f', 'FNF:1', 'FNH:1'], lf: 2, lh: 1, brf: 2, brh: 1})),
    {lines: [3, 2], branches: [3, 2]});
  assert.deepEqual(measure(directory, both({da: ['1,0'], br: ['1,0,0,0']}).replace(/\n/g, '\r\n')), {lines: [2, 1], branches: [2, 1]});
}));

// gaulatti/ariston#217: lcov 2.x writes VER:, FNL: and FNA: records. A tag the reader does not measure is ignored and named
// in a capped note, inside or outside a source record; a malformed measured record still fails.
test('unrecognized LCOV record tags are ignored and noted, never a failure', () => tree(directory => {
  const lcov2 = 'VER:2.0\n' + both({extra: ['VER:2.0', 'FNL:0,1,1', 'FNA:0,1,f', 'XX:1', 'garbage']});
  const notes = [];
  assert.deepEqual(gate.counters(lcov2, 'src', 'lcov', directory, undefined, {notes}), {lines: [2, 2], branches: [2, 2]});
  assert.deepEqual(notes, ['the lcov report has unrecognized record tags, which were ignored: FNA, FNL, VER, XX, garbage']);
  const many = both({extra: Array.from({length: 15}, (_, index) => `T${String(index).padStart(2, '0')}:1`)});
  const capped = [];
  gate.counters(many, 'src', 'lcov', directory, undefined, {notes: capped});
  assert.equal(capped[0].split(': ')[1].split(', ').length, 10, 'the named tags are capped');
  assert.deepEqual(measure(directory, both({extra: ['XX:1']})), {lines: [2, 2], branches: [2, 2]}, 'no notes sink is required');
  assert.throws(() => measure(directory, both({extra: ['VER:2.0'], da: ['1,x']})), /nonnegative safe integers/);
  assert.throws(() => measure(directory, 'BRDA:1,0,0,1\n' + both()), /outside a source record/);
}));

test('the gate reads a text report from disk and enforces exactness', () => tree((directory, memory) => {
  memory.write(path.join('node.lcov'), both());
  assert.equal(gate.main(['check', path.join(directory, 'node.lcov'), path.join(directory, 'src'), 'lcov'], {cwd: directory, stdout: () => {}, stderr: () => {}}), 0);
  memory.write(path.join('node.lcov'), both({da: ['1,0'], br: ['1,0,0,0']}));
  assert.equal(gate.main(['check', path.join(directory, 'node.lcov'), path.join(directory, 'src'), 'lcov'], {cwd: directory, stdout: () => {}, stderr: () => {}}), 1);
}));

test('the repository V8 writer output is readable by the reader', () => tree((directory, memory) => {
  const ranges = name => ({url: `file://${path.join(directory, 'src', name)}`, functions: [{functionName: '', isBlockCoverage: true,
    ranges: [{startOffset: 0, endOffset: 18, count: 1}]}]});
  memory.write('raw/coverage-1-2-3.json', JSON.stringify({result: [ranges('a.cjs'), ranges('b.mjs')]}));
  const files = evaluate({root: directory, source: 'src', coverage: path.join(directory, 'raw')});
  const counts = measure(directory, toLcov(files));
  assert.equal(counts.lines[0], 2);
  assert.equal(counts.lines[1], 2);
}));

test('LCOV names the cause and the repairs when application source coverage is missing', () => tree((directory, memory) => {
  assert.throws(() => measure(directory, record('src/a.cjs')), error => /^Missing application source coverage: .*b\.mjs\nLikely causes and repairs:\n1\. .*--coverageProvider=v8/.test(error.message) &&
    /2\. .*source_directory/.test(error.message) && /3\. No test imports/.test(error.message) && !/Detected:/.test(error.message));
  memory.write('src/.clouseau-ci/x.cjs', 'module.exports = 1;\n');
  memory.write('src/shape.types.ts', 'export type S = string;\n');
  assert.throws(() => measure(directory, record('src/a.cjs')), error => /Detected: 1 missing file\(s\) have type-only names/.test(error.message) &&
    /Detected: 1 missing file\(s\) are under a \.clouseau-ci directory/.test(error.message));
}));

test('malformed, partial, foreign and ambiguous LCOV cannot claim coverage', () => {
  rejects(undefined, /Expected an LCOV report as text/);
  rejects('', /Expected a nonempty LCOV report/);
  rejects('TN:\n', /Expected a nonempty LCOV report/);
  rejects('SF:src/a.cjs\n', /missing end_of_record/);
  rejects(record('src/a.cjs') + 'SF:src/b.mjs\nSF:src/a.cjs\n', /missing end_of_record/);
  rejects('end_of_record\n', /no source file/);
  rejects('DA:1,1\n' + both(), /outside a source record/);
  rejects(record('src/a.cjs'), /Missing application source coverage/);
  rejects(both() + record('src/a.cjs'), /Unexpected or duplicate/);
  rejects(both() + record('src/ghost.cjs'), /Unexpected or duplicate/);
  rejects(record('src/a.cjs', {da: ['1,x']}) + record('src/b.mjs'), /nonnegative safe integers/);
  rejects(record('src/a.cjs', {da: ['1']}) + record('src/b.mjs'), /nonnegative safe integers/);
  rejects(record('src/a.cjs', {br: ['1,0,0']}) + record('src/b.mjs'), /nonnegative safe integers/);
  rejects(record('src/a.cjs', {da: ['99999999999999999999,1']}) + record('src/b.mjs'), /nonnegative safe integers/);
  rejects(record('src/a.cjs', {lf: 5}) + record('src/b.mjs'), /totals do not match/);
  rejects(record('src/a.cjs', {lh: 0}) + record('src/b.mjs'), /totals do not match/);
  rejects(record('src/a.cjs', {brf: 0}) + record('src/b.mjs'), /totals do not match/);
  rejects(record('src/a.cjs', {brh: 0}) + record('src/b.mjs'), /totals do not match/);
  rejects(['SF:src/a.cjs', 'DA:1,1', 'end_of_record', ''].join('\n') + record('src/b.mjs'), /totals do not match/);
});

// A DA hit count or BRDA taken count of any digit length is measured, clamped to the safe range: a huge count is covered,
// zero and '-' stay uncovered. Line numbers and totals stay strict, and a failure names the tag and the value.
test('huge DA hit and BRDA taken counts are covered, zero and "-" stay uncovered, strict fields still fail', () => tree(directory => {
  assert.deepEqual(measure(directory, both({da: ['12,18446744073709551615']})), {lines: [2, 2], branches: [2, 2]});
  assert.deepEqual(measure(directory, both({da: ['12,0']})), {lines: [2, 1], branches: [2, 2]});
  assert.deepEqual(measure(directory, both({da: ['0,0']})), {lines: [2, 1], branches: [2, 2]});
  assert.deepEqual(measure(directory, both({br: ['3,0,0,18446744073709551615']})), {lines: [2, 2], branches: [2, 2]});
  assert.deepEqual(measure(directory, both({br: ['3,0,0,-']})), {lines: [2, 2], branches: [2, 1]});
  assert.deepEqual(measure(directory, both({br: ['3,0,0,0']})), {lines: [2, 2], branches: [2, 1]});
  const failing = (text, expected) => assert.throws(() => measure(directory, text), expected);
  failing(record('src/a.cjs', {da: ['18446744073709551615,1']}) + record('src/b.mjs'), /nonnegative safe integers: DA line 18446744073709551615/);
  failing(record('src/a.cjs', {da: ['12,-1']}) + record('src/b.mjs'), /nonnegative safe integers: DA hits -1/);
  failing(record('src/a.cjs', {lf: 'abc'}) + record('src/b.mjs'), /nonnegative safe integers: LF abc/);
  failing(record('src/a.cjs', {br: ['3,0,0,x']}) + record('src/b.mjs'), /nonnegative safe integers: BRDA taken x/);
  assert.throws(() => measure(directory, record('src/a.cjs', {da: [`12,${'x'.repeat(60)}`]}) + record('src/b.mjs')), error =>
    error.message.startsWith('LCOV numbers must be nonnegative safe integers: DA hits ') &&
    error.message.includes(`DA hits ${'x'.repeat(40)}`) && !error.message.includes('x'.repeat(41)));
}));

test('reports outside the application inventory are ignored and bad inventories fail closed', () => {
  tree(directory => {
    const text = both() + record('src/ignored.test.cjs') + record('src/test/helper.cjs') + record('../elsewhere.cjs');
    assert.deepEqual(measure(directory, text), {lines: [2, 2], branches: [2, 2]});
  }, {'a.cjs': 'module.exports = 1;\n', 'b.mjs': 'export default 2;\n', 'ignored.test.cjs': '', 'test/helper.cjs': ''});
  rejects(both(), /No application JS\/TS sources found/, {});
  rejects(both(), /ignore directives are not allowed/, {'a.cjs': '/* c8 ignore next */\n', 'b.mjs': ''});
  tree(directory => {
    assert.throws(() => measure(directory, both()), /Symbolic or escaped/);
  }, {'a.cjs': 'module.exports = 1;\n', 'b.mjs': 'export default 2;\n', 'link.cjs': {link: 'a.cjs'}});
});
