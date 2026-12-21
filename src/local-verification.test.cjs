'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {executeVerification} = require('./local-cli.cjs');
const {digest} = require('./acceptance.cjs');

// These deliberately small native-format fixtures test parsing and provenance;
// their counters are not an application execution or coverage qualification.
function fixture(run, {branchless = false} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-verification-boundary-'));
  fs.mkdirSync(path.join(directory, 'src'));
  const source = path.join(directory, 'src', 'handler.js');
  fs.writeFileSync(source, branchless ? 'module.exports = 1;\n' :
    'module.exports = value => { if (!value) throw Error("Missing input"); return value; };\n');
  const location = {start: {line: 1, column: 0}, end: {line: 1, column: 20}};
  const report = (hits = [1, 1]) => ({[source]: {path: source,
    statementMap: {0: location}, s: {0: 1}, fnMap: {}, f: {},
    branchMap: branchless ? {} : {0: {type: 'if', line: 1, loc: location, locations: [location, location]}},
    b: branchless ? {} : {0: hits}}});
  const config = {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md',
    verification: [['node', 'verification-fixture']],
    coverage: {format: 'istanbul', report: 'coverage.json', source_directory: 'src'}};
  const filename = path.join(directory, 'coverage.json');
  // Verification commands never start a process: the injected runner stands in for spawnSync and applies each command's effect.
  const fake = () => ({status: 0, stdout: 'verification completed\n', stderr: ''});
  try {return run({directory, config, filename, report, source, run: fake});}
  finally {fs.rmSync(directory, {recursive: true, force: true});}
}

test('partial native counters and a coverage command exit remain separate honest evidence', () => fixture(f => {
  const native = f.report([1, 0]);
  const run = () => {
    fs.writeFileSync(f.filename, JSON.stringify(native));
    return {status: 1, stdout: 'Fixture counters contain one unhit branch\n', stderr: ''};
  };
  const result = executeVerification({...f, run});
  assert.equal(result.verification_status, 'failed');
  assert.equal(result.commands[0].exit_code, 1);
  assert.match(result.commands[0].stdout, /one unhit branch/);
  assert.equal(result.commands[0].stdout_digest, digest(result.commands[0].stdout));
  assert.deepEqual(result.exact_coverage, {lines: [1, 1], branches: [2, 1]});
  assert.equal(result.coverage.status, 'below_threshold');
  assert.equal(result.coverage.passed, false);
  assert.equal(result.coverage.artifact_freshness, 'observed_current_run');
}));

test('a genuine assertion failure is preserved and cannot be relabeled a coverage-only failure', () => fixture(f => {
  fs.writeFileSync(f.filename, JSON.stringify(f.report([1, 0])));
  const run = () => ({status: 1, stdout: '', stderr: "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 'news' !== 'wrong'\n"});
  const result = executeVerification({...f, run});
  assert.equal(result.verification_status, 'failed');
  assert.equal(result.commands[0].exit_code, 1);
  assert.match(result.commands[0].stderr, /AssertionError/);
  assert.equal(result.commands[0].stderr_digest, digest(result.commands[0].stderr));
  assert.equal(result.coverage.artifact_freshness, 'unverified');
  assert.equal(result.coverage.passed, false);
}));

test('an unchanged pre-existing passing report is not presented as this run coverage', () => fixture(f => {
  fs.writeFileSync(f.filename, JSON.stringify(f.report()));
  const result = executeVerification(f);
  assert.equal(result.verification_status, 'passed');
  assert.equal(result.coverage.status, 'exact');
  assert.equal(result.coverage.artifact_freshness, 'unverified');
  assert.equal(result.coverage.passed, false);
}));

test('regenerated native data has observed freshness while a genuine branchless source stays exact', () => fixture(f => {
  const native = JSON.stringify(f.report());
  const run = () => {fs.writeFileSync(f.filename, native); return {status: 0, stdout: '', stderr: ''};};
  const result = executeVerification({...f, run});
  assert.deepEqual(result.exact_coverage, {lines: [1, 1], branches: [0, 0]});
  assert.equal(result.coverage.status, 'exact');
  assert.equal(result.coverage.artifact_freshness, 'observed_current_run');
  assert.equal(result.coverage.passed, true);
}, {branchless: true}));

