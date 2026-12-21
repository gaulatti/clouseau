'use strict';

// An empty file is a normal change: a Python package marker (`__init__.py`) is added empty in almost every
// repository. GitHub reports no `patch` for it, `git diff` prints a header without hunks, and it holds no line a
// reviewer could cite. These tests follow that file from the hosted collector and the local collector through the
// review template, validation, partition, unit views and seams to the check of a signed receipt.

const {test} = require('node:test');

const assert = require('node:assert/strict');
const path = require('node:path');
const {git} = require('./local-git.cjs');
const {template} = require('./acceptance-review.cjs');
const {hostedForm, verifyPatches, ReceiptPatchMismatch} = require('./receipt-patch.cjs');
const {partition} = require('./review-partition.cjs');
const {createPolicy} = require('./policy.cjs');
const {scopeReason} = createPolicy(require('../test/fixtures/config.json'));
const EMPTY_BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

// ---------------------------------------------------------------------------------------------------------------
// Receipt: a signed local snapshot against the hosted file list.

const header = status => `diff --git a/pkg/__init__.py b/pkg/__init__.py\n${status}\n`;

test('a header-only git diff of an empty file equals GitHub reporting no patch', () => {
  const live = {filename: 'pkg/__init__.py', status: 'added'};
  assert.equal(hostedForm(header('new file mode 100644\nindex 0000000..e69de29'), live), '');
  assert.equal(hostedForm(header('deleted file mode 100644\nindex e69de29..0000000'), {...live, status: 'removed'}), '');
  const sources = {'h': {content: ''}, 'b': {content: ''}};
  const snapshot = {sources, files: [{path: 'pkg/__init__.py', status: 'added', head_source: 'h',
    patch: header('new file mode 100644\nindex 0000000..e69de29')}]};
  verifyPatches({snapshot, files: [{filename: 'pkg/__init__.py', status: 'added'}]});
  verifyPatches({snapshot, files: [{filename: 'pkg/__init__.py', status: 'added', patch: ''}]});
  const mismatch = files => assert.throws(() => verifyPatches({snapshot, files}), error => error instanceof ReceiptPatchMismatch);
  mismatch([{filename: 'pkg/__init__.py', status: 'added', patch: '@@ -0,0 +1 @@\n+import os'}]);
  const incomplete = (shot, files) => assert.throws(() => verifyPatches({snapshot: shot, files}), /Changed-file evidence is incomplete/);
  incomplete(snapshot, [{filename: 'pkg/__init__.py', status: 'modified'}]);
  incomplete({...snapshot, sources: {h: {content: 'x = 1\n'}}}, [{filename: 'pkg/__init__.py', status: 'added'}]);
  incomplete({files: snapshot.files}, [{filename: 'pkg/__init__.py', status: 'added'}]);
  incomplete({sources, files: [{...snapshot.files[0], head_source: undefined}]}, [{filename: 'pkg/__init__.py', status: 'added'}]);
  incomplete({sources, files: [{...snapshot.files[0], patch: header('new file mode 100644\nindex 0000000..e69de29').concat('Binary files differ\n')}]},
    [{filename: 'pkg/__init__.py', status: 'added'}]);
});

test('a pure rename and a removal of an empty file verify without a hosted patch, and a changed rename does not', () => {
  const rename = 'diff --git a/pkg/old.py b/pkg/new.py\nsimilarity index 100%\nrename from pkg/old.py\nrename to pkg/new.py\n';
  const snapshot = (baseText, headText) => ({sources: {b: {content: baseText}, h: {content: headText}},
    files: [{path: 'pkg/new.py', status: 'renamed', base_source: 'b', head_source: 'h', patch: rename}]});
  const live = [{filename: 'pkg/new.py', previous_filename: 'pkg/old.py', status: 'renamed'}];
  verifyPatches({snapshot: snapshot('', ''), files: live});
  verifyPatches({snapshot: snapshot('x = 1\n', 'x = 1\n'), files: live});
  assert.throws(() => verifyPatches({snapshot: snapshot('x = 1\n', 'x = 2\n'), files: live}), /Changed-file evidence is incomplete/);
  const removal = {sources: {b: {content: ''}}, files: [{path: 'pkg/gone.py', status: 'removed', base_source: 'b',
    patch: 'diff --git a/pkg/gone.py b/pkg/gone.py\ndeleted file mode 100644\nindex e69de29..0000000\n'}]};
  verifyPatches({snapshot: removal, files: [{filename: 'pkg/gone.py', status: 'removed'}]});
  assert.throws(() => verifyPatches({snapshot: {...removal, sources: {b: {content: 'x'}}}, files: [{filename: 'pkg/gone.py', status: 'removed'}]}),
    /Changed-file evidence is incomplete/);
});

// ---------------------------------------------------------------------------------------------------------------
// Legacy assessment scope check.

test('the assessment scope check accepts an added empty file by its empty blob and still holds an unexplained missing patch', () => {
  const pr = {changed_files: 2};
  const sized = {filename: 'a.py', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b'};
  assert.equal(scopeReason([{filename: 'pkg/__init__.py', status: 'added', sha: EMPTY_BLOB, changes: 0}, sized], pr), null);
  for (const empty of [{filename: 'x.py', status: 'added'}, {filename: 'x.py', status: 'added', sha: EMPTY_BLOB, changes: 1},
    {filename: 'x.py', status: 'modified', sha: EMPTY_BLOB}, {filename: 'x.py', status: 'added', sha: 'f'.repeat(40)}]) {
    assert.equal(scopeReason([empty, sized], pr), 'Incomplete patch or unsupported file change');
  }
});
