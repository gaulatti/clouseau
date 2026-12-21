'use strict';
// `clouseau review` applies the receipt hold CI applies to a signed local receipt (receipt-hold.cjs) before it signs one:
// gaulatti/clouseau#236 was signed as a chunked review whose units recorded each other's files as missing, and CI refused
// it as receipt_completeness. Every test here runs the real review command against a real Git checkout.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {git, gitContents} = require('./local-git.cjs');
const {digest, approvalHold, FACTORS} = require('./acceptance.cjs');
const {initializeIdentity, runReview, recordedMissing, heldNotice} = require('./local-cli.cjs');
const {issueReceipt, verifyReceipt} = require('./local-receipt.cjs');
const {supplyTests, OVER_BUDGET} = require('./acceptance-sources.cjs');
const controller = require('./acceptance-controller.cjs');
const {holdRule, openSeams, HOLD_RULES} = require('./receipt-hold.cjs');

const REVIEWER = 'e'.repeat(40);
const installed = () => ({sha: REVIEWER, digest: 'e'.repeat(64), clean: true});

// One harness for single-snapshot and chunked reviews. `gates` edits the gates of every report; `missing(paths)` names the
// dependencies a report records as missing, given the paths it owns; `seam` is the state every integration answer gives.
function harness({gates = () => {}, missing = () => [], seam = 'checked', finding = false} = {}) {
  let calls = 0;
  return async task => {
    const packet = JSON.parse(task.prompt.slice(task.prompt.lastIndexOf('\n') + 1));
    let value;
    if (task.phase === 'investigation') {
      const report = packet.template;
      report.gates.forEach(gate => {gate.state = 'satisfied';});
      const absent = missing(report.accounting.map(item => item.path));
      report.coverage.dependencies = absent.map(file => ({path: file, state: 'missing', reason: 'Owned by another unit; not supplied here.'}));
      if (absent.length) report.gates.find(gate => gate.name === 'review_completeness').state = 'unresolved';
      gates(report.gates);
      // A blocking defect with every gate satisfied: the review is repair_required, which human_review "signed" signs.
      if (finding && task.role === 'examiner') {
        const [anchor] = report.accounting[0].evidence;
        report.findings.push({id: 'fictional-defect', title: 'Fictional defect', anchor,
          cause: 'The changed path no longer preserves the accepted contract.', trigger: 'A fictional input.', consequence: 'A fictional regression.',
          obligation: 'Restore the accepted contract.', evidence: [anchor],
          factors: Object.fromEntries(FACTORS.defect.map(factor => [factor, {evidence: [anchor], reason: 'Established by the cited source.'}])),
          blast_radius: 1, opportunity: {mechanical: false, beneficial: false, within_scope: false, verified: false},
          repair_paths: [report.accounting[0].path]});
      }
      value = {kind: 'report', report, request_sources: []};
    } else if (task.phase === 'integration') {
      value = {dispositions: packet.seams.map(item => ({seam: item.id, state: seam, reason: 'Recorded by the fixture harness.'}))};
    } else value = {answers: Object.fromEntries(Object.keys(task.schema.properties.answers.properties)
      .map(id => [id, id.includes('_excess_') ? 'level0' : 'level4']))};
    return {value, provenance: {harness: 'codex', role: task.role, phase: task.phase, session: `fictional-hold-session-${++calls}`,
      request_digest: digest(task.prompt), response_digest: digest(value), transport_digest: digest({fixture_only: value})}};
  };
}

const quietly = async run => {
  const written = []; const write = process.stderr.write;
  process.stderr.write = chunk => {written.push(String(chunk)); return true;};
  try {return {value: await run(), stderr: written.join('')};} finally {process.stderr.write = write;}
};
// A chunked change whose files cannot share a unit (each costs more than half the unit ceiling): a caller of the handler.
const filler = (name, size) => Array.from({length: Math.ceil(size / 40)}, (_, i) => `const ${name}${i} = ${i}; // fictional filler\n`).join('').slice(0, size);
const CHUNKED = {force: true, params: {C: 20000, S: 10000}};
// CI's receipt hold reads the same rules it read before they were shared with `clouseau review`.
test('CI receipt hold: the shared rule names and open-seams predicate give exactly what the inline code gave', () => {
  const inlineRule = hold => {
    const [rule] = hold.split(': ');
    return {rule: {'test integrity is unresolved': 'integrity', 'review completeness is unresolved': 'completeness',
      'no supplied test imports changed production code': 'untested'}[rule], file: hold.slice(rule.length + 2)};
  };
  for (const hold of ['test integrity is unresolved', 'review completeness is unresolved', 'no supplied test imports changed production code: src/a.js',
    'no supplied test imports changed production code: src/a.js, src/b.ts', 'an unknown hold']) {
    assert.deepEqual(holdRule(hold), inlineRule(hold), hold);
  }
  assert.deepEqual(Object.values(HOLD_RULES), ['integrity', 'completeness', 'untested']);
  const inlineOpen = review => review.integration.some(entry => entry.dispositions.some(row => row.state !== 'checked'));
  const row = (seam, state) => ({seam, state, reason: 'r'});
  for (const integration of [[], [{seams: ['s1'], dispositions: [row('s1', 'checked')]}],
    [{seams: ['s1', 's2'], dispositions: [row('s1', 'checked'), row('s2', 'finding')]}],
    [{seams: ['s1'], dispositions: [row('s1', 'checked')]}, {seams: ['s3'], unreviewed: true, dispositions: [row('s3', 'missing')]}]]) {
    assert.equal(openSeams({integration}).length > 0, inlineOpen({integration}), JSON.stringify(integration));
  }
  assert.deepEqual(openSeams({integration: [{seams: ['s1', 's2'], dispositions: [row('s1', 'missing'), row('s2', 'checked')]}]}), [row('s1', 'missing')]);
  // The controller still exports the one discovery and receipt hold it uses.
  assert.equal(controller.receiptHold, require('./receipt-hold.cjs').receiptHold);
  assert.equal(controller.withDiscovery, require('./receipt-hold.cjs').withDiscovery);
  assert.equal(controller.discoverImporters, require('./receipt-hold.cjs').discoverImporters);
});

test('a completeness hold on a source the controller omitted names it as omitted, beside what a review recorded missing', () => {
  const report = missing => ({coverage: {sources: [], dependencies: missing.map(file => ({path: file, state: 'missing'}))}});
  const record = {snapshot: {sources: {}, omitted_sources: [{path: 'src/large.js', reason: 'would exceed the evidence budget'}]},
    result: {reviews: []}};
  const omittedOnly = recordedMissing(record, [{role: 'examiner', report: report([])}]);
  assert.deepEqual(omittedOnly, [{omitted: true, path: 'src/large.js', reason: 'would exceed the evidence budget'}]);
  assert.equal(heldNotice({rule: 'completeness', missing: omittedOnly}),
    'Local review held (completeness): CI would refuse this receipt because review completeness is unresolved; recorded missing: ' +
    'src/large.js (omitted). No receipt issued; decision review_incomplete.');
  const both = recordedMissing(record, [{role: 'challenger', report: report(['src/other.js'])}]);
  assert.match(heldNotice({rule: 'completeness', missing: both}), /recorded missing: src\/other\.js \(challenger\), src\/large\.js \(omitted\)\./);
});
