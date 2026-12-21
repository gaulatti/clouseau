'use strict';
// Filesystem/process scenarios are preserved in pr-refresh.int.spec.cjs.
const {test} = require('node:test');

const assert = require('node:assert/strict');

const path = require('node:path');

const {git} = require('./local-git.cjs');

const {refreshPull, withMarker} = require('./pr-refresh.cjs');

const {receiptStanding, githubReader} = require('./receipt-standing.cjs');

const MARKER = sha => `<!-- clouseau-local-review:v1 ${sha} -->`;

test('the pull request body keeps exactly one marker: replaced where it was, appended when absent', () => {
  const next = MARKER('2'.repeat(40));
  assert.equal(withMarker('', next), `${next}\n`);
  assert.equal(withMarker('Body.\n\n', next), `Body.\n\n${next}\n`);
  assert.equal(withMarker(`Body.\n${MARKER('1'.repeat(40))}\nTail`, next), `Body.\n${next}\nTail`);
  assert.equal(withMarker(`${MARKER('1'.repeat(40))} and ${MARKER('3'.repeat(40))} end`, next), `${next}  and  end`.replace('  and  end', ' and  end'));
});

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
