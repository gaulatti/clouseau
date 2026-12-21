'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createReuse, keyOf, neutral, PREFIX} = require('./review-reuse.cjs');

const BASE = 'b'.repeat(40); const HEAD = 'a'.repeat(40); const DIGEST = 'd'.repeat(64);
const subsOf = ({base = BASE, head = HEAD, digest = DIGEST} = {}) => [[base, '<<clouseau-reuse:base>>'], [head, '<<clouseau-reuse:head>>'], [digest, '<<clouseau-reuse:digest-0>>']];
const verification = commands => JSON.stringify({commands, report_digest: 'f'.repeat(64), coverage: {status: 'exact'},
  coverage_reports: [{report: 'x.json', report_digest: 'e'.repeat(64), exact_coverage: {lines: [1, 1]}}]});
const packetOf = ({base = BASE, head = HEAD, digest = DIGEST, body = 'export const a = 1;\n', title = 'feat: a', commands} = {}) => ({
  review_context: {stage: 'local_pre_pr'},
  evidence: {digest, base_sha: base, head_sha: head, claims: {title, description: 'Reject missing input.'}, partition_of: digest,
    sources: {[`${head}:src/a.js`]: {path: 'src/a.js', ref: head, kind: 'source', content: body},
      verification: {kind: 'verification', ref: head, content: verification(commands || [{argv: ['npm', 'test'], exit_code: 0, stdout: 'ok in 12ms', stderr: '', stdout_digest: '1'.repeat(64), stderr_digest: '2'.repeat(64)}])}}}});
const taskOf = (packet, extra = {}) => ({role: 'examiner', phase: 'investigation', schema: {type: 'object', enum: [DIGEST]}, prompt: `Policy text.\n${JSON.stringify(packet)}`, ...extra});
const keyFor = (task, options = {}) => keyOf(task, {subs: subsOf(options.run), semantics: options.semantics || 's'.repeat(64)});

test('the key names the evidence, not the revision: ids, digests, the head subject and passing output do not change it', () => {
  const original = keyFor(taskOf(packetOf()));
  assert.match(original, /^[a-f0-9]{64}$/);
  const moved = {base: 'c'.repeat(40), head: '9'.repeat(40), digest: '8'.repeat(64)};
  const next = taskOf(packetOf({...moved, title: 'Merge origin/main into feature',
    commands: [{argv: ['npm', 'test'], exit_code: 0, stdout: 'ok in 99ms', stderr: 'warn', stdout_digest: '3'.repeat(64), stderr_digest: '4'.repeat(64)}]}));
  next.schema = {type: 'object', enum: [moved.digest]};
  assert.equal(keyFor(next, {run: moved}), original);
});

test('every other byte of the evidence is part of the key: sources, patches, request, policy text, schema, role, phase, engine semantics', () => {
  const original = keyFor(taskOf(packetOf()));
  const differs = (task, options) => assert.notEqual(keyFor(task, options), original);
  differs(taskOf(packetOf({body: 'export const a = 2;\n'})));
  differs(taskOf({...packetOf(), evidence: {...packetOf().evidence, claims: {title: 'feat: a', description: 'A different request.'}}}));
  differs({...taskOf(packetOf()), prompt: `Other policy.\n${JSON.stringify(packetOf())}`});
  differs(taskOf(packetOf(), {role: 'challenger'}));
  differs(taskOf(packetOf(), {phase: 'grading'}));
  differs(taskOf(packetOf(), {schema: {type: 'string'}}));
  differs(taskOf(packetOf()), {semantics: 't'.repeat(64)});
  // A failed command keeps every byte (its diagnosis is evidence); so does a passing command's argv and exit code.
  const failing = commands => taskOf(packetOf({commands}));
  const failedA = failing([{argv: ['npm', 'test'], exit_code: 1, stdout: 'boom', stderr: 'a'}]);
  const failedB = failing([{argv: ['npm', 'test'], exit_code: 1, stdout: 'boom', stderr: 'b'}]);
  assert.notEqual(keyFor(failedA), keyFor(failedB));
  assert.notEqual(keyFor(failing([{argv: ['npm', 'run', 'x'], exit_code: 0}])), keyFor(failing([{argv: ['npm', 'test'], exit_code: 0}])));
  assert.notEqual(keyFor(failing([{argv: ['npm', 'test'], exit_code: 0, error: {code: 'E'}}])), keyFor(failing([{argv: ['npm', 'test'], exit_code: 0, error: {code: 'F'}}])));
  assert.notEqual(keyFor(failing([{argv: ['npm', 'test'], exit_code: 0, signal: 'SIGTERM'}])), keyFor(failing([{argv: ['npm', 'test'], exit_code: 0}])));
});

