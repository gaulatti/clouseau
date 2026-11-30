'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validateEvidence, frozenSeam, resolveUnitMissing} = require('./integration-evidence.cjs');
const snapshot = {sources: {a: {content: 'a\nnext'}, b: {content: 'b'}, old: {content: 'old'}},
  files: [{path: 'a', head_source: 'a'}, {path: 'b', head_source: 'b'}, {path: 'gone', base_source: 'old'}]};
const proof = source => ({source, start: 1, end: 1, quote: snapshot.sources[source].content.split('\n')[0]});
const edge = {id: 's', a: {path: 'a', unit: 'u0'}, b: {path: 'b', unit: 'u1'}};
const dependency = (path = 'b', state = 'missing') => ({path, state, reason: 'needed', evidence: []});
const report = (dependencies = [dependency()], state = 'unresolved') => ({coverage: {sources: [], dependencies}, evidence: [],
  gates: [{name: 'review_completeness', state, reason: 'needed'}]});
const part = report => ({view: {unit: {id: 'u0', owned: ['a']}}, report});
const row = {seam: 's', state: 'checked', reason: 'read', evidence: [proof('a'), proof('b')]};

test('integration citations require exact known nonempty source ranges and strict fields', () => {
  assert.deepEqual(validateEvidence([proof('a')], snapshot), [proof('a')]);
  for (const evidence of [null, {}, [null], [{...proof('a'), extra: true}], [{...proof('a'), source: 1}], [{...proof('a'), source: 'unknown'}],
    [{...proof('a'), start: 0}], [{...proof('a'), start: 1.5}], [{...proof('a'), end: 0}],
    [{...proof('a'), end: 9}], [{...proof('a'), end: 1.5}], [{...proof('a'), quote: ''}],
    [{...proof('a'), quote: ' '}], [{...proof('a'), quote: 1}], [{...proof('a'), quote: 'forged'}]]) {
    assert.throws(() => validateEvidence(evidence, snapshot), /exact frozen-source/);
  }
});

test('frozen windows are exact bounded lines, including removed endpoints and explicit truncation', () => {
  assert.equal(frozenSeam(edge, snapshot).frozen_sources.length, 2);
  assert.equal(frozenSeam({...edge, b: {path: 'gone'}}, snapshot).frozen_sources[1].source, 'old');
  const large = structuredClone(snapshot);
  large.sources.a.content = 'x'.repeat(2001);
  assert.equal(frozenSeam(edge, large).frozen_sources.length, 1);
  large.sources.a.content = '\nfirst\n' + Array(8).fill('next').join('\n');
  const window = frozenSeam(edge, large).frozen_sources[0];
  assert.equal(window.start, 2); assert.equal(window.end, 7); assert.equal(window.truncated, true);
  large.sources.a.content = 'short\n' + 'x'.repeat(2000);
  assert.equal(frozenSeam(edge, large).frozen_sources[0].end, 1);
});

test('clearance preserves missing inventory, independent gates and missing declarations by other units', () => {
  const original = report(); const before = structuredClone(original);
  const merged = structuredClone(original);
  resolveUnitMissing([part(original)], [row], [edge], snapshot, merged);
  assert.equal(merged.coverage.dependencies[0].state, 'inspected');
  assert.equal(merged.gates[0].state, 'satisfied');
  assert.deepEqual(original, before);
  for (const state of ['violated', 'inapplicable', 'satisfied']) {
    const original = report([dependency()], state); const merged = structuredClone(original);
    resolveUnitMissing([part(original)], [row], [edge], snapshot, merged);
    assert.equal(merged.gates[0].state, state);
  }
  const missingSource = report(); missingSource.coverage.sources.push({source: 'a', state: 'missing'});
  const held = structuredClone(missingSource);
  resolveUnitMissing([part(missingSource)], [row], [edge], snapshot, held);
  assert.equal(held.gates[0].state, 'unresolved');
  for (const other of [report([], 'unresolved'), report([dependency()], 'unresolved')]) {
    const merged = report();
    resolveUnitMissing([part(report()), {view: {unit: {id: 'u2', owned: ['other']}}, report: other}], [row], [edge], snapshot, merged);
    assert.equal(merged.gates[0].state, 'unresolved');
  }
  const inspected = report([dependency('b', 'inspected')], 'satisfied');
  resolveUnitMissing([part(inspected)], [row], [edge], snapshot, structuredClone(inspected));
  const noCoverage = {gates: []};
  assert.equal(resolveUnitMissing([], [], [], snapshot, noCoverage), undefined);
});

test('matching is specific to the unit, foreign endpoint, seam id and frozen head source', () => {
  for (const seam of [{...edge, id: 'other'}, {...edge, b: {...edge.b, unit: 'u0'}},
    {...edge, a: {...edge.a, path: 'not-owned'}}, {...edge, b: {path: 'gone', unit: 'u1'}}]) {
    const original = report(); const merged = structuredClone(original);
    resolveUnitMissing([part(original)], [row], [seam], snapshot, merged);
    assert.equal(merged.coverage.dependencies[0].state, 'missing');
  }
  const original = report(); const other = report([dependency('a')]);
  const merged = report([dependency(), dependency('a')]);
  resolveUnitMissing([part(original), {view: {unit: {id: 'u1', owned: ['b']}}, report: other}], [row], [edge], snapshot, merged);
  assert.equal(merged.evidence.length, 2, 'shared proof is registered only once');
});

test('a removed owning endpoint can resolve its dependency using frozen base proof', () => {
  const original = report(); const merged = structuredClone(original);
  resolveUnitMissing([{view: {unit: {id: 'u0', owned: ['gone']}}, report: original}],
    [{...row, evidence: [proof('old'), proof('b')]}], [{...edge, a: {path: 'gone', unit: 'u0'}}], snapshot, merged);
  assert.equal(merged.coverage.dependencies[0].state, 'inspected');
});


test('a removed dependency cannot claim inspected current-head proof', () => {
  const original = report([dependency('gone')]); const merged = structuredClone(original);
  resolveUnitMissing([part(original)], [{...row, evidence: [proof('a'), proof('old')]}],
    [{...edge, b: {path: 'gone', unit: 'u1'}}], snapshot, merged);
  assert.equal(merged.coverage.dependencies[0].state, 'missing');
});