test('a regenerated LCOV report is measured exactly, as the repository recipe produces it', () => fixture(f => {
  const lcov = 'TN:\nSF:src/handler.js\nDA:1,1\nLF:1\nLH:1\nBRDA:1,0,0,1\nBRDA:1,1,0,1\nBRF:2\nBRH:2\nend_of_record\n';
  const run = () => {fs.writeFileSync(path.join(f.directory, 'node.lcov'), lcov); return {status: 0, stdout: '', stderr: ''};};
  const config = {...f.config, coverage: {format: 'lcov', report: 'node.lcov', source_directory: 'src'}};
  const result = executeVerification({...f, config, run});
  assert.equal(result.verification_status, 'passed');
  assert.deepEqual(result.exact_coverage, {lines: [1, 1], branches: [2, 2]});
  assert.equal(result.coverage.status, 'exact');
  assert.equal(result.coverage.passed, true);
}));

test('missing, malformed, unsupported and empty native coverage remain unavailable rather than invented counts', () => {
  for (const kind of ['missing', 'malformed', 'unsupported', 'empty', 'empty-lines']) fixture(f => {
    let config = f.config;
    if (kind === 'malformed') fs.writeFileSync(f.filename, '{not json');
    if (kind === 'unsupported') {
      fs.writeFileSync(f.filename, JSON.stringify(f.report()));
      config = {...config, coverage: {...config.coverage, format: 'unsupported-native'}};
    }
    if (kind === 'empty') fs.writeFileSync(f.filename, '{}');
    if (kind === 'empty-lines') {
      const native = f.report(); native[f.source].statementMap = {}; native[f.source].s = {};
      fs.writeFileSync(f.filename, JSON.stringify(native));
    }
    const result = executeVerification({...f, config});
    assert.equal(result.coverage.status, 'unavailable', kind);
    assert.equal(result.coverage.passed, false, kind);
    assert.equal(result.exact_coverage, null, kind);
    assert.ok(result.coverage.error, kind);
    assert.equal(result.commands[0].exit_code, 0, kind);
  });
});

test('coverage symlinks outside the checkout and directory artifacts are never read for measurement', () => {
  for (const kind of ['outside-symlink', 'directory']) fixture(f => {
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-outside-artifact-'));
    try {
      const content = 'EXTERNAL-FIXTURE-CONTENT-MUST-NOT-ENTER-EVIDENCE';
      const filename = path.join(external, 'outside.json'); fs.writeFileSync(filename, content);
      if (kind === 'outside-symlink') fs.symlinkSync(filename, f.filename);
      else fs.mkdirSync(f.filename);
      const result = executeVerification(f);
      assert.equal(result.coverage.status, 'unavailable');
      assert.equal(result.report_digest, null);
      assert.equal(JSON.stringify(result).includes(content), false);
      assert.match(result.coverage.error, kind === 'outside-symlink' ? /escapes/ : /regular file/);
    } finally {fs.rmSync(external, {recursive: true, force: true});}
  });
});

test('spawn failures and interrupted commands are explicit failures while remaining verification still executes', () => fixture(f => {
  fs.writeFileSync(f.filename, JSON.stringify(f.report()));
  const verification = [['throw-fixture'], ['error-fixture'], ['no-result-fixture'], ['signal-fixture'], ['last-fixture']];
  const run = (program, argv, settings) => {
    if (program === 'throw-fixture') throw Object.assign(new Error('fixture spawn throw'), {code: 'EACCES'});
    if (program === 'error-fixture') return {status: null, error: new Error('fixture spawn error')};
    if (program === 'no-result-fixture') return undefined;
    if (program === 'signal-fixture') return {status: null, signal: 'SIGTERM', stderr: 'fixture process interrupted'};
    return {status: 0, stdout: 'last check ran\n', stderr: ''};
  };
  const result = executeVerification({...f, config: {...f.config, verification}, run});
  assert.equal(result.verification_status, 'failed');
  assert.deepEqual(result.commands.map(item => item.exit_code), [null, null, null, null, 0]);
  assert.equal(result.commands[0].error.code, 'EACCES');
  assert.equal(result.commands[1].error.code, null);
  assert.match(result.commands[2].error.message, /no result/);
  assert.equal(result.commands[3].signal, 'SIGTERM');
  assert.match(result.commands[4].stdout, /last check ran/);
}));

