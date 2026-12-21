'use strict';
// Unit tests for the repository-wide uncovered-count ratchet. Every input is a plain mocked object or Map: no git,
// filesystem, network, database or cache access.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const gate = require('./coverage-gate.cjs');

const NO_DETAIL = () => new Map();
const NO_CHANGES = () => new Map();

// Base: 8 uncovered lines of 100 (ratio 0.92) and 16 uncovered branches of 100 (ratio 0.84).
const base = {lines: [100, 92], branches: [100, 84]};

test('unchanged uncovered counts pass although the covered ratio is lower', () => {
  // Candidate: still 8 uncovered lines and 16 uncovered branches, over smaller totals, so both ratios are lower.
  const candidate = {lines: [50, 42], branches: [60, 44]};
  assert.deepEqual(gate.changedGate({detail: NO_DETAIL(), changed: NO_CHANGES(), totals: candidate, baseline: base, directory: '/w'}),
    {lines: [0, 0], branches: [0, 0]});
  assert.doesNotThrow(() => gate.enforceUncoveredRatchet(candidate, base));
});

test('one more uncovered line fails and names the metric with base and candidate counts', () => {
  const candidate = {lines: [50, 41], branches: [100, 84]};
  assert.throws(() => gate.changedGate({detail: NO_DETAIL(), changed: NO_CHANGES(), totals: candidate, baseline: base, directory: '/w'}),
    /^Error: lines: repository-wide uncovered lines rose \(base 8 uncovered, now 9 uncovered\)$/);
  assert.throws(() => gate.enforceUncoveredRatchet(candidate, base), /lines: repository-wide uncovered lines rose/);
});

test('one more uncovered branch fails and names the metric with base and candidate counts', () => {
  const candidate = {lines: [100, 92], branches: [60, 43]};
  assert.throws(() => gate.changedGate({detail: NO_DETAIL(), changed: NO_CHANGES(), totals: candidate, baseline: base, directory: '/w'}),
    /^Error: branches: repository-wide uncovered branches rose \(base 16 uncovered, now 17 uncovered\)$/);
});

test('both metrics are reported when both uncovered counts rise', () => {
  const candidate = {lines: [100, 91], branches: [100, 83]};
  assert.throws(() => gate.enforceUncoveredRatchet(candidate, base),
    /^Error: lines: repository-wide uncovered lines rose \(base 8 uncovered, now 9 uncovered\); branches: repository-wide uncovered branches rose \(base 16 uncovered, now 17 uncovered\)$/);
});

test('a reduction in one metric does not offset an increase in the other', () => {
  const candidate = {lines: [100, 95], branches: [100, 83]};
  assert.throws(() => gate.enforceUncoveredRatchet(candidate, base), /^Error: branches: repository-wide uncovered branches rose/);
});

test('a changed uncovered line still fails with the changed-line message', () => {
  const detail = new Map([['/w/a.js', {lines: new Map([[2, false]]), branches: []}]]);
  const changed = new Map([['/w/a.js', new Set([2])]]);
  assert.throws(() => gate.changedGate({detail, changed, totals: base, baseline: base, directory: '/w'}),
    /^Error: lines: 1 changed uncovered; uncovered: a\.js:2 line$/);
});

test('changed-line coverage passes when every changed line and branch is covered and the uncovered counts hold', () => {
  const detail = new Map([['/w/a.js', {lines: new Map([[2, true]]), branches: [{from: 2, to: 2, covered: true}]}]]);
  const changed = new Map([['/w/a.js', new Set([2])]]);
  assert.deepEqual(gate.changedGate({detail, changed, totals: {lines: [50, 42], branches: [60, 44]}, baseline: base, directory: '/w'}),
    {lines: [1, 1], branches: [1, 1]});
});

test('a zero-total metric passes when its uncovered count is zero on both sides', () => {
  const zero = {lines: [0, 0], branches: [0, 0]};
  assert.deepEqual(gate.changedGate({detail: NO_DETAIL(), changed: NO_CHANGES(), totals: zero, baseline: zero, directory: '/w'}),
    {lines: [0, 0], branches: [0, 0]});
  assert.doesNotThrow(() => gate.enforceUncoveredRatchet({lines: [0, 0], branches: [4, 2]}, {lines: [0, 0], branches: [4, 2]}));
});
