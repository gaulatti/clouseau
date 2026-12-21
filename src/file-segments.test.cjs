'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {patchOf} = require('./acceptance.cjs');
const {MARGIN, SegmentError, escaped, chunks, piecesOf, segmentCosts, segmentView} = require('./file-segments.cjs');

const HEAD = 'a'.repeat(40), BASE = 'b'.repeat(40);
const source = (name, content, ref) => ({path: name, ref, authority: 'untrusted', kind: 'source', content});
const numbered = (count, prefix = 'line') => Array.from({length: count}, (_, index) => `${prefix} ${index + 1}`);

// A snapshot with one changed file, its sources and its patch.
function changeOf({name = 'a.txt', base = null, head = null, patch, status, stored}) {
  const sources = {};
  const file = {path: name, status: status ?? (base === null ? 'added' : head === null ? 'removed' : 'modified'), patch: stored ?? patch};
  if (base !== null) {sources.base = source(name, base, BASE); file.base_source = 'base';}
  if (head !== null) {sources.head = source(name, head, HEAD); file.head_source = 'head';}
  return {snapshot: {sources, files: [file], paths: [name]}, file};
}

const rowsOf = patch => patch.split('\n').filter(line => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line));

// Every changed row of the patch is in exactly one segment, in order, and every cited line is in its window.
function assertCovers({snapshot, file}, limit) {
  const count = segmentCosts(snapshot, file, limit).length;
  const original = rowsOf(patchOf(snapshot, file));
  const seen = [];
  for (let index = 0; index < count; index++) {
    const view = segmentView(snapshot, file, index, limit);
    const text = patchOf({sources: {...snapshot.sources, ...view.sources}}, view.file);
    seen.push(...rowsOf(text));
    assert.equal(view.file.segment.index, index); assert.equal(view.file.segment.count, count);
    for (const [id, window] of Object.entries(view.sources)) {
      const whole = snapshot.sources[window.segment.source].content.split('\n');
      const lines = window.content.split('\n');
      // Segment line k is combined line start_line + k - 1, as a whole line or, for a cut long line, a piece of it.
      lines.forEach((line, k) => {
        const original = whole[window.segment.start_line - 1 + k];
        assert.ok(original !== undefined && (k === 0 || k === lines.length - 1 ? original.includes(line) : original === line), `${id} line ${k + 1}`);
      });
      assert.equal(window.segment.index, index);
    }
  }
  // Pieces of one long line are one line again when the rows are read back as text.
  assert.equal(seen.map(row => row.slice(1)).join(''), original.map(row => row.slice(1)).join(''));
  return count;
}

test('chunks cut text by escaped size, never splitting a surrogate pair, and reassemble exactly', () => {
  assert.deepEqual(chunks('short', 64), ['short']);
  const text = 'x'.repeat(1000);
  const pieces = chunks(text, 100);
  assert.equal(pieces.length, 10);
  assert.equal(pieces.join(''), text);
  // Escape-dense text (a quote costs two) is cut by what it stores as, not by its length.
  const dense = '"'.repeat(300);
  const cut = chunks(dense, 100);
  assert.ok(cut.every(piece => escaped(piece) <= 100) && cut.length >= 6);
  assert.equal(cut.join(''), dense);
  // A control character costs six; a pair that straddles a cut stays together.
  assert.ok(chunks('\u0000'.repeat(40), 64).every(piece => escaped(piece) <= 64));
  const pairs = '😀'.repeat(100);
  const halves = chunks(pairs, 65);
  assert.equal(halves.join(''), pairs);
  assert.ok(halves.every(piece => !/^[\uDC00-\uDFFF]/.test(piece) && !/[\uD800-\uDBFF]$/.test(piece)));
  // A cut that would land inside a pair (the lone half is cheap enough to fit) moves one character back.
  const straddle = `${'x'.repeat(31)}${'😀'.repeat(20)}`;
  assert.equal(chunks(straddle, 64).join(''), straddle);
  assert.ok(chunks(straddle, 64).every(piece => !/[\uD800-\uDBFF]$/.test(piece)));
  // The smallest piece still progresses when every character is escaped.
  assert.equal(chunks('\u0001'.repeat(30), 6).join(''), '\u0001'.repeat(30));
  assert.equal(escaped('a"b\n'), 6);
});

test('pieces keep the line structure, cut a long line, and price windows', () => {
  const pieces = piecesOf('ab\ncdefghij\n', 4);
  assert.deepEqual(pieces.texts, ['ab', 'cdef', 'ghij', '']);
  assert.deepEqual(pieces.lines, [1, 2, 2, 3]);
  assert.deepEqual(pieces.first, [0, 1, 3]);
  assert.deepEqual(pieces.prefix, [0, 4, 8, 14, 14]);
  assert.equal(piecesOf('', 64).texts.length, 1);
});

test('a patch with no hunks (a rename without edits) still gets a window to cite', () => {
  const text = numbered(40).join('\n') + '\n';
  const patch = 'diff --git a/old.txt b/a.txt\nsimilarity index 100%\nrename from old.txt\nrename to a.txt\n';
  const change = changeOf({base: text, head: text, patch, status: 'renamed'});
  const view = segmentView(change.snapshot, change.file, 0, 100000);
  assert.equal(segmentCosts(change.snapshot, change.file, 100000).length, 1);
  assert.equal(view.file.patch, patch);
  assert.equal(view.sources['head#s0'].segment.start_line, 1);
  assert.ok(view.sources['head#s0'].content.startsWith('line 1\n'));
  assert.ok(view.sources['base#s0']);
  // An empty file added has no rows and no window to cut.
  const empty = changeOf({head: '', patch: 'diff --git a/a.txt b/a.txt\nnew file mode 100644\nindex 0000000..e69de29\n'});
  const none = segmentView(empty.snapshot, empty.file, 0, 100000);
  assert.equal(none.file.patch_body, undefined);
  assert.equal(none.sources['head#s0'].content, '');
});
