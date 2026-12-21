'use strict';
// Filesystem/process scenarios are preserved in v8-coverage.int.spec.cjs.
const {test, after} = require('node:test');

const assert = require('node:assert/strict');

const path = require('node:path');

const {evaluate, gate, paint, toLcov, toReport} = require('./v8-coverage.cjs');

function permutations(items) {
  return items.length < 2 ? [items] : items.flatMap((item, index) => permutations(items.filter((_, other) => other !== index)).map(rest => [item, ...rest]));
}

test('enclosing functions are painted before nested ones whatever order V8 lists them in', () => {
  const nested = {ranges: [{startOffset: 2, endOffset: 4, count: 7}]};
  const outer = {ranges: [{startOffset: 0, endOffset: 8, count: 1}, {startOffset: 6, endOffset: 99, count: 0}]};
  const sibling = {ranges: [{startOffset: 2, endOffset: 3, count: 9}]};
  for (const order of permutations([nested, outer, sibling])) {
    assert.deepEqual([...paint(order, 8)], [1, 1, 9, 7, 1, 1, 0, 0]);
  }
});

test('LCOV and the text report describe lines and branches and files without branches read as complete', () => {
  const measured = [{path: 'src/a.cjs', lines: [{number: 1, count: 2}, {number: 3, count: 0}], branches: [{line: 3, count: 0}, {line: 4, count: 5}]},
    {path: 'src/b.cjs', lines: [{number: 1, count: 1}], branches: []}];
  assert.equal(toLcov(measured), [
    'TN:', 'SF:src/a.cjs', 'DA:1,2', 'DA:3,0', 'LF:2', 'LH:1', 'BRDA:3,0,0,0', 'BRDA:4,1,0,5', 'BRF:2', 'BRH:1', 'end_of_record',
    'TN:', 'SF:src/b.cjs', 'DA:1,1', 'LF:1', 'LH:1', 'BRF:0', 'BRH:0', 'end_of_record', ''].join('\n'));
  assert.equal(toReport(measured), [
    'src/a.cjs | line 50.00% | branch 50.00% | uncovered lines: 3 | uncovered branches at lines: 3',
    'src/b.cjs | line 100.00% | branch 100.00% | uncovered lines:  | uncovered branches at lines: ',
    'Coverage is below 100% for lines or branches.', ''].join('\n'));
  assert.match(toReport(measured.slice(1)), /Coverage is 100% for lines and branches\.\n$/);
});

test('the gate measures mocked process reports, nested sources, empty trees and both coverage outcomes', t => {
  const fs = require('node:fs');
  const {pathToFileURL} = require('node:url');
  const memoryFs = require('../test/memory-fs.cjs');
  memoryFs(t);
  const root = '/virtual/coverage';
  fs.mkdirSync(root + '/src/nested', {recursive: true}); fs.mkdirSync(root + '/raw');
  fs.writeFileSync(root + '/src/a.cjs', 'a;\nb;\n'); fs.writeFileSync(root + '/src/nested/b.js', 'c;\n');
  fs.writeFileSync(root + '/src/a.test.cjs', 'ignored'); fs.writeFileSync(root + '/src/notes.txt', 'ignored');
  const range = (startOffset, endOffset, count) => ({startOffset, endOffset, count});
  const script = (name, functions) => ({url: pathToFileURL(root + '/src/' + name).href, functions});
  const report = count => ({result: [
    {url: 'node:fs', functions: []}, {url: 'file:///foreign.js', functions: []},
    script('a.cjs', [{isBlockCoverage: true, ranges: [range(0, 6, 1), range(3, 5, count), range(0, 2, 1)]},
      {isBlockCoverage: false, ranges: [range(1, 2, 1)]}]),
  ]});
  const out = []; const stdout = {write: text => out.push(text)};
  fs.writeFileSync(root + '/raw/coverage-1-2-0.json', JSON.stringify(report(0)));
  assert.equal(gate({root, source: 'src', coverage: root + '/raw', lcov: root + '/out', stdout}), 1);
  assert.match(out.at(-1), /below 100%/);
  fs.rmSync(root + '/src/nested/b.js');
  fs.writeFileSync(root + '/raw/coverage-1-2-0.json', JSON.stringify(report(1)));
  assert.equal(gate({root, source: 'src', coverage: root + '/raw', lcov: root + '/out', stdout}), 0);
  assert.match(fs.readFileSync(root + '/out', 'utf8'), /LH:2/);
  fs.rmSync(root + '/src/a.cjs');
  assert.throws(() => evaluate({root, source: 'src', coverage: root + '/raw'}), /No production source/);
});
