'use strict';
// `clouseau review` with and without the base's `"review_history": "pull_request"` (docs/review-history.md), end
// to end through runReview: the signed prior history, the local history written after the
// review, what is said on stderr, and every gh call.
const {test} = require('node:test');
const {git} = require('./local-git.cjs');
