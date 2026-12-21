'use strict';
// Gate behavior under the protected hosted_review setting. Kept apart from acceptance-controller.test.cjs so a change here does not resend that file as review evidence.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createPolicy} = require('./policy.cjs');
const {template, modelTemplate} = require('./acceptance-review.cjs');
const {digest} = require('./acceptance.cjs');
const {verifyRecord, numberFor, decided} = require('./acceptance-controller.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const {describe} = require('./receipt-rejection.cjs');
const {body, NEXT_STEPS} = require('./incomplete.cjs');
// The one notice a run reports for an ignored receipt: its header names the cause class and its lead says what the run did.
const isNotice = (reason, mode = 'optional') => line => line.startsWith(`Local review receipt not used (cause: \`receipt_${reason}\`): `) &&
  line.includes(describe(reason, {mode}).lead) && /\n\n1\. /.test(line);
const config = {...require('../test/fixtures/config.json'), version: 2, repository_policy: '.github/clouseau.md', readme: 'README.md', acceptance: {
  examiner: 'deepseek-flash', challenger: 'deepseek-flash', grader: 'deepseek', grading_model: 'deepseek-flash', repair_attempts: 2,
}};

test('the protected hosted_review setting accepts only "automatic" or "manual", and only for protocol version two', () => {
  const {validateConfig} = require('./config.cjs');
  for (const value of [undefined, 'automatic', 'manual']) assert.doesNotThrow(() => validateConfig({...config, hosted_review: value}));
  for (const value of ['Manual', '', null, true, ['manual']]) assert.throws(() => validateConfig({...config, hosted_review: value}), /hosted review mode/);
  assert.throws(() => validateConfig({...require('../test/fixtures/config.json'), hosted_review: 'manual'}), /hosted review mode/);
  assert.ok(NEXT_STEPS.hosted_review_manual.some(step => step.includes('`/hosted-review {head}`')));
  // A consumer whose workflow does not route the comment is told how to fix it, since the engine never sees that comment.
  assert.ok(NEXT_STEPS.hosted_review_manual.some(step => step.includes("startsWith(github.event.comment.body, '/hosted-review ')") && step.includes('examples/consumer-ci.yml')));
  const text = body({number: 4, head_sha: 'a'.repeat(40), decision: 'review_incomplete', cause: 'hosted_review_manual', reason: 'Held.'}, 'u');
  assert.ok(text.includes('**Cause:** `hosted_review_manual`')); assert.ok(text.includes(`\`/hosted-review ${'a'.repeat(40)}\``));
});
