'use strict';
// Install before importing either review fixture: CommonJS destructures and caches
// these dependencies. Each unit spec has its own process and needs its own mocks.
const {test, mock} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {memoryFs, loadWithFs} = require('./memory-fs.cjs');
const fs = memoryFs();
const policy = path.resolve(__dirname, '../../policy/change-acceptance.md');
fs.mkdirSync(path.dirname(policy), {recursive: true});
fs.writeFileSync(policy, '# Mock review policy\nAssess the supplied evidence against the accepted requirement.\n');
loadWithFs(require.resolve('../../src/local-review.cjs'), fs);
const runtime = mock.method(require('../run-acceptance-fixture.cjs'), 'runFixture', () => ({
  runtime: 'mock', exit_code: 0, exact_coverage: true,
  lines: {count: 1, covered: 1}, branches: {count: 1, covered: 1},
}));
const engine = mock.method(require('../../src/local-version.cjs'), 'engineDigest', () => 'e'.repeat(64));

test('shared review fixture uses process-local runtime, engine, and filesystem doubles', async () => {
  const runtimeCalls = runtime.mock.callCount();
  const engineCalls = engine.mock.callCount();
  const {fixture} = require('../local-review-fixture.cjs');
  const f = await fixture();
  assert.equal(runtime.mock.callCount(), runtimeCalls + 1);
  assert.equal(engine.mock.callCount(), engineCalls + 1);
  assert.equal(f.trust.reviewer_digest, 'e'.repeat(64));
  assert.equal(JSON.parse(f.snapshot.sources.verification.content).runtime.runtime, 'mock');
  assert.match(fs.readFileSync(policy, 'utf8'), /^# Mock review policy/);
});
