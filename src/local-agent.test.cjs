'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const {fixture} = require('../test/local-review-fixture.cjs');
const {localReview} = require('./local-review.cjs');
const {issueReceipt, verifyReceipt} = require('./local-receipt.cjs');
const {validateValue, stripUnknown, createExchange, shareSchema, AwaitingAgent, SESSION_RULE, suggestSession, readablePrompt} = require('./local-agent.cjs');
const SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
// Stand-in for a fresh subagent: answers each frozen request from its own prompt and schema files.
test('schema validation accepts the supported subset and fails closed on anything else', () => {
  const schema = {type: 'object', properties: {kind: {type: 'string', enum: ['a', 'b']}, items: {type: 'array', maxItems: 2, items: {type: 'integer', minimum: 0}},
    choice: {anyOf: [{type: 'null'}, {type: 'string'}]}}, required: ['kind', 'items', 'choice'], additionalProperties: false};
  validateValue(schema, {kind: 'a', items: [0, 1], choice: null});
  for (const bad of [{kind: 'c', items: [], choice: null}, {kind: 'a', items: [-1], choice: null}, {kind: 'a', items: [1, 2, 3], choice: null},
    {kind: 'a', items: [1.5], choice: null}, {kind: 'a', items: [], choice: 4}, {kind: 'a', items: []}, {kind: 'a', items: [], choice: null, extra: 1}, [], null]) {
    assert.throws(() => validateValue(schema, bad), Error, JSON.stringify(bad));
  }
  assert.throws(() => validateValue({type: 'string', pattern: '^a'}, 'a'), /Unsupported schema keyword pattern/);
  assert.throws(() => validateValue({type: 'bogus'}, 'a'), /Unsupported schema type/);
  assert.throws(() => validateValue({const: 1}, 2), /constant/);
});

// gaulatti/ariston#217: an answer key the schema does not declare is stripped and named, never a rejection. Only the stripped
// answer is registered, journaled and hashed; required fields and enums still reject.
test('stripping follows the schema: references, alternatives, arrays, open objects, constants and the cap', () => {
  const root = {type: 'object', additionalProperties: false, required: ['a'], properties: {
    a: {$ref: '#/$defs/shared1'}, b: {anyOf: [{type: 'null'}, {type: 'object', additionalProperties: false, properties: {x: {type: 'integer'}}}]},
    c: {type: 'array', items: {type: 'object', additionalProperties: false, properties: {y: {type: 'string'}}}}, d: {type: 'array'},
    e: {type: 'object', properties: {}}, f: {enum: [{k: 1}]}, g: {const: {k: 1}}, h: {anyOf: [{type: 'string'}]}, i: {$ref: '#/$defs/absent'}, j: {$ref: 'other'}},
    $defs: {shared1: {type: 'object', additionalProperties: false, properties: {z: {type: 'boolean'}}}}};
  const value = {a: {z: true, drop: 1}, b: {x: 1, drop: 2}, c: [{y: 'q', drop: 3}, 'text'], d: [{keep: 1}], e: {keep: 2}, f: {k: 1}, g: {k: 1}, h: 7,
    i: {keep: 3}, j: {keep: 4}, extra: 5};
  const {value: stripped, ignored} = stripUnknown(root, value);
  assert.deepEqual(stripped, {a: {z: true}, b: {x: 1}, c: [{y: 'q'}, 'text'], d: [{keep: 1}], e: {keep: 2}, f: {k: 1}, g: {k: 1}, h: 7, i: {keep: 3}, j: {keep: 4}});
  assert.deepEqual(ignored, ['$.a.drop', '$.b.drop', '$.c[0].drop', '$.extra']);
  assert.deepEqual(stripUnknown(null, {a: 1}).value, {a: 1}, 'an unusable schema strips nothing; validation still refuses it');
  assert.deepEqual(stripUnknown({anyOf: [{type: 'null'}]}, null).value, null);
  assert.deepEqual(stripUnknown({$ref: '#/$defs/none'}, {a: 1}).value, {a: 1}, 'a reference without definitions strips nothing');
  const wide = Object.fromEntries(Array.from({length: 30}, (_, index) => [`k${index}`, index]));
  assert.equal(stripUnknown({type: 'object', additionalProperties: false, properties: {}}, wide).ignored.length, 30);
});

