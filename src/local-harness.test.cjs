'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {digest} = require('./acceptance.cjs');
const {fixture} = require('../test/fixtures/acceptance.cjs');
const {schemas} = require('./acceptance-schema.cjs');
const {refresh} = require('./acceptance-sources.cjs');
const {boundedTail, compactSchema, invoke, askHarness} = require('./local-harness.cjs');

// The documented strict structured-output rules: every `$ref` stands alone, every object is closed with all of
// its properties required, and only the supported composition keywords appear.
function strictViolations(root) {
  const problems = [];
  const unsupported = ['allOf', 'oneOf', 'not', 'if', 'then', 'else', 'patternProperties', 'dependentRequired', 'dependentSchemas'];
  function visit(node, where) {
    if (Array.isArray(node)) return node.forEach((item, index) => visit(item, `${where}/${index}`));
    if (!node || typeof node !== 'object') return;
    if ('$ref' in node && Object.keys(node).length > 1) problems.push(`${where}: $ref has siblings ${Object.keys(node).filter(key => key !== '$ref')}`);
    if ('$ref' in node && !node.$ref.replace(/^#\//, '').split('/').reduce((value, key) => value?.[key], root)) problems.push(`${where}: unresolved ${node.$ref}`);
    for (const key of unsupported) if (key in node) problems.push(`${where}: unsupported ${key}`);
    if (node.type === 'object') {
      if (node.additionalProperties !== false) problems.push(`${where}: object is not closed`);
      const names = Object.keys(node.properties || {});
      if (JSON.stringify([...(node.required || [])].sort()) !== JSON.stringify([...names].sort())) problems.push(`${where}: not every property is required`);
    }
    for (const [key, value] of Object.entries(node)) if (key !== 'enum' && key !== 'const') visit(value, `${where}/${key}`);
  }
  visit(root, '');
  return problems;
}

test('the strict-mode walker flags a $ref with a sibling keyword', () => {
  assert.deepEqual(strictViolations({type: 'object', additionalProperties: false, required: ['a'],
    properties: {a: {$ref: '#/$defs/x', description: 'sibling'}}, $defs: {x: {type: 'string'}}}), ['/properties/a: $ref has siblings description']);
  assert.deepEqual(strictViolations(compactSchema({type: 'object', additionalProperties: false, required: ['a'],
    properties: {a: {type: 'string', enum: ['x', 'y'], description: 'described'}}})), []);
});

test('the schema sent to the native harness is strict-mode valid for every review request', () => {
  const object = properties => ({type: 'object', properties, required: Object.keys(properties), additionalProperties: false});
  for (const manifest of [true, false]) {
    const f = fixture(); if (manifest) f.snapshot.review_manifest_version = 1; refresh(f.snapshot);
    const alternatives = schemas(f.snapshot);
    const investigation = object({kind: {type: 'string', enum: ['report', 'source_request']},
      report: {anyOf: [alternatives.acceptance_report, {type: 'null'}]}, request_sources: {type: 'array', items: {type: 'string'}, maxItems: 8}});
    for (const schema of [investigation, alternatives.acceptance_report, alternatives.source_request]) {
      const compact = compactSchema(schema);
      assert.deepEqual(strictViolations(compact), []);
    }
    assert.ok(JSON.stringify(compactSchema(investigation)).includes('$ref'), 'repeated choices stay shared');
  }
});

test('native output schema shares repeated choices without weakening proof ID constraints', () => {
  const choice = {type: 'string', enum: ['proof-1', 'proof-2'], description: 'controller supplied proofs'};
  const schema = {type: 'object', properties: {a: choice, b: {type: 'array', items: choice},
    fixed: {type: 'string', enum: ['one']}, empty: null}};
  const result = compactSchema(schema);
  assert.equal(Object.keys(result.$defs).length, 1);
  assert.equal(result.properties.a.anyOf[0].$ref, result.properties.b.items.anyOf[0].$ref);
  const reference = result.properties.a.anyOf[0].$ref.split('/').at(-1);
  assert.deepEqual(result.$defs[reference].enum, ['proof-1', 'proof-2']);
  assert.equal(result.properties.a.description, choice.description);
  assert.deepEqual(Object.keys(result.properties.a.anyOf[0]), ['$ref']);
  assert.deepEqual(schema.properties.a, choice);
});




test('bounded tails drop only a leading low surrogate', () => {
  assert.equal(boundedTail('abcdef', 3), 'def');
  assert.equal(boundedTail('a💡b', 2), 'b');
  assert.equal(boundedTail('💡b', 3), '💡b');
});


test('an oversized Codex prompt stops before invoking the transport without truncating evidence', async () => {
  let calls = 0;
  await assert.rejects(askHarness({harness: 'codex', prompt: 'x'.repeat(1048577), schema: {},
    execute: async () => {calls++;}}), /1048576-character transport limit/);
  assert.equal(calls, 0);
});
