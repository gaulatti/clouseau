import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import boundary from '../../scripts/check-unit-boundary.cjs';

const root = path.resolve('/fictional/repository');
const entry = name => path.join(root, name);
const check = sources => boundary.checkUnitBoundary(Object.keys(sources).filter(name => name.includes('.test.')).map(entry), {
  root,
  readFile(filename) {
    const name = path.relative(root, filename);
    assert.ok(Object.hasOwn(sources, name), `unexpected dependency read: ${name}`);
    return sources[name];
  },
});

test('CI rejects the bin sweep and acceptance controller filesystem fixture patterns', () => {
  for (const name of ['bin-sweep', 'acceptance-controller']) {
    assert.match(check({[`src/${name}.test.cjs`]: "const fs = require('node:fs'); fs.mkdtempSync('fixture');"})[0],
      /imports node:fs/);
  }
});

test('CI rejects real IO in workflow tests and transitive fixture helpers', () => {
  assert.match(check({'.github/tests/example.test.mjs': "import {readFileSync} from 'node:fs';"})[0], /imports node:fs/);
  for (const dependency of ['fs/promises', 'node:child_process', 'node:http', 'node:https', 'node:net']) {
    const violations = check({
      'src/example.test.cjs': "require('../test/fixture.cjs'); require('../test/fixture.cjs');",
      'test/fixture.cjs': `require('${dependency}'); require('./fixture.cjs');`,
    });
    assert.equal(violations.length, 1);
    assert.ok(violations[0].includes(dependency));
  }
});

test('mocked units and pure data helpers remain selected without reading production dependencies', () => {
  assert.deepEqual(check({
    'src/example.test.cjs': "require('./production.cjs'); require('../test/data.cjs');",
    'test/data.cjs': "module.exports = {source: 'src/net/mod.rs'};",
  }), []);
  assert.deepEqual(check({}), []);
});

test('the runner checks both actual CI globs and keeps integration specs out', () => {
  const reports = [], reads = [];
  const fixtures = {
    'src': ['bin-sweep.int.spec.cjs', 'acceptance-controller.int.spec.cjs', 'unit.test.cjs'],
    '.github/tests': ['contract.int.spec.mjs', 'unit.test.mjs'],
  };
  let source = 'module.exports = {};';
  const options = {root, report: message => reports.push(message), fs: {
    readdirSync: directory => fixtures[path.relative(root, directory)],
    readFileSync: filename => {reads.push(path.relative(root, filename)); return source;},
  }};
  assert.equal(boundary.main(options), 0);
  assert.deepEqual(reads, ['src/unit.test.cjs', '.github/tests/unit.test.mjs']);
  assert.deepEqual(reports, []);
  source = "require('node:fs');";
  assert.equal(boundary.main(options), 1);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /src\/unit.test.cjs imports node:fs/);
  assert.match(reports[0], /\.github\/tests\/unit.test.mjs imports node:fs/);
});
