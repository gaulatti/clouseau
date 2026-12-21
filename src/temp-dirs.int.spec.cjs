'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

function scratch(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-temp-test-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

function lifecycle(t, ending) {
  const root = scratch(t);
  const home = scratch(t);
  const work = path.join(home, '.local/share/clouseau/work');
  const script = `const temp = require(${JSON.stringify(path.join(__dirname, 'temp-dirs.cjs'))});
    require('node:fs').writeFileSync(temp.create('clouseau-harness-') + '/f', 'x');
    require('node:fs').writeFileSync(temp.create('clouseau-base-', temp.workDirectory()) + '/f', 'x'); ${ending}`;
  const child = spawn(process.execPath, ['-e', script], {env: {...process.env, TMPDIR: root, HOME: home}, stdio: 'ignore'});
  return new Promise(resolve => child.on('close', () => resolve({left: [...fs.readdirSync(root), ...fs.readdirSync(work)]})));
}

test('a process that returns, exits or throws leaves no directory behind', async t => {
  for (const ending of ['', 'process.exit(3);', 'throw new Error("boom");']) {
    const result = await lifecycle(t, ending);
    assert.deepEqual(result.left, [], `ending ${JSON.stringify(ending)}`);
  }
});

test('SIGINT, SIGTERM and SIGHUP remove the directories and end the process with the conventional status', async t => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const root = scratch(t);
    const home = scratch(t);
    const work = path.join(home, '.local/share/clouseau/work');
    const script = `const temp = require(${JSON.stringify(path.join(__dirname, 'temp-dirs.cjs'))});
      temp.create('clouseau-harness-'); temp.create('clouseau-base-', temp.workDirectory()); console.log('ready'); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ['-e', script], {env: {...process.env, TMPDIR: root, HOME: home}, stdio: ['ignore', 'pipe', 'ignore']});
    const ended = new Promise(resolve => child.on('close', (code, by) => resolve({code, by})));
    await new Promise(resolve => child.stdout.once('data', resolve));
    assert.equal(fs.readdirSync(root).length, 1);
    assert.equal(fs.readdirSync(work).length, 1);
    child.kill(signal);
    assert.deepEqual(await ended, {code: 128 + os.constants.signals[signal], by: null}, signal);
    assert.deepEqual(fs.readdirSync(root), [], signal);
    assert.deepEqual(fs.readdirSync(work), [], signal);
  }
});
