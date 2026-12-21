'use strict';
// Unit tests for the uncovered-count ratchet on the gate path. Every input is a plain object or Map: no filesystem, git,
// network, database, cache or clock is touched.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const gate = require('./coverage-gate.cjs');

const DIR = '/w';
const FILE = '/w/a.js';

// Measured detail for one file: lines as a Map of line -> covered, branches as {from, to, covered} records.
const detail = (lines, branches = []) => new Map([[FILE, {lines: new Map(lines), branches}]]);
// assert.throws with a RegExp tests String(error), which starts with 'Error:'; match the message instead.
const message = re => error => re.test(error.message);
const changedAt = (...lines) => new Map([[FILE, new Set(lines)]]);

// The giorgia case: 8 uncovered lines and 16 uncovered branches on both sides, with a lower covered/total ratio.
const BASE = {lines: [100, 92], branches: [40, 24]};
const SAME_UNCOVERED_LOWER_RATIO = {lines: [90, 82], branches: [36, 20]};

test('unchanged uncovered counts pass despite a lower coverage ratio', () => {
  assert.doesNotThrow(() => gate.enforceUncoveredRatchet(BASE, SAME_UNCOVERED_LOWER_RATIO));
  assert.equal(gate.enforceUncoveredRatchet(BASE, SAME_UNCOVERED_LOWER_RATIO), SAME_UNCOVERED_LOWER_RATIO);
  const result = gate.changedGate({detail: new Map(), changed: new Map(), totals: SAME_UNCOVERED_LOWER_RATIO, baseline: BASE, directory: DIR});
  assert.deepEqual(result, {lines: [0, 0], branches: [0, 0]});
});

test('an increase of one uncovered line fails', () => {
  const totals = {lines: [100, 91], branches: [40, 24]};
  assert.throws(() => gate.enforceUncoveredRatchet(BASE, totals),
    message(/^lines: repository-wide coverage fell below the base revision \(base 92\/100, now 91\/100\) \(uncovered base 8, now 9\)$/));
  assert.throws(() => gate.changedGate({detail: new Map(), changed: new Map(), totals, baseline: BASE, directory: DIR}),
    message(/^lines: repository-wide coverage fell below the base revision/));
});

test('an increase of one uncovered branch fails', () => {
  const totals = {lines: [100, 92], branches: [40, 23]};
  assert.throws(() => gate.enforceUncoveredRatchet(BASE, totals),
    message(/^branches: repository-wide coverage fell below the base revision \(base 24\/40, now 23\/40\) \(uncovered base 16, now 17\)$/));
  assert.throws(() => gate.changedGate({detail: new Map(), changed: new Map(), totals, baseline: BASE, directory: DIR}),
    message(/^branches: repository-wide coverage fell below the base revision/));
});

test('a metric with a zero total passes against any base', () => {
  const zero = {lines: [0, 0], branches: [0, 0]};
  assert.doesNotThrow(() => gate.enforceUncoveredRatchet({lines: [5, 5], branches: [2, 2]}, zero));
  assert.doesNotThrow(() => gate.enforceUncoveredRatchet(zero, zero));
});

test('a changed-line failure keeps its text and blocks the gate by itself', () => {
  const lines = [[1, true], [2, false]];
  assert.throws(() => gate.changedGate({detail: detail(lines), changed: changedAt(2), totals: BASE, baseline: BASE, directory: DIR}),
    message(/^lines: 1 changed uncovered; uncovered: a\.js:2 line$/));
  const branches = [{from: 3, to: 5, covered: false}];
  assert.throws(() => gate.changedGate({detail: detail([], branches), changed: changedAt(4), totals: BASE, baseline: BASE, directory: DIR}),
    message(/^branches: 1 changed uncovered; uncovered: a\.js:3 branch$/));
});

test('changed-line coverage that is fully covered returns the changed-line counts', () => {
  const result = gate.changedGate({detail: detail([[1, true], [2, true], [3, false]], [{from: 2, to: 2, covered: true}]),
    changed: changedAt(1, 2), totals: BASE, baseline: BASE, directory: DIR});
  assert.deepEqual(result, {lines: [2, 2], branches: [1, 1]});
});

test('the merged message puts the changed-line failure first and keeps the repository-wide text', () => {
  // One changed uncovered branch plus one extra uncovered branch repository-wide.
  const totals = {lines: [100, 92], branches: [40, 23]};
  const branches = [{from: 3, to: 5, covered: false}];
  assert.throws(() => gate.changedGate({detail: detail([], branches), changed: changedAt(4), totals, baseline: BASE, directory: DIR}),
    message(/^branches: 1 changed uncovered; branches: repository-wide coverage fell below the base revision \(base 24\/40, now 23\/40\) \(uncovered base 16, now 17\); uncovered: a\.js:3 branch$/));
});

test('per metric, the changed-line failure precedes the ratchet failure for the same metric', () => {
  const totals = {lines: [100, 91], branches: [40, 23]};
  assert.throws(() => gate.changedGate({detail: detail([[2, false]]), changed: changedAt(2), totals, baseline: BASE, directory: DIR}),
    message(/^lines: 1 changed uncovered; lines: repository-wide coverage fell below the base revision \(base 92\/100, now 91\/100\) \(uncovered base 8, now 9\); branches: repository-wide coverage fell below the base revision \(base 24\/40, now 23\/40\) \(uncovered base 16, now 17\); uncovered: a\.js:2 line$/));
});

test('a ratchet failure alone is thrown without any changed-line text', () => {
  const totals = {lines: [100, 91], branches: [40, 24]};
  assert.throws(() => gate.changedGate({detail: detail([[1, true]]), changed: changedAt(1), totals, baseline: BASE, directory: DIR}),
    (error) => /^lines: repository-wide coverage fell below the base revision/.test(error.message) && !/changed uncovered/.test(error.message));
});

test('a non-changed error from the changed-line check is rethrown unchanged', () => {
  const broken = new Map([[FILE, {lines: new Map([[1, true]]), branches: 42}]]);
  assert.throws(() => gate.changedGate({detail: broken, changed: changedAt(1), totals: BASE, baseline: BASE, directory: DIR}),
    (error) => error instanceof TypeError);
});

test('an error whose head is not a changed-line failure is rethrown unchanged', () => {
  // A mocked changed-line map that throws a message with the sample marker but a non-changed head: it is not absorbed.
  const changedThatThrows = {get: () => { throw new Error('disk gone; uncovered: a.js:1 line'); }};
  assert.throws(() => gate.changedGate({detail: detail([[1, false]]), changed: changedThatThrows, totals: BASE, baseline: BASE, directory: DIR}),
    message(/^disk gone; uncovered: a\.js:1 line$/));
});
