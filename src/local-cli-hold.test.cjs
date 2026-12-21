'use strict';
// Filesystem/process scenarios are preserved in local-cli-hold.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const path = require('node:path');

const {initializeIdentity, runReview, recordedMissing, heldNotice} = require('./local-cli.cjs');

const controller = require('./acceptance-controller.cjs');

const {holdRule, openSeams, HOLD_RULES} = require('./receipt-hold.cjs');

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
