'use strict';
// A reviewer's source request in `clouseau review` that would take the evidence past its budget: the source that does not fit
// is omitted with the hosted review's reason (acceptance-sources.cjs admitWithinBudget), and the review continues. Before,
// the whole local review failed with "Complete review evidence exceeds the source budget".
const {test} = require('node:test');
