'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git, SourceNotFound} = require('./local-git.cjs');
const {digest} = require('./acceptance.cjs');
const {invoke} = require('./local-harness.cjs');
const {options, stateDirectory, initializeIdentity, executeVerification, reviewStatus, installation, readHistory, runReview, publishReceipt, controlWarnings, main} = require('./local-cli.cjs');
const fixtureInstallation = () => ({sha: 'e'.repeat(40), digest: require('./local-version.cjs').engineDigest(), clean: true});

function nativeFixture(directory, gap = false) {
  const location = {start: {line: 1, column: 0}, end: {line: 1, column: 10}};
  return Object.fromEntries(['handler.js', 'new.js'].map(filename => {
    const source = path.join(directory, 'src', filename);
    return [source, {path: source, statementMap: {0: location}, s: {0: 1}, fnMap: {}, f: {},
      branchMap: {0: {type: 'if', line: 1, loc: location, locations: [location, location]}}, b: {0: [1, gap ? 0 : 1]}}];
  }));
}

function fakeHarness(negative = false) {
  let calls = 0;
  return async task => {
    let value;
    if (task.phase === 'investigation') {
      const packet = JSON.parse(task.prompt.slice(task.prompt.lastIndexOf('\n') + 1));
      const report = packet.template;
      report.gates.forEach(gate => {gate.state = negative && gate.name === 'test_integrity' ? 'violated' : 'satisfied';});
      value = {kind: 'report', report, request_sources: []};
    } else value = {answers: Object.fromEntries(Object.keys(task.schema.properties.answers.properties)
      .map(id => [id, id.includes('_excess_') ? 'level0' : 'level4']))};
    return {value, provenance: {harness: 'codex', role: task.role, phase: task.phase, session: `fictional-session-${++calls}`,
      request_digest: digest(task), response_digest: digest(value), transport_digest: digest({fixture_only: value})}};
  };
}

test('quality scope never presents absent historical local verification as a technical pass', () => {
  const summary = reviewStatus();
  assert.equal(summary.decision_scope, 'review_reuse_only');
  assert.equal(summary.local_verification.commands, 'unavailable');
  assert.deepEqual(summary.local_verification.coverage, {status: 'unavailable', passed: false});
  assert.equal(summary.independent_ci_required, true);
  assert.equal(summary.merge_authority, false);
});