test('the recent history of a file compares by its own commit ids, even when the base tip is one of them', () => {
  const withHistory = (base, commits) => {
    const packet = packetOf({base, head: HEAD});
    packet.evidence.history = [{path: 'src/a.js', commits}];
    return taskOf(packet);
  };
  const tip = 'c'.repeat(40); const old = '5'.repeat(40);
  // Run 1: the base tip touched the file. Run 2: the base moved on and the same commit is now merely history.
  const first = keyOf(withHistory(old, `${old} feat: a`), {subs: subsOf({base: old}), semantics: 's'});
  const second = keyOf(withHistory(tip, `${old} feat: a`), {subs: subsOf({base: tip}), semantics: 's'});
  assert.equal(second, first);
  assert.notEqual(keyOf(withHistory(tip, `${tip} feat: a`), {subs: subsOf({base: tip}), semantics: 's'}), first, 'another commit in the history is another input');
});

test('a task that cannot be keyed safely has no key', () => {
  assert.equal(keyFor({role: 'examiner', phase: 'investigation', schema: {}, prompt: 'no packet here'}), null);
  assert.equal(keyFor({role: 'examiner', phase: 'investigation', schema: {}, prompt: '{"unterminated'}), null);
  assert.equal(keyFor(taskOf(packetOf({body: `a ${PREFIX}base>> b`}))), null, 'text that already holds a placeholder could collide');
});

test('neutral leaves non-verification data and a verification without commands alone, and survives a record that is not a command list', () => {
  assert.deepEqual(neutral([1, null, 'x']), [1, null, 'x']);
  assert.deepEqual(neutral({kind: 'source', content: 'x', claims: {description: 'no title here'}}), {kind: 'source', content: 'x', claims: {description: 'no title here'}});
  assert.equal(neutral({kind: 'verification', content: '{"fixture_execution_only":true}'}).content, '{"fixture_execution_only":true}');
  const odd = neutral({kind: 'verification', content: JSON.stringify({commands: ['not-a-command', null], coverage: {status: 'exact'}})});
  assert.deepEqual(JSON.parse(odd.content).commands, ['not-a-command', null]);
  assert.throws(() => neutral({kind: 'verification', content: 'not json'}));
  assert.equal(neutral({kind: 'verification', content: 12}).content, 12);
});

const answer = (value = {kind: 'report'}) => ({value, provenance: {session: 's', request_digest: '7'.repeat(64)}});
const options = (directory, extra = {}) => ({directory, semantics: 's'.repeat(64), literals: () => ({base: BASE, head: HEAD, digests: [DIGEST]}), ...extra});

test('outcome keying names complete coverage by its outcome, keeps incomplete counters, and never shares keys with the exact keying', () => {
  const withCoverage = (lines, branches, reports = lines) => taskOf({...packetOf(), evidence: {...packetOf().evidence, sources: {...packetOf().evidence.sources,
    verification: {kind: 'verification', ref: HEAD, content: JSON.stringify({commands: [{argv: ['npm', 'test'], exit_code: 0}], exact_coverage: {lines, branches},
      coverage_reports: [{report: 'x.json', report_digest: 'e'.repeat(64), exact_coverage: {lines: reports, branches}}]})}}}});
  const outcome = task => keyOf(task, {subs: subsOf(), semantics: 's'.repeat(64), outcome: true});
  // Main added code elsewhere: the counters moved, coverage stayed complete. Same outcome key; different exact keys.
  assert.equal(outcome(withCoverage([10, 10], [4, 4])), outcome(withCoverage([12, 12], [5, 5])));
  assert.notEqual(keyFor(withCoverage([10, 10], [4, 4])), keyFor(withCoverage([12, 12], [5, 5])));
  // Coverage that is not complete keeps its counters, at the top level and per report.
  assert.notEqual(outcome(withCoverage([9, 10], [4, 4])), outcome(withCoverage([10, 10], [4, 4])));
  assert.notEqual(outcome(withCoverage([10, 10], [4, 4], [9, 10])), outcome(withCoverage([10, 10], [4, 4])));
  assert.notEqual(outcome(withCoverage([9, 10], [4, 4])), outcome(withCoverage([8, 10], [4, 4])));
  // A malformed coverage object is kept as it is.
  for (const odd of [null, 'x', {lines: [1, 1]}, {lines: [1, 1], branches: [1]}, {lines: [1.5, 1.5], branches: [1, 1]}, {lines: [1, 1], branches: [1, 1], extra: 1}]) {
    const task = taskOf({...packetOf(), evidence: {...packetOf().evidence, sources: {...packetOf().evidence.sources,
      verification: {kind: 'verification', ref: HEAD, content: JSON.stringify({commands: [], exact_coverage: odd})}}}});
    assert.deepEqual(JSON.parse(neutral(JSON.parse(task.prompt.slice(task.prompt.lastIndexOf('\n') + 1)), true).evidence.sources.verification.content).exact_coverage, odd);
  }
  // The keying is part of the key: an answer stored under one is never read under the other; without the option the key is today's.
  const task = withCoverage([10, 10], [4, 4]);
  assert.notEqual(outcome(task), keyFor(task));
  assert.equal(keyOf(task, {subs: subsOf(), semantics: 's'.repeat(64), outcome: false}), keyFor(task));
});
