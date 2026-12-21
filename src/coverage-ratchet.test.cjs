'use strict';
// Unit tests for the uncovered-count ratchet on the gate path. Every input is a plain object or Map: no filesystem,
// git, network or database access.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const gate = require('./coverage-gate.cjs');

const DIRECTORY = '/w';
const FILE = '/w/a.js';

// `lines` and `branches` are the [total, covered] pairs of the repository-wide totals.
const gateWith = ({detail = new Map(), changed = new Map(), totals, baseline}) =>
  gate.changedGate({detail, changed, totals, baseline, directory: DIRECTORY});

const detailOf = (lines = [], branches = []) => new Map([[FILE, {lines: new Map(lines), branches}]]);
const changedOf = (...lines) => new Map([[FILE, new Set(lines)]]);

// The giorgia case: the same 8 uncovered lines and 16 uncovered branches on both sides, but the ratio fell
// (lines 2/10 -> 1/9, branches 4/20 -> 2/18). Deleting covered code must not fail the ratchet.
const BASE = {lines: [10, 2], branches: [20, 4]};
const DELETED_COVERED = {lines: [9, 1], branches: [18, 2]};

test('unchanged uncovered counts pass despite a lower coverage ratio', () => {
  assert.deepEqual(gate.enforceUncoveredRatchet(DELETED_COVERED, BASE), []);
  assert.deepEqual(gateWith({totals: DELETED_COVERED, baseline: BASE}), {lines: [0, 0], branches: [0, 0]});
});

test('the ratchet compares uncovered counts, not ratios: a higher ratio with the same uncovered count passes', () => {
  // 8 uncovered lines on both sides; the ratio rose from 2/10 to 92/100.
  assert.deepEqual(gate.enforceUncoveredRatchet({lines: [100, 92], branches: [20, 4]}, BASE), []);
});

test('an increase of one uncovered line fails', () => {
  const oneMoreLine = {lines: [10, 1], branches: [20, 4]};
  assert.deepEqual(gate.enforceUncoveredRatchet(oneMoreLine, BASE),
    ['lines: repository-wide coverage fell below the base revision (base uncovered 8, now uncovered 9)']);
  assert.throws(() => gateWith({totals: oneMoreLine, baseline: BASE}),
    {message: 'lines: repository-wide coverage fell below the base revision (base uncovered 8, now uncovered 9)'});
});

test('an increase of one uncovered branch fails', () => {
  const oneMoreBranch = {lines: [10, 2], branches: [20, 3]};
  assert.deepEqual(gate.enforceUncoveredRatchet(oneMoreBranch, BASE),
    ['branches: repository-wide coverage fell below the base revision (base uncovered 16, now uncovered 17)']);
  assert.throws(() => gateWith({totals: oneMoreBranch, baseline: BASE}),
    {message: 'branches: repository-wide coverage fell below the base revision (base uncovered 16, now uncovered 17)'});
});

test('lines and branches are independent: a decrease in one metric does not offset an increase in the other', () => {
  // Lines drop from 8 to 7 uncovered; branches rise from 16 to 17 uncovered. Only the branch half fails.
  assert.deepEqual(gate.enforceUncoveredRatchet({lines: [10, 3], branches: [20, 3]}, BASE),
    ['branches: repository-wide coverage fell below the base revision (base uncovered 16, now uncovered 17)']);
});

test('fewer uncovered lines and branches pass', () => {
  assert.deepEqual(gate.enforceUncoveredRatchet({lines: [10, 9], branches: [20, 19]}, BASE), []);
});

test('a zero-total metric has no uncovered items and passes', () => {
  assert.deepEqual(gate.enforceUncoveredRatchet({lines: [0, 0], branches: [0, 0]}, {lines: [0, 0], branches: [0, 0]}), []);
  assert.deepEqual(gateWith({totals: {lines: [5, 5], branches: [0, 0]}, baseline: {lines: [5, 5], branches: [0, 0]}}),
    {lines: [0, 0], branches: [0, 0]});
});

test('changed-line gating is unchanged: an uncovered changed line fails with its message', () => {
  assert.throws(() => gateWith({detail: detailOf([[2, false]]), changed: changedOf(2), totals: BASE, baseline: BASE}),
    {message: 'lines: 1 changed uncovered; uncovered: a.js:2 line'});
});

test('covered changed lines pass with the same counts returned as before', () => {
  assert.deepEqual(gateWith({detail: detailOf([[2, true], [3, false]], [{from: 2, to: 2, covered: true}]), changed: changedOf(2),
    totals: DELETED_COVERED, baseline: BASE}), {lines: [1, 1], branches: [1, 1]});
});

test('changed-line and ratchet failures merge in per-metric order, changed first, with the uncovered sample last', () => {
  // A changed uncovered branch plus a repository-wide branch regression.
  const detail = detailOf([], [{from: 3, to: 3, covered: false}]);
  const totals = {lines: [10, 2], branches: [20, 3]};
  assert.throws(() => gateWith({detail, changed: changedOf(3), totals, baseline: BASE}),
    {message: 'branches: 1 changed uncovered; branches: repository-wide coverage fell below the base revision (base uncovered 16, now uncovered 17); uncovered: a.js:3 branch'});
});

test('a changed uncovered line with a branch regression keeps line before branch', () => {
  const detail = detailOf([[2, false]], [{from: 5, to: 5, covered: true}]);
  const totals = {lines: [10, 2], branches: [20, 3]};
  assert.throws(() => gateWith({detail, changed: changedOf(2), totals, baseline: BASE}),
    {message: 'lines: 1 changed uncovered; branches: repository-wide coverage fell below the base revision (base uncovered 16, now uncovered 17); uncovered: a.js:2 line'});
});

test('a ratchet-only failure is reported without changed-line text', () => {
  const totals = {lines: [10, 1], branches: [20, 4]};
  assert.throws(() => gateWith({detail: detailOf([[2, true]]), changed: changedOf(2), totals, baseline: BASE}),
    {message: 'lines: repository-wide coverage fell below the base revision (base uncovered 8, now uncovered 9)'});
});
