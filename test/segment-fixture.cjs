'use strict';
// Fixtures shared by the file-segment tests: the CI unit file src/file-segments.test.cjs and the integration spec
// src/file-segments.int.spec.cjs, which builds its segments from real git diffs.
const assert = require('node:assert/strict');
const {patchOf} = require('../src/acceptance.cjs');
const {segmentCosts, segmentView} = require('../src/file-segments.cjs');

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

module.exports = {changeOf, numbered, rowsOf, assertCovers};
