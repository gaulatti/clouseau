'use strict';
// Refresh behavior under the protected local_review.human_review setting. Kept apart from pr-refresh.test.cjs so a change here does not resend that file as review evidence.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const {digest, FACTORS} = require('./acceptance.cjs');
const {initializeIdentity, main} = require('./local-cli.cjs');
const crypto = require('node:crypto');
const {refreshPull, withMarker} = require('./pr-refresh.cjs');
const {receiptStanding, githubReader} = require('./receipt-standing.cjs');
const {issueReceipt} = require('./local-receipt.cjs');

const GITHUB = 'git@github.com:example/local-fixture.git';
const MARKER = sha => `<!-- clouseau-local-review:v1 ${sha} -->`;
const installed = () => ({sha: 'e'.repeat(40), digest: 'e'.repeat(64), clean: true});

function fakeHarness(calls) {
  let count = 0;
  return async task => {
    calls.push(`${task.role}:${task.phase}`);
    let value;
    if (task.phase === 'investigation') {
      const report = JSON.parse(task.prompt.slice(task.prompt.lastIndexOf('\n') + 1)).template;
      report.gates.forEach(gate => {gate.state = 'satisfied';});
      value = {kind: 'report', report, request_sources: []};
    } else if (task.phase === 'integration') {
      value = {dispositions: JSON.parse(task.prompt.slice(task.prompt.lastIndexOf('\n') + 1)).seams.map(seam => ({seam: seam.id, state: 'checked', reason: 'Both ends hold.'}))};
    } else value = {answers: Object.fromEntries(Object.keys(task.schema.properties.answers.properties).map(id => [id, id.includes('_excess_') ? 'level0' : 'level4']))};
    return {value, provenance: {harness: 'claude', role: task.role, phase: task.phase, session: `fictional-session-${++count}`,
      request_digest: digest(task), response_digest: digest(value), transport_digest: digest({fixture_only: value})}};
  };
}

// Five lines: the pull request edits the third, the base may edit the fifth, and the fourth keeps the two apart.
const handler = (body, tail) => `// Handler.\nconst MARK = 1;\nmodule.exports = input => ${body};\nconst END = 2;\n// tail: ${tail}\n`;

test('under human_review "signed" the protected-controls warning names the owner-decision hold instead of an incomplete review', () => {
  const {controlWarnings} = require('./local-cli.cjs');
  const fixture = require('../test/fixtures/config.json');
  const base = {...fixture, version: 2, sensitive_paths: [...(fixture.sensitive_paths || []), 'src/guarded.js'], local_review: {mode: 'optional'}};
  const paths = ['src/guarded.js'];
  const [today] = controlWarnings(base, paths, {directory: process.cwd(), baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40)});
  assert.match(today, /and will report review_incomplete\./);
  const [held] = controlWarnings({...base, local_review: {mode: 'optional', human_review: 'signed'}}, paths, {directory: process.cwd(), baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40)});
  assert.match(held, /and will hold it as owner_decision until then\./);
  assert.doesNotMatch(held, /review_incomplete/);
});
