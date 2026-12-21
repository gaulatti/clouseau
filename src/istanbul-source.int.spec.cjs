'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const {counterSites} = require('./istanbul-source.cjs');

const DECORATED = require('../test/fixtures/istanbul-decorated-typescript.json');
const NEST_MODULE = "import {Module} from '@nestjs/common'; @Module({}) export class AppModule {}";

test('CLI parses stdin as data and fails closed without echoing source on syntax errors', () => {
  const script = path.join(__dirname, 'istanbul-source.cjs');
  const inspect = input => cp.spawnSync(process.execPath, [script, '.js'], {input, encoding: 'utf8'});
  const value = inspect('process.exit(99);');
  assert.equal(value.status, 0);
  assert.deepEqual(JSON.parse(value.stdout), {statements: true, branches: false});
  const invalid = inspect('const = "do-not-echo-source";');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr, 'Cannot inspect native Istanbul counter sites\n');
});

test('the declared parser bundle retains its verified upstream identity', () => {
  const root = path.join(__dirname, '../vendor/babel-parser');
  const provenance = JSON.parse(fs.readFileSync(path.join(root, 'provenance.json')));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'index.cjs')))
    .digest('hex'), provenance.sha256);
  assert.equal(provenance.version, '7.29.0');
  assert.match(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8'), /Permission is hereby granted/);
});
