'use strict';

const {safePath} = require('./acceptance-sources.cjs');
const {packageDirectory, validPartShape} = require('./coverage-util.cjs');

// The top-level fields every `.clouseau-local.json` carries, and the optional ones it documents (docs/local-review.md).
// Version 2 accepts exactly these, and every reader of the file checks its top-level keys against V2_LOCAL_KEYS (this list;
// never a copy). readLocalConfig validates the value of each optional field.
const REQUIRED_LOCAL_KEYS = Object.freeze(['version', 'base_branch', 'readme', 'repository_policy', 'verification', 'coverage']);
const OPTIONAL_LOCAL_KEYS = Object.freeze(['review_reuse', 'review_history', 'timeout_seconds']);
const V2_LOCAL_KEYS = Object.freeze([...REQUIRED_LOCAL_KEYS, ...OPTIONAL_LOCAL_KEYS]);

const packageDirectoryValid = part => {try {return Boolean(packageDirectory(part));} catch {return false;}};

function coverageParts(config, {allowUnsupported = false} = {}) {
  const fail = () => {throw new Error('Invalid local-only Clouseau coverage configuration');};
  if (!config || ![1, 2].includes(config.version)) fail();
  if (config.version === 2 && Object.keys(config).some(key => !V2_LOCAL_KEYS.includes(key))) fail();
  const parts = config.version === 1 ? [config.coverage] : config.coverage;
  if (!Array.isArray(parts) || !parts.length || parts.length > 32) fail();
  const reports = new Set();
  const roots = [];
  for (const part of parts) {
    if (!part || !(allowUnsupported ? typeof part.format === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(part.format) :
        (config.version === 1 ? ['llvm', 'istanbul', 'coveragepy', 'go'] : ['istanbul', 'coveragepy', 'go', 'gooutcomes', 'lcov', 'cobertura']).includes(part.format)) ||
      !safePath(part.report) || !(part.source_directory === '.' || safePath(part.source_directory))) fail();
    if (config.version === 2 && (!validPartShape(part) || !packageDirectoryValid(part))) fail();
    if (reports.has(part.report) || roots.some(root => root === '.' || part.source_directory === '.' || part.source_directory === root ||
      part.source_directory.startsWith(root + '/') || root.startsWith(part.source_directory + '/'))) fail();
    reports.add(part.report);
    roots.push(part.source_directory);
  }
  return parts;
}

// A verification command that declares no timeout gets the default; no declaration may exceed the ceiling.
const DEFAULT_TIMEOUT_SECONDS = 300;
const MAX_TIMEOUT_SECONDS = 3600;

module.exports = {coverageParts, DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS, REQUIRED_LOCAL_KEYS, OPTIONAL_LOCAL_KEYS, V2_LOCAL_KEYS};
