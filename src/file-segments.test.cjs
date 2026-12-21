'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {SegmentError, chunks, escaped, piecesOf, segmentCosts, segmentView} = require('./file-segments.cjs');
const {assertCovers, changeOf, numbered} = require('../test/segment-fixture.cjs');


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

test('a change deep in a long file is framed by the lines before and after it, within the margin and the window room', () => {
  const base = numbered(400).join('\n') + '\n';
  const head = numbered(400).map((line, index) => (index === 199 ? 'changed 200' : line)).join('\n') + '\n';
  const patch = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -198,5 +198,5 @@\n line 198\n line 199\n-line 200\n+changed 200\n line 201\n line 202\n';
  const change = changeOf({base, head, patch});
  for (const limit of [2000, 5000, 20000]) assert.ok(assertCovers(change, limit) >= 1);
});

test('a pure addition frames the line before it, a file added whole is compact, and an unknown segment is refused', () => {
  const base = numbered(5).join('\n') + '\n';
  const head = ['line 1', 'line 2', 'inserted', 'line 3', 'line 4', 'line 5'].join('\n') + '\n';
  const insertion = changeOf({base, head, patch: 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -2,0 +3,1 @@\n+inserted\n'});
  assert.ok(assertCovers(insertion, 100000) >= 1);
  assert.throws(() => segmentView(insertion.snapshot, insertion.file, 99, 100000), error => error instanceof SegmentError && error.code === 'segment_unknown');
  const long = 'x'.repeat(400);
  const added = changeOf({head: ['short 1', long, 'short 2'].join('\n') + '\n',
    patch: `diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,3 @@\n+short 1\n+${long}\n+short 2\n`});
  assert.ok(assertCovers(added, 100000) >= 1);
  // Cut pieces of the long line are not whole lines, so the fixture's whole-line check does not apply; every piece still builds.
  const count = segmentCosts(added.snapshot, added.file, 200).length;
  assert.ok(count > 1);
  for (let index = 0; index < count; index++) assert.ok(segmentView(added.snapshot, added.file, index, 200).file.segment.count === count);
});

test('a change too large for one segment is cut between rows, and a no-newline marker stays with the row it ends', () => {
  const base = numbered(60).join('\n') + '\n';
  const head = numbered(60, 'changed').join('\n') + '\n';
  const rows = numbered(60).map((line, index) => `-${line}\n+${numbered(60, 'changed')[index]}\n`).join('');
  const patch = `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,60 +1,60 @@\n${rows}\\ No newline at end of file\n`;
  const change = changeOf({base, head, patch});
  assert.ok(assertCovers(change, 600) > 1);
});

// Hand-written patches, so the segment rules run without git. The integration spec runs the same rules on real `git diff`s.
test('a patch that names a line outside its source, or a row that is not a diff row, is an integrity error', () => {
  const text = numbered(5).join('\n') + '\n';
  const bad = patch => {
    const change = changeOf({base: text, head: text, patch});
    assert.throws(() => segmentCosts(change.snapshot, change.file, 1000), error => error instanceof SegmentError && error.code === 'segment_inconsistent');
  };
  bad('@@ -50,1 +50,1 @@\n-line 50\n+changed\n');
  bad('@@ -1,1 +1,1 @@\n-line 1\n+changed\nxbad\n');
});

test('blank context rows, a no-newline marker and a hunk that only removes lines keep their rows and windows', () => {
  const base = numbered(6).join('\n') + '\n';
  const head = 'line 1\n\nline 3\n';
  const patch = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,2 @@\n line 1\n\n-line 3\n\\ No newline at end of file\n@@ -6,1 +5,0 @@\n-line 6\n';
  const change = changeOf({base, head, patch});
  assert.ok(assertCovers(change, 100000) >= 1);
  assert.ok(segmentView(change.snapshot, change.file, 0, 100000).file.patch.includes('\\ No newline at end of file'));
});

test('a file removed whole is segmented on its base, with no head window to cite', () => {
  const text = numbered(3).join('\n') + '\n';
  const removed = changeOf({base: text, patch: 'diff --git a/a.txt b/a.txt\ndeleted file mode 100644\n--- a/a.txt\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-line 1\n-line 2\n-line 3\n'});
  assert.equal(segmentCosts(removed.snapshot, removed.file, 100000).length, 1);
  assert.ok(segmentView(removed.snapshot, removed.file, 0, 100000).sources['base#s0']);
});
