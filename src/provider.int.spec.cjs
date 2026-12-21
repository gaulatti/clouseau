'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {checkProvider} = require('./provider.cjs');

// Every transport validates the credential shape before its first request.
process.env.DEEPSEEK_API_KEY = 'fictional-test-key';

const {requestReview} = require('./provider.cjs');
const messages = [{role: 'system', content: 'trusted policy'}, {role: 'user', content: 'untrusted patch'}];
const completion = (finish_reason, content = '{"decision":"second_opinion"}') =>
  ({choices: [{finish_reason, message: {content}}]});
const response = body => ({ok: true, json: async () => body});

const {requestWiki} = require('./provider.cjs');
const wikiSchema = {type: 'object', additionalProperties: false, required: ['pages'], properties: {pages: {type: 'array', items: {type: 'string'}}}};
const wikiResponse = text => ({choices: [{finish_reason: 'tool_calls', message: {tool_calls: [{type: 'function', function: {name: 'wiki_result', arguments: text}}]}}]});

test('a separate process with no provider key runs the review transport', () => {
  const {spawnSync} = require('node:child_process');
  const env = {...process.env}; delete env.DEEPSEEK_API_KEY;
  const script = `const {requestReview} = require('./src/provider.cjs');
    requestReview({messages: [], wait: async () => {}, fetchImpl: async () => ({ok: true, json: async () => ({choices: [{finish_reason: 'stop', message: {content: 'ok'}}]})})})
      .then(result => { if (result.content !== 'ok') process.exit(2); }, () => process.exit(3));`;
  const run = spawnSync(process.execPath, ['-e', script], {cwd: require('node:path').join(__dirname, '..'), env});
  assert.equal(run.status, 0, String(run.stderr));
});
