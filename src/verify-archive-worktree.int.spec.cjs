'use strict';
// Integration spec: it creates a real Git repository and runs scripts/verify-archive, so it is named
// by the integration convention and is never invoked by a CI workflow.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const repo = path.resolve(__dirname, '..');
const environment = () => {const env = {...process.env}; delete env.NODE_TEST_CONTEXT; return env;};

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-verify-archive-worktree-'));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    fs.writeFileSync(path.join(root, name), text);
  };
  return {root, write, cleanup: () => fs.rmSync(root, {recursive: true, force: true})};
}

const caseSource = (name, marker) =>
  `require('node:test').test(${JSON.stringify(name)},()=>{console.log(${JSON.stringify(marker)});});\n`;

test('verify-archive tests the working-tree candidate, including uncommitted edits, untracked files and deletions, not HEAD', () => {
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.root, 'scripts'), {recursive: true});
    fs.mkdirSync(path.join(f.root, 'src'), {recursive: true});
    fs.copyFileSync(path.join(repo, 'scripts/verify-archive'), path.join(f.root, 'scripts/verify-archive'));
    fs.copyFileSync(path.join(repo, 'src/native-test-report.cjs'), path.join(f.root, 'src/native-test-report.cjs'));
    f.write('.gitignore', '.clouseau-work/\nsrc/ignored.test.cjs\n');
    f.write('src/candidate.test.cjs', caseSource('candidate case', 'COMMITTED-VERSION'));
    f.write('src/gone.test.cjs', caseSource('gone case', 'DELETED-VERSION'));
    const git = (...args) => cp.execFileSync('git', ['-C', f.root, ...args], {stdio: 'pipe'});
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'test: freeze candidate fixture');

    // Uncommitted candidate edits: an edited tracked test, a deleted tracked test, an untracked test and an ignored test.
    f.write('src/candidate.test.cjs', caseSource('candidate case', 'CANDIDATE-VERSION'));
    fs.rmSync(path.join(f.root, 'src/gone.test.cjs'));
    f.write('src/added.test.cjs', caseSource('added case', 'UNTRACKED-ADDED'));
    f.write('src/ignored.test.cjs', "throw Error('IGNORED-LEAK: ignored files must not be bundled');\n");

    const run = cp.spawnSync('bash', ['scripts/verify-archive'],
      {cwd: f.root, env: environment(), encoding: 'utf8', timeout: 60000});
    assert.equal(run.status, 0, run.stderr || run.stdout);

    const artifacts = path.join(f.root, '.clouseau-work/verification-runs');
    const [name] = fs.readdirSync(artifacts).sort();
    const manifest = JSON.parse(fs.readFileSync(path.join(artifacts, name, 'manifest.json'), 'utf8'));
    const spec = fs.readFileSync(manifest.traces.spec.path, 'utf8');
    assert.match(spec, /CANDIDATE-VERSION/, 'the uncommitted edit to a tracked test must be run');
    assert.match(spec, /UNTRACKED-ADDED/, 'an untracked, non-ignored test must be run');
    assert.doesNotMatch(spec, /COMMITTED-VERSION/, 'HEAD contents must not be the tested revision');
    assert.doesNotMatch(spec, /DELETED-VERSION/, 'a test deleted from the working tree must not be bundled');
    assert.doesNotMatch(spec, /IGNORED-LEAK/, 'ignored files must not be bundled');
    assert.equal(fs.existsSync(manifest.cwd), false, 'the temporary bundle must be removed');
  } finally {f.cleanup();}
});
