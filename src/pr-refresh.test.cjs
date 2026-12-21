'use strict';
const {everyOptional} = require('../test/local-optional-keys.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const {digest} = require('./acceptance.cjs');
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

test('the pull request body keeps exactly one marker: replaced where it was, appended when absent', () => {
  const next = MARKER('2'.repeat(40));
  assert.equal(withMarker('', next), `${next}\n`);
  assert.equal(withMarker('Body.\n\n', next), `Body.\n\n${next}\n`);
  assert.equal(withMarker(`Body.\n${MARKER('1'.repeat(40))}\nTail`, next), `Body.\n${next}\nTail`);
  assert.equal(withMarker(`${MARKER('1'.repeat(40))} and ${MARKER('3'.repeat(40))} end`, next), `${next}  and  end`.replace('  and  end', ' and  end'));
});

const REPO = {owner: 'example', repo: 'local-fixture'};
const quiet = async work => {
  const lines = []; const original = process.stderr.write; process.stderr.write = text => {lines.push(text); return true;};
  try {return [await work(), lines];} finally {process.stderr.write = original;}
};
const EXPIRED = {applicable: true, usable: false, cause: 'receipt_expired', sentence: 'it is expired or not yet valid (it expires `2026-11-01T00:00:00.000Z`)'};

test('GitHub reads for a receipt go through gh and keep a missing object distinct from any other failure', async () => {
  const seen = [];
  const reader = githubReader((program, given, options) => {
    seen.push([program, given, options.encoding]);
    if (given[1].includes('missing')) throw Object.assign(new Error('x'), {stderr: 'gh: Not Found (HTTP 404)'});
    if (given[1].includes('broken')) throw Object.assign(new Error('x'), {stderr: 'gh: Server Error (HTTP 500)'});
    return JSON.stringify({size: 2});
  });
  assert.deepEqual(await reader.rest.repos.getContent({owner: 'o', repo: 'r', ref: 'a'.repeat(40), path: 'clouseau-review.json'}), {data: {size: 2}});
  assert.deepEqual(await reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'b'.repeat(40)}), {data: {size: 2}});
  assert.deepEqual(seen.map(([program, given]) => [program, given]), [['gh', ['api', `repos/o/r/contents/clouseau-review.json?ref=${'a'.repeat(40)}`]],
    ['gh', ['api', `repos/o/r/git/blobs/${'b'.repeat(40)}`]]]);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'missing'}), error => error.status === 404);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'broken'}), error => error.status === undefined && /x/.test(error.message));
});
