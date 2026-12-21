'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomBytes, createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');
const {digest} = require('./acceptance.cjs');
const transport = require('./record-transport.cjs');
const {RECORD} = require('./acceptance-controller.cjs');

function fixture() {
  const context = {repo: {owner: 'example', repo: 'radio'}, runId: 456};
  const record = {version: 2, snapshot: {repository: 'example/radio', head_sha: 'a'.repeat(40), base_sha: 'b'.repeat(40)},
    result: {decision: 'auto_approve', reviews: []}};
  const assessment = {version: 2, number: 3, head_sha: record.snapshot.head_sha, base_sha: record.snapshot.base_sha,
    decision: 'auto_approve', record_digest: digest(record)};
  return {assessment, record, repair: null, context, runAttempt: '2'};
}
const raw = value => gzipSync(Buffer.from(JSON.stringify(value))).toString('base64url');
const envelope = payload => JSON.parse(gunzipSync(Buffer.from(payload, 'base64url')));
function directory(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-record-test-'));
  try {return run(dir);} finally {fs.rmSync(dir, {recursive: true, force: true});}
}

test('publish and receive transfer only bound JSON files; a missing record cannot reuse a stale disk file', () => directory(dir => {
  const f = fixture(); const recordPath = path.join(dir, 'source.json');
  fs.writeFileSync(recordPath, JSON.stringify(f.record));
  const outputs = {};
  const publish = () => transport.publish({...f, mode: 'job-output', recordPath,
    core: {setOutput: (name, value) => {outputs[name] = value;}}});
  publish();
  const received = path.join(dir, 'received/record.json');
  transport.receive({...f, mode: 'job-output', payload: transport.joinParts(JSON.parse(outputs['review-record']), true), recordPath: received});
  assert.deepEqual(JSON.parse(fs.readFileSync(received)), f.record);
  assert.equal(fs.existsSync(`${received}.repair.json`), false);
  f.repair = {proposal: {}}; f.assessment.repair_digest = digest(f.repair);
  fs.writeFileSync(`${recordPath}.repair.json`, JSON.stringify(f.repair)); publish();
  transport.receive({...f, mode: 'job-output', payload: transport.joinParts(JSON.parse(outputs['review-record']), true), recordPath: received});
  assert.deepEqual(JSON.parse(fs.readFileSync(`${received}.repair.json`)), f.repair);
  fs.writeFileSync(recordPath, Buffer.alloc(transport.MAX_EXPANDED_BYTES + 1));
  assert.throws(publish, /source file exceeds/);
  delete f.assessment.record_digest; delete f.assessment.repair_digest;
  publish();
  transport.receive({...f, mode: 'job-output', payload: transport.joinParts(JSON.parse(outputs['review-record']), true), recordPath: received});
  assert.deepEqual(JSON.parse(fs.readFileSync(received)), f.record, 'no fabricated empty record overwrites prior evidence');
}));

test('bounded diagnostic logs reconstruct the exact original bytes and hash without raw model text', () => directory(dir => {
  const recordPath = path.join(dir, 'record.json'); const lines = [];
  const core = {info: line => lines.push(line)};
  transport.preserveDiagnostic({mode: 'job-output', core, recordPath});
  assert.deepEqual(lines, []);
  const bytes = Buffer.from(JSON.stringify({failure: 'negative review must survive', observations: randomBytes(12000).toString('hex')}, null, 2) + '\n');
  fs.writeFileSync(`${recordPath}.diagnostic.json`, bytes);
  transport.preserveDiagnostic({mode: 'job-output', core, recordPath});
  const encoded = lines.slice(1, -1).map((line, index) => {
    assert.match(line, new RegExp(`^CLOUSEAU_DIAGNOSTIC_GZIP_BASE64URL ${index + 1} [A-Za-z0-9_-]{1,4096}$`));
    return line.split(' ')[2];
  }).join('');
  assert.deepEqual(gunzipSync(Buffer.from(encoded, 'base64url')), bytes);
  assert.ok(lines[0].includes(createHash('sha256').update(bytes).digest('hex')));
  assert.equal(lines.at(-1), 'CLOUSEAU_DIAGNOSTIC_GZIP_BASE64URL_END');
  assert.ok(lines.every(line => !line.includes('negative review must survive')));
  fs.rmSync(`${recordPath}.diagnostic.json`); fs.mkdirSync(`${recordPath}.diagnostic.json`);
  assert.throws(() => transport.preserveDiagnostic({mode: 'job-output', core, recordPath}), /EISDIR/);
}));

