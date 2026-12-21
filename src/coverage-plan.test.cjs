'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const {coverageParts} = require('./coverage-plan.cjs');
const {readLocalConfig, collectLocal} = require('./local-git.cjs');

const part = (root = 'src', report = 'coverage.json', format = 'istanbul') =>
  ({format, report, source_directory: root});
const recipe = coverage => ({version: 2, base_branch: 'main', readme: 'README.md',
  repository_policy: 'AGENTS.md', verification: [['node', '--version']], coverage});

test('canonical repository source root is representable without relaxing report or general paths', () => {
  for (const version of [1, 2]) {
    for (const format of version === 1 ? ['llvm', 'istanbul', 'coveragepy', 'go'] : ['istanbul', 'coveragepy', 'go', 'lcov']) {
      const coverage = part('.', 'native.json', format);
      const config = {...recipe(version === 1 ? coverage : [coverage]), version};
      assert.deepEqual(coverageParts(config), [coverage]);
      assert.equal(readLocalConfig(config), config);
      for (const field of ['report', 'readme', 'repository_policy']) {
        const invalid = structuredClone(config);
        if (field === 'report') (version === 1 ? invalid.coverage : invalid.coverage[0]).report = '.';
        else invalid[field] = '.';
        assert.throws(() => readLocalConfig(invalid), /Invalid local-only/);
      }
    }
  }
  for (const root of ['', './', './src', 'src/..', '../src', '/src', 'src\\nested', 'src\0']) {
    assert.throws(() => coverageParts(recipe([part(root)])), /Invalid local-only/);
  }
  for (const roots of [['.', 'src'], ['src', '.'], ['.', '.'], ['.', '.storybook'], ['.storybook', '.']]) {
    assert.throws(() => coverageParts(recipe(roots.map((root, index) => part(root, `report${index}.json`)))), /Invalid local-only/);
  }
  assert.equal(require('./acceptance-sources.cjs').safePath('.'), false);
});

test('v2 explicit native parts preserve the v1 single-artifact contract', () => {
  for (const format of ['llvm', 'istanbul', 'coveragepy', 'go']) {
    const coverage = {...part('src', 'native.json', format), legacy_metadata: true};
    const config = {...recipe(coverage), version: 1, legacy_metadata: true};
    assert.deepEqual(coverageParts(config), [coverage]);
    assert.equal(readLocalConfig(config), config);
  }
  const value = recipe([part('backend', 'backend.json', 'coveragepy'), part('frontend/app', 'frontend.json')]);
  assert.equal(readLocalConfig(value), value);
  assert.equal(coverageParts(value), value.coverage);
  assert.doesNotThrow(() => coverageParts(recipe([part('src'), part('src-other', 'other.json')])));
});

test('coverage configuration rejects unsafe paths, unknown policy fields and ambiguous native parts', () => {
  const invalid = [null, {version: 3}, recipe(null), recipe([]), recipe('not a plan'),
    recipe(Array.from({length: 33}, (_, index) => part('src' + index, `report${index}.json`))),
    recipe([null]), recipe([{...part(), format: ''}]), recipe([{...part(), format: '../unsafe'}]),
    recipe([{...part(), report: '../outside.json'}]), recipe([{...part(), report: null}]),
    recipe([{...part(), source_directory: '/outside'}]), recipe([{...part(), source_directory: null}]),
    recipe([{...part(), excludes: ['uncovered.ts']}]),
    {...recipe([part()]), exclude: ['uncovered.ts']},
    {...recipe([part()]), verfication: [['must-not-execute']]},
    {...recipe([part()]), provider_key: 'fixture-not-a-real-credential'},
    recipe([part('backend'), part('frontend', 'coverage.json')]),
    recipe([part('src'), part('src', 'other.json')]),
    recipe([part('src'), part('src/nested', 'other.json')]),
    recipe([part('src/nested'), part('src', 'other.json')])];
  for (const config of invalid) {
    assert.throws(() => coverageParts(config), /Invalid local-only/);
    assert.throws(() => readLocalConfig(config), /Invalid local-only/);
  }
});

test('local assessment retains a safe unsupported format as unavailable evidence while native CI configuration remains strict', () => {
  for (const format of ['gcov', 'llvm']) {
    const config = recipe([part('src', 'native.json', format)]);
    assert.equal(readLocalConfig(config), config);
    assert.deepEqual(coverageParts(config, {allowUnsupported: true}), config.coverage);
    assert.throws(() => coverageParts(config), /Invalid local-only/);
  }
});

// Mocked twin of the real-git case in coverage-plan.int.spec.cjs: git answers from an in-memory two-commit checkout (the accepted base
// and a head that proposes a different recipe), and the policy file is answered from memory. No git, filesystem or GitHub call happens.
test('mocked: the complete v2 plan comes from accepted base rather than the proposed recipe', t => {
  const DIR = '/virtual/coverage-plan', BASE = 'b'.repeat(40), HEAD = 'h'.repeat(40);
  const POLICY = path.join(__dirname, '../policy/change-acceptance.md');
  const base = {'README.md': 'Handle input.\n', 'AGENTS.md': 'Preserve purpose.\n', 'src/handler.js': 'module.exports = 1;\n',
    '.clouseau-local.json': JSON.stringify(recipe([part('src', 'accepted.json')]))};
  const trees = {[BASE]: base, [HEAD]: {...base, '.clouseau-local.json': JSON.stringify(recipe([part('src', 'contributor.json')]))}};
  const fatal = message => Object.assign(new Error(message), {status: 128});
  t.mock.method(cp, 'execFileSync', (file, args) => {
    if (file !== 'git' || args[0] !== '-C' || args[1] !== DIR) throw new Error(`unexpected command: ${file} ${args.join(' ')}`);
    const [command, ...params] = args.slice(2);
    switch (command) {
      case 'rev-parse': return `${params.at(-1) === 'HEAD' ? HEAD : BASE}\n`;
      case 'remote': return 'https://github.com/example/coverage-plan.git\n';
      case 'status': return '';
      case 'log': return params.includes('-1') ? 'ci: propose a different recipe\n' : `${BASE} feat: accept input\n`;
      case 'ls-tree': return params.at(-1) in trees[params[0]] ? `100644 blob ${'0'.repeat(40)}\t${params.at(-1)}\n` : '';
      case 'show': {
        const spec = params[0], revision = spec.slice(0, 40), name = spec.slice(41);
        if (!(name in trees[revision])) throw fatal(`fatal: path '${name}' does not exist`);
        return trees[revision][name];
      }
      case 'diff':
        if (params.includes('--name-status')) return 'M\0.clouseau-local.json\0';
        return '--- a/.clouseau-local.json\n+++ b/.clouseau-local.json\n@@ -1 +1 @@\n-accepted\n+proposed\n';
      default: throw new Error(`unsupported git command: ${command}`);
    }
  });
  const realRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => (file === POLICY ? 'Policy: preserve verification.\n' : realRead(file, ...rest)));
  const {localConfig, snapshot} = collectLocal({directory: DIR, base: BASE, request: 'Preserve verification policy.', technical: {exact: true}});
  assert.equal(localConfig.version, 2);
  assert.deepEqual(localConfig.coverage, [part('src', 'accepted.json')]);
  assert.ok(snapshot.sources[`${BASE}:.clouseau-local.json`].content.includes('accepted.json'));
  assert.equal(snapshot.head_sha, HEAD);
});