test('unreadable, ambiguous and empty native reports yield unavailable coverage without terminating verification evidence', () => {
  const reports = [
    '{malformed',
    '{"type": "istanbul", "type": "istanbul"}',
    JSON.stringify({}),
    JSON.stringify({[path.join('src', 'handler.js')]: {path: 'src/handler.js', statementMap: {}, s: {}, branchMap: {}, b: {}}}),
  ];
  for (const content of reports) fixture(f => {
    fs.writeFileSync(f.filename, content);
    const result = executeVerification(f);
    assert.equal(result.coverage.status, 'unavailable');
    assert.equal(result.exact_coverage, null);
    assert.equal(result.commands[0].exit_code, 0);
    assert.equal(result.coverage.passed, false);
  });
});

test('additional checks cannot replace or even rewrite the accepted report after native measurement', () => {
  for (const kind of ['changed', 'same-bytes']) fixture(f => {
    fs.writeFileSync(f.filename, JSON.stringify(f.report()));
    // The additional check rewrites the accepted report: appending a byte, or the same bytes with a later modification time.
    const run = program => {
      if (program !== 'additional-fixture') return {status: 0, stdout: '', stderr: ''};
      if (kind === 'changed') {fs.appendFileSync(f.filename, ' '); return {status: 7, stdout: '', stderr: ''};}
      fs.writeFileSync(f.filename, fs.readFileSync(f.filename)); fs.utimesSync(f.filename, new Date(), new Date(Date.now() + 1000));
      return {status: 0, stdout: '', stderr: ''};
    };
    assert.throws(() => executeVerification({...f, run, additional: [['additional-fixture']]}), /changed accepted coverage artifacts/);
  });
});

test('private signing material in process output never becomes review evidence', () => fixture(f => {
  const marker = '-----BEGIN PRIVATE KEY-----\nfictional non-key fixture\n-----END PRIVATE KEY-----';
  const run = () => ({status: 0, stdout: marker + '\n', stderr: ''});
  assert.throws(() => executeVerification({...f, run}), error =>
    /Private signing material/.test(error.message) && !error.message.includes('fictional non-key fixture'));
}));


test('opaque native artifact I/O errors remain unavailable observations rather than a fabricated report', t => fixture(f => {
  fs.writeFileSync(f.filename, JSON.stringify(f.report()));
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (filename, ...args) => {
    if (filename === f.filename) throw new Error('fixture opaque I/O failure');
    return read(filename, ...args);
  });
  const result = executeVerification(f);
  assert.equal(result.coverage.status, 'unavailable');
  assert.equal(result.coverage.error, 'Coverage artifact is unavailable');
  assert.equal(result.report_digest, null);
  assert.equal(result.exact_coverage, null);
}));


test('normal verification inherits only the existing safe local environment boundary', () => fixture(f => {
  const previousKey = process.env.CLOUSEAU_FIXTURE_PROVIDER_KEY;
  const previousVisible = process.env.CLOUSEAU_FIXTURE_VISIBLE;
  process.env.CLOUSEAU_FIXTURE_PROVIDER_KEY = 'fixture-only-must-not-enter-model-evidence';
  process.env.CLOUSEAU_FIXTURE_VISIBLE = 'preserved-nonsecret-fixture';
  try {
    fs.writeFileSync(f.filename, JSON.stringify(f.report()));
    const run = (program, argv, settings) => {
      assert.equal(settings.env.CLOUSEAU_FIXTURE_PROVIDER_KEY, undefined);
      assert.equal(settings.env.CLOUSEAU_FIXTURE_VISIBLE, 'preserved-nonsecret-fixture');
      assert.ok(settings.env.PATH);
      return {status: 0, stdout: 'credential boundary preserved\n', stderr: ''};
    };
    const result = executeVerification({...f, run});
    assert.equal(result.verification_status, 'passed');
    assert.match(result.commands[0].stdout, /credential boundary preserved/);
    assert.equal(JSON.stringify(result).includes('fixture-only-must-not-enter-model-evidence'), false);
  } finally {
    if (previousKey === undefined) delete process.env.CLOUSEAU_FIXTURE_PROVIDER_KEY; else process.env.CLOUSEAU_FIXTURE_PROVIDER_KEY = previousKey;
    if (previousVisible === undefined) delete process.env.CLOUSEAU_FIXTURE_VISIBLE; else process.env.CLOUSEAU_FIXTURE_VISIBLE = previousVisible;
  }
}));
