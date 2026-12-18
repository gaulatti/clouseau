import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {existsSync, readFileSync} from 'node:fs';

const script = path.resolve(import.meta.dirname, '../../scripts/verify-coverage');
const action = path.resolve(import.meta.dirname, '../../action.yml');
const sourceTests = path.resolve(import.meta.dirname, '../../src');

test('the native unit coverage runner does not require Python or coverage.py', () => {
  const actual = readFileSync(script, 'utf8');
  assert.doesNotMatch(actual, /python3 -m coverage|requirements-test\.txt/);
  assert.match(actual, /src\/\*\.test\.cjs/);
});

test('CI does not install coverage.py or invoke the retained integration fixtures', () => {
  const workflowPath = path.resolve(import.meta.dirname, '../../.github/workflows/ci.yml');
  const integrationPath = path.resolve(import.meta.dirname, 'coverage-gate.int.spec.cjs');
  const workflow = readFileSync(workflowPath, 'utf8');
  const actionContents = readFileSync(action, 'utf8');
  assert.doesNotMatch(workflow, /setup-python|requirements-test\.txt|test\/integration/);
  assert.match(readFileSync(integrationPath, 'utf8'), /Comitted coverage\.py reports|coverage\.py reports/);
  assert.match(readFileSync(script, 'utf8'), /src\/\*\.test\.cjs/);
  for (const source of ['config.test.cjs', 'coverage-changed.test.cjs', 'istanbul-empty-map.test.cjs']) {
    assert.equal(existsSync(path.join(sourceTests, source)), false, `${source} must stay outside CI's src/*.test.cjs selector`);
  }
  for (const integration of ['config.int.spec.cjs', 'coverage-changed.int.spec.cjs', 'istanbul-empty-map.int.spec.cjs']) {
    assert.ok(existsSync(path.resolve(import.meta.dirname, integration)), `${integration} remains in the integration tree`);
  }
  assert.doesNotMatch(readFileSync(script, 'utf8'), /test\/integration/);
  assert.match(actionContents, /node --test src\/\*\.test\.cjs/);
  assert.doesNotMatch(actionContents, /test\/integration/);
  for (const [source, integration] of [
    ['coverage-declared.test.cjs', 'coverage-declared.int.spec.cjs'],
    ['coverage-gooutcomes.test.cjs', 'coverage-gooutcomes.int.spec.cjs'],
    ['local-cli-review-history.test.cjs', 'local-cli-review-history.int.spec.cjs'],
    ['coverage-lcov-suffixes.test.cjs', 'coverage-lcov-suffixes.int.spec.cjs'],
    ['central-version.test.cjs', 'central-version.int.spec.cjs'],
  ]) {
    assert.equal(existsSync(path.join(sourceTests, source)), false, `${source} must stay outside CI's src/*.test.cjs selector`);
    assert.ok(existsSync(path.resolve(import.meta.dirname, integration)), `${integration} remains in the integration tree`);
  }
  assert.match(readFileSync(path.join(sourceTests, 'temp-dirs.test.cjs'), 'utf8'), /memoryFs/);
  assert.ok(existsSync(path.resolve(import.meta.dirname, 'temp-dirs.int.spec.cjs')));
  for (const fixture of ['coverage-gate.int.spec.cjs', 'coverage-lcov.int.spec.cjs', 'coverage-cobertura.int.spec.cjs']) {
    assert.ok(readFileSync(path.resolve(import.meta.dirname, fixture), 'utf8').length > 0, fixture);
  }
});

test('filesystem and git fixtures are excluded from both CI test globs', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  assert.equal(existsSync(path.join(root, 'src/file-segments.test.cjs')), false);
  assert.ok(existsSync(path.join(root, 'test/integration/file-segments.int.spec.cjs')));
  assert.equal(existsSync(path.join(root, '.github/tests/coverage-plan.test.mjs')), false);
  assert.ok(existsSync(path.join(root, '.github/tests/coverage-plan.int.spec.mjs')));
  assert.match(readFileSync(path.join(root, '.github/tests/package.json'), 'utf8'), /node --test \*\.test\.mjs/);
});

test('filesystem-backed CLI fixtures and coverage contract steps remain outside CI', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  for (const name of ['local-cli', 'pr-refresh-repin']) {
    assert.equal(existsSync(path.join(root, `src/${name}.test.cjs`)), false);
    assert.ok(existsSync(path.join(root, `src/${name}.int.spec.cjs`)));
  }
  const workflow = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.doesNotMatch(workflow, /Build coverage contract fixtures|coverage-config: work\/multi-full\.json/);
  assert.match(readFileSync(path.join(import.meta.dirname, 'coverage-contract-workflow.yml'), 'utf8'), /Build coverage contract fixtures/);
});
