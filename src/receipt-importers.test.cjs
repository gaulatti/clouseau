'use strict';

// Unit test of the import-form functions (src/acceptance.cjs importsOf/specifiersOf) with every dependency mocked. Those
// functions are pure string and path logic with no collaborator. The mock makes every filesystem read throw for the whole
// test, so the test fails if the recognition ever starts reading a repository file. The filesystem-backed discovery tests
// stay in receipt-importers.int.spec.cjs, which no CI unit-test command runs.

const {test, mock, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {importsOf, specifiersOf} = require('./acceptance.cjs');

// Any read of a file or directory is a dependency this unit does not have: it must not happen.
function forbidIo() {
  const refused = name => () => {throw new Error(`unit under test must not touch the filesystem (${name})`);};
  mock.method(fs, 'readFileSync', refused('readFileSync'));
  mock.method(fs, 'readdirSync', refused('readdirSync'));
  mock.method(fs, 'existsSync', refused('existsSync'));
}

afterEach(() => mock.restoreAll());

test('import-form recognition reads no file: the module under test is pure', () => {
  forbidIo();
  assert.deepEqual(specifiersOf("import a from './a';\nconst b = require('./b');"), ['./a', './b']);
  assert.deepEqual(importsOf('src/x.ts', "export {y} from './y';"), ['./y']);
  assert.deepEqual(importsOf('pkg/t.py', 'import a'), ['a']);
  assert.equal(fs.readFileSync.mock.callCount(), 0, 'no file read was attempted and refused');
});

test('a declaration with several bindings yields every required specifier once', () => {
  const content = "const a = require('./a'), b = require('./b'), c = require('./a');\nlet d = require('./d');";
  assert.deepEqual(specifiersOf(content).sort(), ['./a', './b', './d']);
});

test('dynamic and awaited imports, re-exports and side-effect imports are all import forms', () => {
  const content = "const m = await import('./m');\nexport {x} from './re';\nimport './effect';\nexport * from './all';";
  assert.deepEqual(specifiersOf(content).sort(), ['./all', './effect', './m', './re'].sort());
});

test('comments and a call that is not a declaration or statement import are not imports', () => {
  const content = "/* require('./block') */\n// import './line';\nfoo(require('./call-only'));";
  assert.deepEqual(specifiersOf(content), []);
});

test('importsOf dispatches on the file name: Python by its own rule, JavaScript and TypeScript by specifiers', () => {
  forbidIo();
  assert.deepEqual(importsOf('tests/test_a.py', 'import a'), ['a']);
  assert.deepEqual(importsOf('src/a.ts', "import x from './x';"), ['./x']);
  assert.deepEqual(importsOf('src/a.mjs', "import './m';"), ['./m']);
  assert.deepEqual(importsOf('src/a.cjs', "const y = require('./y');"), ['./y']);
});