test('oversized diagnostics remain exact and private on the worker, with an explicit non-artifact failure', () => directory(dir => {
  for (const bytes of [Buffer.alloc(transport.MAX_EXPANDED_BYTES + 1, 65), randomBytes(310000)]) {
    const recordPath = path.join(dir, 'record.json'); const lines = [];
    fs.writeFileSync(`${recordPath}.diagnostic.json`, bytes);
    const options = {...fixture(), mode: 'job-output', core: {info: line => lines.push(line)}, recordPath};
    assert.throws(() => transport.preserveDiagnostic({...options, runAttempt: 'invalid'}), /diagnostic run identity/);
    // A checkout and a temporary directory beside it, whatever the host's own temporary directory and working directory are.
    const checkout = fs.mkdtempSync(path.join(dir, 'checkout-')), temporary = fs.mkdtempSync(path.join(dir, 'tmp-'));
    const previousTmpdir = process.env.TMPDIR, cwd = process.cwd();
    let retained;
    try {
      process.chdir(checkout);
      process.env.TMPDIR = checkout;
      assert.throws(() => transport.preserveDiagnostic(options), /outside checkout/);
      process.env.TMPDIR = temporary;
      assert.throws(() => transport.preserveDiagnostic(options), /Worker-local private evidence; not a GitHub artifact/);
      retained = lines[0].match(/at (.*?) sha256=/)[1];
      assert.equal(path.dirname(path.dirname(retained)), temporary);
    } finally {
      process.chdir(cwd);
      if (previousTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmpdir;
    }
    try {
      assert.deepEqual(fs.readFileSync(retained), bytes);
      assert.deepEqual(fs.readFileSync(`${recordPath}.diagnostic.json`), bytes);
      assert.equal(fs.statSync(retained).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(retained)).mode & 0o777, 0o700);
      assert.ok(path.basename(path.dirname(retained)).startsWith('clouseau-review-456-2-'));
      assert.ok(lines[0].includes(createHash('sha256').update(bytes).digest('hex')));
    } finally {fs.rmSync(path.dirname(retained), {recursive: true});}
  }
}));

test('a checkout directly beneath the system temporary directory still retains oversized evidence outside it', () => directory(dir => {
  const cwd = process.cwd(); const recordPath = path.join(dir, 'record.json'); const lines = [];
  fs.writeFileSync(`${recordPath}.diagnostic.json`, Buffer.alloc(transport.MAX_EXPANDED_BYTES + 1));
  try {
    process.chdir(dir);
    assert.throws(() => transport.preserveDiagnostic({...fixture(), recordPath, mode: 'job-output',
      core: {info: line => lines.push(line)}}), /Oversized diagnostic retained/);
    const retained = lines[0].match(/at (.*?) sha256=/)[1];
    assert.notEqual(path.dirname(retained), dir);
    fs.rmSync(path.dirname(retained), {recursive: true});
  } finally {process.chdir(cwd);}
}));

test('the default packaged record path remains usable without changing existing artifacts', () => directory(dir => {
  const cwd = process.cwd();
  try {
    process.chdir(dir); fs.mkdirSync(path.dirname(RECORD), {recursive: true});
    const f = fixture(); fs.writeFileSync(RECORD, JSON.stringify(f.record));
    const outputs = {};
    const core = {setOutput: (name, value) => {outputs[name] = value;}, info() {}};
    transport.publish({...f, mode: 'job-output', core});
    fs.rmSync(RECORD);
    transport.receive({...f, mode: 'job-output', payload: transport.joinParts(JSON.parse(outputs['review-record']), true)});
    assert.deepEqual(JSON.parse(fs.readFileSync(RECORD)), f.record);
    transport.preserveDiagnostic({mode: 'job-output', core});
  } finally {process.chdir(cwd);}
}));
