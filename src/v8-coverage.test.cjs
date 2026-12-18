'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {memoryFs, install} = require('../test/memory-fs.cjs');
const {evaluate, gate, paint, toLcov, toReport} = require('./v8-coverage.cjs');
const {pathToFileURL} = require('node:url');

function fixture(t) {
  const fs = memoryFs(); install(t, fs);
  fs.mkdirSync('/project/src/nested', {recursive: true});
  fs.mkdirSync('/reports');
  fs.writeFileSync('/project/src/a.cjs', 'a\nb\n');
  fs.writeFileSync('/project/src/nested/b.js', 'x');
  for (const name of ['skip.test.cjs', 'skip.int.spec.cjs', 'notes.txt']) fs.writeFileSync(`/project/src/${name}`, 'ignored');
  const options = {root: '/project', source: 'src', coverage: '/reports'};
  const report = (index, count) => fs.writeFileSync(`/reports/coverage-${index}-2-0.json`, JSON.stringify({result: [
    {url: 'node:fs', functions: []}, {url: 'file:///foreign.cjs', functions: []},
    {url: pathToFileURL('/project/src/a.cjs').href, functions: [{isBlockCoverage: true, ranges: [
      {startOffset: 0, endOffset: 4, count: 1}, {startOffset: 2, endOffset: 4, count}]}]},
    {url: 'file:///project/src/nested/b.js', functions: [{isBlockCoverage: false, ranges: [{startOffset: 0, endOffset: 1, count: 1}]}]},
  ]}));
  return {fs, options, report};
}

test('mocked process reports merge independently of report order and preserve gaps', t => {
  const {fs, options, report} = fixture(t);
  fs.writeFileSync('/reports/ignored.json', 'invalid');
  report(1, 0);
  const gap = evaluate(options);
  assert.deepEqual(gap.map(file => file.path), ['src/a.cjs', 'src/nested/b.js']);
  assert.deepEqual(gap[0].lines, [{number: 1, count: 1}, {number: 2, count: 0}]);
  assert.deepEqual(gap[0].branches, [{line: 2, count: 0}]);
  report(2, 2);
  const first = evaluate(options);
  report(1, 2); report(2, 0);
  assert.deepEqual(evaluate(options), first);
  assert.ok(first.every(file => file.lines.every(line => line.count > 0)));
  let output = '';
  assert.equal(gate({...options, lcov: '/out.lcov', stdout: {write: text => {output = text;}}}), 0);
  assert.match(output, /Coverage is 100%/);
  assert.match(fs.readFileSync('/out.lcov', 'utf8'), /BRDA:2,0,0,2/);
  fs.rmSync('/reports/coverage-1-2-0.json');
  assert.equal(gate({...options, lcov: '/out.lcov', stdout: {write() {}}}), 1);
  fs.rmSync('/project/src'); fs.mkdirSync('/project/src');
  assert.throws(() => evaluate(options), /No production source/);
});

test('painting sorts nested ranges and clamps oversized offsets', () => {
  const nested = {ranges: [{startOffset: 2, endOffset: 4, count: 7}]};
  const outer = {ranges: [{startOffset: 0, endOffset: 8, count: 1}, {startOffset: 6, endOffset: 99, count: 0}]};
  const sibling = {ranges: [{startOffset: 2, endOffset: 3, count: 9}]};
  assert.deepEqual([...paint([nested, outer, sibling], 8)], [1, 1, 9, 7, 1, 1, 0, 0]);
});

test('LCOV and report rendering include empty files, line gaps and branch gaps', () => {
  const files = [{path: 'src/a.cjs', lines: [{number: 1, count: 1}, {number: 2, count: 0}], branches: [{line: 2, count: 0}]},
    {path: 'src/empty.js', lines: [], branches: []}];
  assert.match(toLcov(files), /LF:2\nLH:1\nBRDA:2,0,0,0\nBRF:1\nBRH:0/);
  assert.match(toReport(files), /uncovered lines: 2 \| uncovered branches at lines: 2/);
  assert.match(toReport(files), /src\/empty.js \| line 100.00% \| branch 100.00%/);
  assert.match(toReport(files), /below 100%/);
});
