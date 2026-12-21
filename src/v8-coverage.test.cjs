'use strict';

const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {evaluate, gate, paint, toLcov, toReport} = require('./v8-coverage.cjs');

const MODULE = `'use strict';
function pick(n) {
  if (n > 1) {
    return n === 2 ? 'two' : 'many';
  }
  return 'one';
}
module.exports = {pick};
`;

// Every fixture directory is removed when this file's tests finish, so a run leaves nothing in the temp directory.
const created = [];
// One real Node process per call list, each writing its own raw V8 report.
let launched = 0;
function permutations(items) {
  return items.length < 2 ? [items] : items.flatMap((item, index) => permutations(items.filter((_, other) => other !== index)).map(rest => [item, ...rest]));
}

const summary = measured => measured.map(file => ({path: file.path, lines: file.lines, branches: file.branches}));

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
