'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const {EventEmitter, once} = require('node:events');
const {executeVerification} = require('./local-cli.cjs');

const lcov = hit => `TN:\nSF:src/a.js\nDA:1,1\nDA:2,${hit}\nBRDA:1,0,0,1\nLF:2\nLH:${hit ? 2 : 1}\nBRF:1\nBRH:1\nend_of_record\n`;

function checkout(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-log-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  fs.mkdirSync(path.join(directory, 'src'));
  fs.writeFileSync(path.join(directory, 'src/a.js'), 'a;\nb;\n');
  return directory;
}
const config = verification => ({version: 1, verification,
  coverage: {format: 'lcov', report: 'lcov.info', source_directory: 'src'}});
const write = hit => [process.execPath, '-e', `require('fs').writeFileSync('lcov.info', ${JSON.stringify(lcov(hit))})`];

test('SIGTERM to a running step prints the interruption reason', async t => {
  const directory = checkout(t);
  const script = `const {executeVerification} = require(${JSON.stringify(path.join(__dirname, 'local-cli.cjs'))});
    executeVerification({directory: ${JSON.stringify(directory)}, config: ${JSON.stringify(config([[process.execPath, '-e', 'process.stdout.write("x"); setTimeout(() => {}, 30000)']]))}});`;
  const child = cp.spawn(process.execPath, ['-e', script], {detached: true, env: {...process.env, GITHUB_ACTIONS: 'true'}});
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', text => {
    stderr += text;
    if (/command 1 .* started/.test(stderr) && !stderr.includes('failed')) setTimeout(() => {try {process.kill(-child.pid, 'SIGTERM');} catch {}}, 500);
  });
  const [code] = await once(child, 'close');
  assert.equal(code, 143);
  assert.match(stderr, /clouseau: failed: verification interrupted by a signal \(SIGTERM\) during command 1 /);
});
