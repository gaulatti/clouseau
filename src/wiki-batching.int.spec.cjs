'use strict';
// The coverage gate (scripts/verify-coverage) runs src/*.test.cjs only. The size-batching unit tests live in
// test/wiki-batching.spec.cjs, the focused check of gaulatti/clouseau#284; loading them here runs the same tests, with
// the same mocked model and no network, under the gate, so every batching line and branch of src/wiki.cjs is covered.
require('../test/wiki-batching.spec.cjs');
