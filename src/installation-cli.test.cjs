'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {git} = require('./local-git.cjs');
const {digest} = require('./acceptance.cjs');
const normal = require('./local-cli.cjs');
const cli = require('./installation-cli.cjs');
const bootstrap = require('./installation-bootstrap.cjs');

test('installation command parsing rejects unknown commands, ambiguous flags and missing native identifiers', () => {
  assert.deepEqual(cli.options(['public-identity']), {command: 'public-identity'});
  assert.deepEqual(cli.options(['installation-check', '--repository', 'fixture/project', '--pull-request', '7']),
    {command: 'installation-check', repository: 'fixture/project', 'pull-request': '7'});
  for (const args of [[], ['review'], ['installation-unknown'], ['public-identity', '--directory', '/tmp'],
    ['installation-review', '--identity'], ['installation-review', 'identity', 'path'],
    ['installation-review', '--identity', 'first', '--identity', 'second']]) assert.throws(() => cli.options(args), /Initial installation/);
  assert.equal(cli.positive('7'), 7); assert.equal(cli.positive(7), 7);
  for (const value of [undefined, null, '', '01', '0', '-1', '1.5', '1e3', '9007199254740992']) assert.throws(() => cli.positive(value), /positive native/);
});
