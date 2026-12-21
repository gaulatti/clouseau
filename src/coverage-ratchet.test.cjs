'use strict';
// Unit tests for the uncovered-count ratchet on the gate path. Every input is a plain object or Map: no filesystem,
// git, network, database or clock is touched.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const gate = require('./coverage-gate.cjs');
const changed = require('./coverage-changed.cjs');

const DIRECTORY = '/repo';
const FILE = '/repo/a.js';

// Repository-wide totals: [total, covered] per metric.
const base = {lines: [20, 12], branches: [32, 16]};          // 8 uncovered lines, 16 uncovered branches
const sameUncovered = {lines: [18, 10], branches: [30, 14]}; // lower ratio, same uncovered counts (8 and 16)

// No measured lines or branches changed in the pull request.
const noDetail = () => new Map();
const noChanged = () => new Map();

test('unchanged uncovered counts pass although the covered/total ratio fell', () => {
  assert.deepEqual(gate.enforceUncoveredRatchet(base, sameUncovered), []);
  assert.deepEqual(gate.changedGate({detail: noDetail(), changed: noChanged(), totals: sameUncovered, baseline: base, directory: DIRECTORY}),
    {lines: [0, 0], branches: [0, 0]});
});

test('the percentage comparison alone would reject the same candidate, so the count rule is what passes it', () => {
  assert.throws(() => changed.enforceChanged({detail: noDetail(), changed: noChanged(), totals: sameUncovered, baseline: base, directory: DIRECTORY}),
    /lines: repository-wide coverage fell below the base revision/);
});

test('an increase of one uncovered line fails', () => {
  const candidate = {lines: [20, 11], branches: [32, 16]}; // 9 uncovered lines
  assert.deepEqual(gate.enforceUncoveredRatchet(base, candidate),
    ['lines: repository-wide coverage fell below the base revision (base 12/20, now 11/20) (uncovered base 8, now 9)']);
  assert.throws(() => gate.changedGate({detail: noDetail(), changed: noChanged(), totals: candidate, baseline: base, directory: DIRECTORY}),
    /^Error: lines: repository-wide coverage fell below the base revision \(base 12\/20, now 11\/20\) \(uncovered base 8, now 9\)$/);
});

test('an increase of one uncovered branch fails', () => {
  const candidate = {lines: [20, 12], branches: [32, 15]}; // 17 uncovered branches
  assert.deepEqual(gate.enforceUncoveredRatchet(base, candidate),
    ['branches: repository-wide coverage fell below the base revision (base 16/32, now 15/32) (uncovered base 16, now 17)']);
  assert.throws(() => gate.changedGate({detail: noDetail(), changed: noChanged(), totals: candidate, baseline: base, directory: DIRECTORY}),
    /^Error: branches: repository-wide coverage fell below the base revision \(base 16\/32, now 15\/32\) \(uncovered base 16, now 17\)$/);
});

test('a decrease in one metric does not offset an increase in the other', () => {
  const candidate = {lines: [20, 11], branches: [40, 32]}; // lines +1 uncovered, branches fewer uncovered
  assert.deepEqual(gate.enforceUncoveredRatchet(base, candidate).map(line => line.slice(0, 6)), ['lines:']);
});

test('changed-line passthrough: a covered changed line passes and returns the changed-line counts', () => {
  const detail = new Map([[FILE, {lines: new Map([[1, true], [2, true]]), branches: []}]]);
  const changedMap = new Map([[FILE, new Set([2])]]);
  assert.deepEqual(gate.changedGate({detail, changed: changedMap, totals: base, baseline: base, directory: DIRECTORY}),
    {lines: [1, 1], branches: [0, 0]});
});

test('changed-line passthrough: an uncovered changed line fails with the unchanged changed-line message', () => {
  const detail = new Map([[FILE, {lines: new Map([[1, true], [2, false]]), branches: []}]]);
  const changedMap = new Map([[FILE, new Set([2])]]);
  assert.throws(() => gate.changedGate({detail, changed: changedMap, totals: base, baseline: base, directory: DIRECTORY}),
    /^Error: lines: 1 changed uncovered; uncovered: a\.js:2 line$/);
});

test('merged message: a changed uncovered branch and a ratchet branch failure keep changed-first order', () => {
  const detail = new Map([[FILE, {lines: new Map(), branches: [{from: 3, to: 5, covered: false}]}]]);
  const changedMap = new Map([[FILE, new Set([3])]]);
  const candidate = {lines: [20, 12], branches: [32, 15]};
  assert.throws(() => gate.changedGate({detail, changed: changedMap, totals: candidate, baseline: base, directory: DIRECTORY}),
    /^Error: branches: 1 changed uncovered; branches: repository-wide coverage fell below the base revision \(base 16\/32, now 15\/32\) \(uncovered base 16, now 17\); uncovered: a\.js:3 branch$/);
});

test('merged message: a changed uncovered line and a ratchet line failure keep lines before branches', () => {
  const detail = new Map([[FILE, {lines: new Map([[2, false]]), branches: [{from: 3, to: 5, covered: false}]}]]);
  const changedMap = new Map([[FILE, new Set([2, 3])]]);
  const candidate = {lines: [20, 11], branches: [32, 16]};
  assert.throws(() => gate.changedGate({detail, changed: changedMap, totals: candidate, baseline: base, directory: DIRECTORY}),
    /^Error: lines: 1 changed uncovered; lines: repository-wide coverage fell below the base revision \(base 12\/20, now 11\/20\) \(uncovered base 8, now 9\); branches: 1 changed uncovered; uncovered: a\.js:2 line, a\.js:3 branch$/);
});

test('a zero-total metric passes the ratchet', () => {
  const zero = {lines: [0, 0], branches: [0, 0]};
  assert.deepEqual(gate.enforceUncoveredRatchet(zero, zero), []);
  assert.deepEqual(gate.enforceUncoveredRatchet(base, {lines: [0, 0], branches: [0, 0]}), []);
});
