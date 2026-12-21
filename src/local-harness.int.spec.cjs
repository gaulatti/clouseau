'use strict';
// Integration test (not a unit test): it starts real child processes (node -e, /usr/bin/true, a missing program) through the
// native harness transport, so CI never runs it. The unit-level counterparts, on a scripted child_process.spawn, are in
// local-harness.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {digest} = require('./acceptance.cjs');
const {invoke} = require('./local-harness.cjs');

test('native harness process transport captures results and bounds failures without exposing stderr', async () => {
  assert.equal(await invoke(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {input: 'fixture'}), 'fixture');
  await assert.rejects(invoke(process.execPath, ['-e', 'process.stderr.write("fictional-sensitive-diagnostic");process.exit(3)'],
    {input: ''}), error => error.message.includes('(3)') && !error.message.includes('fictional-sensitive-diagnostic') &&
      error.harnessDiagnostic.stderr === 'fictional-sensitive-diagnostic' && error.harnessDiagnostic.exit_code === 3);
  await assert.rejects(invoke('/nonexistent-clouseau-harness', [], {input: ''}), /ENOENT/);
  await assert.rejects(invoke(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], {input: '', timeoutMs: 20}), error =>
    error.message.includes('failed') && error.harnessDiagnostic.controller_kill_reasons.includes('native_timeout') &&
      error.harnessDiagnostic.timeout_ms === 20);
  await assert.rejects(invoke(process.execPath, ['-e', 'process.stdout.write("x".repeat(1000));setTimeout(()=>{},10000)'],
    {input: '', maxBytes: 10}), error => error.message.includes('failed') &&
      error.harnessDiagnostic.controller_kill_reasons.includes('native_output_limit') &&
      error.harnessDiagnostic.stdout_characters > 10 && error.harnessDiagnostic.max_characters === 10);
  assert.equal(await invoke('/usr/bin/true', [], {input: 'x'.repeat(1000000)}), '');
});

test('failed native stdout is retained privately with bounded tails, full counts and digest', async () => {
  const stdout = 'fictional-private-output-'.repeat(150) + JSON.stringify({type: 'result', subtype: 'fictional-error', is_error: true});
  const stderr = 'fictional-private-stderr-'.repeat(150);
  await assert.rejects(invoke(process.execPath, ['-e',
    `process.stdout.write(${JSON.stringify(stdout)}, () => process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(1)))`],
  {input: ''}), error => {
    const diagnostic = error.harnessDiagnostic;
    assert.equal(diagnostic.stdout_tail, stdout.slice(-2000));
    assert.equal(diagnostic.stderr, stderr.slice(-2000));
    assert.equal(diagnostic.stdout_characters, stdout.length);
    assert.equal(diagnostic.stdout_bytes, Buffer.byteLength(stdout));
    assert.equal(diagnostic.stdout_digest, digest(stdout));
    assert.deepEqual(diagnostic.controller_kill_reasons, []);
    assert.equal(diagnostic.timeout_ms, 300000);
    assert.equal(diagnostic.max_characters, 3000000);
    assert.ok(diagnostic.elapsed_ms >= 0);
    assert.ok(!error.message.includes('fictional-private'));
    assert.ok(error.message.includes(digest(diagnostic)));
    return true;
  });
});

test('failed non-ASCII output keeps whole code points in bounded tails and distinct byte counts', async () => {
  const stdout = 'x' + '💡'.repeat(1500) + 'العربية';
  const stderr = '💡'.repeat(1500);
  await assert.rejects(invoke(process.execPath, ['-e',
    `process.stdout.write(${JSON.stringify(stdout)}, () => process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(1)))`],
  {input: ''}), error => {
    const diagnostic = error.harnessDiagnostic;
    assert.ok(diagnostic.stdout_tail.length <= 2000 && diagnostic.stderr.length <= 2000);
    for (const tail of [diagnostic.stdout_tail, diagnostic.stderr]) {
      assert.ok(!/^[\uDC00-\uDFFF]/.test(tail) && !/[\uD800-\uDBFF]$/.test(tail));
      assert.equal(Buffer.from(tail, 'utf8').toString('utf8'), tail);
    }
    assert.equal(diagnostic.stdout_characters, stdout.length);
    assert.equal(diagnostic.stdout_bytes, Buffer.byteLength(stdout));
    assert.notEqual(diagnostic.stdout_bytes, diagnostic.stdout_characters);
    assert.equal(diagnostic.stdout_digest, digest(stdout));
    return true;
  });
});

test('native transport preserves UTF-8 characters split across process writes', async () => {
  const text = 'fictional 💡 العربية';
  const script = `const bytes=Buffer.from(${JSON.stringify(text)}); let index=0;
    function next(){if(index<bytes.length) process.stdout.write(bytes.subarray(index,index+1),()=>{index++;setTimeout(next,5);});} next();`;
  assert.equal(await invoke(process.execPath, ['-e', script], {input: ''}), text);
});
