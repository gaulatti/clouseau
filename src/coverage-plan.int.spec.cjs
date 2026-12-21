'use strict';
// Integration spec: this case runs real git in a temporary checkout through test/local-git-fixture.cjs, so it is named by the
// integration convention and no CI workflow or script runs it. The CI unit counterpart, with git mocked, stays in
// src/coverage-plan.test.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {collectLocal, git} = require('./local-git.cjs');
const {repository} = require('../test/local-git-fixture.cjs');

const part = (root = 'src', report = 'coverage.json', format = 'istanbul') =>
  ({format, report, source_directory: root});
const recipe = coverage => ({version: 2, base_branch: 'main', readme: 'README.md',
  repository_policy: 'AGENTS.md', verification: [['node', '--version']], coverage});

test('the complete v2 plan comes from accepted base rather than the proposed recipe', () => repository(f => {
  const proposed = recipe([part('src', 'contributor.json')]);
  fs.writeFileSync(path.join(f.directory, '.clouseau-local.json'), JSON.stringify(proposed));
  git(f.directory, ['add', '.clouseau-local.json']);
  git(f.directory, ['commit', '-qm', 'ci: propose a different recipe']);
  const {localConfig, snapshot} = collectLocal({...f, request: 'Preserve verification policy.', technical: {exact: true}});
  assert.equal(localConfig.version, 2);
  assert.deepEqual(localConfig.coverage, [part('src', 'accepted.json')]);
  assert.ok(snapshot.sources[`${f.base}:.clouseau-local.json`].content.includes('accepted.json'));
}, directory => {
  fs.writeFileSync(path.join(directory, '.clouseau-local.json'), JSON.stringify(recipe([part('src', 'accepted.json')])));
}));
