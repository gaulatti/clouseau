'use strict';
// Unit tests of how one compatibility declaration is read (compat-declarations.cjs `parseDeclaration`): pure text in, a value or
// a named refusal out, so nothing is read from disk. The whole-tree judgment against real declaration files is exercised by
// pr-refresh-repin.int.spec.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parseDeclaration, declarationId, renderDeclaration} = require('./compat-declarations.cjs');

const SHA = 'a'.repeat(64);
const named = (decision, changes) => `${declarationId(decision, changes)}.json`;

test('a declaration names changed files by content, and a deleted file by mode 0 with no content digest', () => {
  const changes = [{path: 'src/a.cjs', mode: 0, sha256: null}, {path: 'src/b.cjs', mode: 0o100, sha256: SHA}];
  const name = named('compatible', changes);
  assert.deepEqual(parseDeclaration(name, renderDeclaration('compatible', changes)), {name, decision: 'compatible', changes});
});

test('a declaration that is not JSON, malformed, unsorted or misnamed is refused with its reason', () => {
  const refuses = (changes, pattern, decision = 'compatible', name = named(decision, changes)) =>
    assert.throws(() => parseDeclaration(name, renderDeclaration(decision, changes)), pattern);
  assert.throws(() => parseDeclaration('x.json', '{not json'), /^Error: is not JSON$/);
  // Only a deleted file (mode 0) may omit its content digest.
  refuses([{path: 'src/a.cjs', mode: 0o100, sha256: null}], /^Error: is malformed$/);
  refuses([{path: 'src/a.cjs', mode: 0o100, sha256: 'not-a-digest'}], /^Error: is malformed$/);
  // Paths are strictly ascending: out of order or repeated is malformed.
  refuses([{path: 'src/b.cjs', mode: 0, sha256: null}, {path: 'src/a.cjs', mode: 0, sha256: null}], /^Error: is malformed$/);
  refuses([{path: 'src/a.cjs', mode: 0, sha256: null}, {path: 'src/a.cjs', mode: 0, sha256: SHA}], /^Error: is malformed$/);
  refuses([], /^Error: is malformed$/);
  refuses([{path: 'src/a.cjs', mode: 0, sha256: null}], /^Error: is malformed$/, 'unknown');
  refuses([{path: 'src/a.cjs', mode: 0, sha256: null}], /^Error: is not named by the digest of its own content$/, 'compatible', 'other.json');
});