test('signed receipts accept opencode agent sessions and still reject unknown harnesses or executions', async () => {
  const f = await fixture();
  const claim = overrides => async task => {
    const response = await f.ask(task);
    return {...response, provenance: {...response.provenance, ...overrides}};
  };
  f.record.result = await localReview({...f, ask: claim({harness: 'opencode', execution: 'agent_session'})});
  assert.equal(verifyReceipt(issueReceipt(f.issue), f.expected).decision, 'auto_approve');
  for (const overrides of [{harness: 'gemini'}, {harness: 'opencode', execution: 'headless'}]) {
    f.record.result = await localReview({...f, ask: claim(overrides)});
    assert.throws(() => verifyReceipt(issueReceipt(f.issue), f.expected), /independent harness/);
  }
});

test('schema validation fails closed on unusable schemas and checks numbers, booleans and bounds', () => {
  for (const schema of [null, [], 'text', {anyOf: []}, {anyOf: 'x'}]) assert.throws(() => validateValue(schema, 1), /Unsupported schema/);
  validateValue({type: ['string', 'null']}, null);
  validateValue({type: 'boolean'}, true);
  validateValue({type: 'number', maximum: 2}, 1.5);
  assert.throws(() => validateValue({type: 'number', maximum: 1}, 2), /above its maximum/);
  assert.throws(() => validateValue({type: 'number', minimum: 1}, 0), /below its minimum/);
  assert.throws(() => validateValue({type: 'boolean'}, 1), /must be boolean/);
  validateValue({type: 'object'}, {});
  assert.throws(() => validateValue({type: 'object', properties: {a: {type: 'string'}}, required: ['a']}, {}), /required/);
  assert.throws(() => validateValue({type: 'object', additionalProperties: false}, {extra: 1}), /not allowed/);
});

function inflate(node, definitions) {
  if (Array.isArray(node)) return node.map(item => inflate(item, definitions));
  if (node === null || typeof node !== 'object') return node;
  if (node.$ref !== undefined) return inflate(definitions[node.$ref.replace('#/$defs/', '')], definitions);
  return Object.fromEntries(Object.entries(node).filter(([key]) => key !== '$defs').map(([key, value]) => [key, inflate(value, definitions)]));
}

test('schema validation follows only well-formed references to shared definitions', () => {
  const schema = {$defs: {word: {type: 'string', enum: ['a', 'b']}, loop: {$ref: '#/$defs/loop'}},
    type: 'object', properties: {one: {$ref: '#/$defs/word'}, many: {type: 'array', items: {$ref: '#/$defs/word'}},
      either: {anyOf: [{$ref: '#/$defs/word'}, {type: 'null'}]}}, required: ['one'], additionalProperties: false};
  validateValue(schema, {one: 'a', many: ['b'], either: null});
  validateValue(schema, {one: 'a', either: 'b'});
  for (const bad of [{one: 'c'}, {one: 'a', many: ['c']}, {one: 'a', either: 'c'}]) assert.throws(() => validateValue(schema, bad), Error, JSON.stringify(bad));
  for (const ref of ['#/$defs/missing', '#/$defs/', 'elsewhere', '#/$defs/loop', '#/$defs/word/x']) {
    assert.throws(() => validateValue({...schema, properties: {one: {$ref: ref}}}, {one: 'a'}), /Unsupported schema reference/, ref);
  }
  assert.throws(() => validateValue({...schema, properties: {one: {$ref: '#/$defs/word', type: 'string'}}}, {one: 'a'}), /Unsupported schema reference/);
  assert.throws(() => validateValue({type: 'object', properties: {one: {$ref: '#/$defs/word'}}}, {one: 'a'}), /Unsupported schema reference/);
});

