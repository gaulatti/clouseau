'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validateConfig, loadConfig} = require('./config.cjs');
const valid = require('../examples/colombo.json');

test('configuration is explicit and cannot omit technical or owner requirements', () => {
  assert.deepEqual(validateConfig(valid), valid);
  for (const field of Object.keys(valid)) {
    const config = structuredClone(valid); delete config[field];
    assert.throws(() => validateConfig(config), /Invalid Clouseau/, field);
  }
  for (const mutate of [
    config => {config.version = 3;},
    config => {config.repository_policy = '../untrusted.md';},
    config => {config.readme = '/tmp/untrusted.md';},
    config => {config.manual_reviewer = '';},
    config => {config.workflow = '../other.yml';},
    config => {config.verification.steps = ['Only lint', 'Only lint'];},
    config => {config.verification.steps = [];},
    config => {config.deployment.paths = [];},
  ]) {
    const config = structuredClone(valid); mutate(config);
    assert.throws(() => validateConfig(config), /Invalid Clouseau/);
  }
  assert.equal(validateConfig({...valid, deployment: null}).deployment, null);
});

test('trusted configuration loading validates files and rejects missing or malformed input', t => {
  const fs = require('node:fs');
  const files = new Map();
  // Every file is in memory: fs.readFileSync answers from this map, and an unknown path fails as ENOENT.
  t.mock.method(fs, 'readFileSync', name => {
    if (!files.has(name)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${name}'`), {code: 'ENOENT'});
    return files.get(name);
  });
  const filename = '/virtual/clouseau/config.json';
  files.set(filename, JSON.stringify(valid));
  assert.deepEqual(loadConfig(filename), valid);
  assert.throws(() => loadConfig(), /trusted repository configuration/);
  assert.throws(() => loadConfig('/virtual/clouseau/missing.json'), /ENOENT/);
  files.set(filename, 'invalid');
  assert.throws(() => loadConfig(filename), SyntaxError);
  files.set(filename, '{}');
  assert.throws(() => loadConfig(filename), /Invalid Clouseau/);
});

test('version two explicitly selects bounded qualified model roles and cannot alter policy thresholds', () => {
  const config = {...valid, version: 2, acceptance: {examiner: 'deepseek-flash', challenger: 'deepseek-v4-pro',
    grader: 'deepseek', grading_model: 'deepseek-flash', repair_attempts: 2}};
  assert.deepEqual(validateConfig(config), config);
  assert.equal(validateConfig({...config, acceptance: {...config.acceptance, grader: 'typesafe'}}).acceptance.grader, 'typesafe');
  assert.equal(validateConfig({...config, acceptance: {...config.acceptance, grader: 'routed'}}).acceptance.grader, 'routed');
  for (const mutate of [
    c => {delete c.acceptance;}, c => {c.acceptance.examiner = 'unknown';}, c => {c.acceptance.challenger = 'unknown';},
    c => {c.acceptance.grader = 'unknown';}, c => {c.acceptance.grading_model = 'unqualified';},
    c => {c.acceptance.repair_attempts = 100;}, c => {c.acceptance.product_threshold = 0;},
  ]) {const changed = structuredClone(config); mutate(changed); assert.throws(() => validateConfig(changed), /acceptance configuration/);}
});

test('receipt trust cannot be silently attached to the legacy reviewer', () => {
  // A complete trust policy with a generated key: only the protocol version is wrong, and no case directory is built.
  const {publicKey} = require('node:crypto').generateKeyPairSync('ed25519');
  const trust = {mode: 'required', reviewer_digest: 'd'.repeat(64), max_age_seconds: 172800,
    keys: [{id: 'test-runner', issuer: 'fictional-runner', github_actor: 'fixture-author', revoked: false,
      public_key: publicKey.export({type: 'spki', format: 'pem'})}]};
  assert.throws(() => validateConfig({...valid, version: 1, local_review: trust}), /protocol version two/);
});

test('manual merge policy must be explicitly selected in accepted protocol-two configuration', () => {
  const config = {...valid, version: 2, acceptance: {examiner: 'deepseek-flash', challenger: 'deepseek-v4-pro',
    grader: 'deepseek', grading_model: 'deepseek-flash', repair_attempts: 2}};
  for (const merge_mode of ['manual', 'automatic']) assert.equal(validateConfig({...config, merge_mode}).merge_mode, merge_mode);
  for (const merge_mode of [null, false, '', 'fallback', 'unprotected']) assert.throws(() => validateConfig({...config, merge_mode}), /merge mode/);
  assert.throws(() => validateConfig({...valid, version: 1, merge_mode: 'manual'}), /merge mode/);
});

test('coverage is the repository rule: no coverage step is required, and a promotion stage may be declared', () => {
  const {prMode, requirement} = require('./coverage-changed.cjs');
  const quick = structuredClone(valid);
  quick.verification.steps = quick.verification.steps.filter(step => step !== 'Enforce 100% line and branch coverage');
  assert.deepEqual(validateConfig(quick), quick);
  assert.equal(prMode(quick), 'none');
  assert.equal(requirement(quick).full, 'every declared verification step');
  assert.equal(prMode(valid), 'exact');
  assert.equal(prMode({...quick, coverage: {mode: 'declared'}}), 'declared', 'an explicit coverage mode is honored as declared');
  assert.equal(prMode(null), 'exact');
  const promoted = {...quick, promotion: {workflow: 'backend-deploy.yml', job: 'promotion', steps: ['Enforce 100% line and branch coverage']}};
  assert.deepEqual(validateConfig(promoted), promoted);
  assert.equal(prMode(promoted), 'none', 'a promotion-stage gate is enforced by the promotion job, not at PR time');
  for (const promotion of [null, [], {}, {workflow: '../x.yml', job: 'promotion', steps: ['a']}, {workflow: 'd.yml', job: '', steps: ['a']},
    {workflow: 'd.yml', job: 'promotion', steps: []}, {workflow: 'd.yml', job: 'promotion', steps: ['a'], extra: true}]) {
    assert.throws(() => validateConfig({...quick, promotion}), /Invalid Clouseau/, JSON.stringify(promotion));
  }
});