test('shared schema definitions inflate to exactly the original schema, descend only into schema positions and skip small or unique nodes', () => {
  const ids = Array.from({length: 60}, (_, i) => `proof-${i}-1`);
  const citation = {type: 'array', items: {type: 'string', enum: ids}};
  const finding = {type: 'object', properties: {evidence: citation, reason: {type: 'string'}}, required: ['evidence', 'reason'], additionalProperties: false};
  const schema = {type: 'object', properties: {
    first: finding, second: {anyOf: [finding, {type: 'null'}]}, list: {type: 'array', items: finding},
    unique: {type: 'object', properties: {note: {type: 'string', enum: ids.map(id => `${id}-x`)}}, additionalProperties: false},
    small: {type: 'string', enum: ['a', 'b']}, other: {type: 'string', enum: ['a', 'b']},
    // identical node text under data positions is data, never a shared schema
    const: {type: 'object', properties: {data: {const: {type: 'array', items: {type: 'string', enum: ids}}}}, additionalProperties: false}},
  required: ['first'], additionalProperties: false};
  const shared = shareSchema(schema);
  assert.deepEqual(inflate(shared, shared.$defs), schema);
  assert.ok(JSON.stringify(schema).length - JSON.stringify(shared).length > 2 * JSON.stringify(finding).length * 0.8, 'three copies of the finding become one');
  assert.equal(Object.keys(shared.$defs).length, 1);
  assert.deepEqual(shared.properties.small, schema.properties.small);
  assert.ok(shared.properties.unique.properties.note.enum.length === 60);
  assert.equal(shared.properties.first.$ref, shared.properties.second.anyOf[0].$ref);
  const plain = {type: 'object', properties: {a: {type: 'string'}}, additionalProperties: false};
  assert.deepEqual(shareSchema(plain), plain);
  assert.equal(shareSchema(plain).$defs, undefined);
});

test('a suggested session identifier is always valid and different each time, and the rule is stated', () => {
  const seen = new Set();
  for (let n = 0; n < 20; n++) {
    const id = suggestSession('opencode'); assert.match(id, SESSION_PATTERN); seen.add(id);
  }
  assert.equal(seen.size, 20);
  assert.match(SESSION_RULE, /8 to 128 characters.*letters, digits.*never reused/);
});

test('a prompt file is laid out for reading when that changes no byte of the evidence, and verbatim otherwise', () => {
  const packet = {a: [1, 2, {b: 'x\ny'}], c: null, d: 1.5};
  const compact = `Policy text.\nSecond line.\n${JSON.stringify(packet)}`;
  const laid = readablePrompt(compact);
  assert.ok(laid.split('\n').length > 10, 'the evidence is no longer one line');
  assert.equal(laid.slice(0, laid.indexOf('{')), 'Policy text.\nSecond line.\n');
  const lastLine = laid.slice(laid.indexOf('\n{') + 1);
  assert.equal(JSON.stringify(JSON.parse(lastLine)), JSON.stringify(packet), 'the same value, byte for byte once compacted');
  assert.equal(readablePrompt('7'), '7');
  // A value that would not survive a parse and print (a number beyond double precision, a space after a colon) stays as it was.
  for (const prompt of ['Text.\n{"big":12345678901234567890}', 'Text.\n{"a": 1}', 'Text.\nnot json', 'Text.\n{"a":1} trailing']) {
    assert.equal(readablePrompt(prompt), prompt, prompt);
  }
});

test('the prompt file an agent receives is the readable layout of exactly the prompt the request digest covers', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-prompt-'));
  try {
    const prompt = `Policy.\n${JSON.stringify({sources: {one: {content: 'line one\nline two'}}, claims: {title: 'T'}})}`;
    const task = {role: 'examiner', phase: 'investigation', schema: {type: 'object'}, prompt};
    const journal = [];
    const exchange = createExchange({directory, agent: 'claude', journal: entry => journal.push(entry)});
    const error = await exchange.ask(task).then(() => assert.fail('a pending session must stop the command'), caught => caught);
    assert.ok(error instanceof AwaitingAgent);
    const file = fs.readFileSync(error.info.prompt_file, 'utf8');
    assert.ok(file.split('\n').length > 5);
    assert.equal(readablePrompt(prompt), file);
    const stored = JSON.parse(fs.readFileSync(error.info.request_file, 'utf8'));
    assert.equal(stored.request_digest, require('./acceptance.cjs').digest({schema: task.schema, prompt}), 'the request is still keyed by the original prompt');
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
