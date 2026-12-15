'use strict';

const fs = require('node:fs');
const path = require('node:path');

function validateConfig(config) {
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  const strings = value => Array.isArray(value) && value.length > 0 && value.every(nonempty) && new Set(value).size === value.length;
  const relative = value => nonempty(value) && !path.isAbsolute(value) &&
    !value.split(/[\\/]/).includes('..') && !value.includes('\\');
  const workflow = value => relative(value) && /^[a-zA-Z0-9_.-]+\.ya?ml$/.test(value);
  if (!config || ![1, 2].includes(config.version) || !nonempty(config.base_branch) ||
      !workflow(config.workflow) || !nonempty(config.verification?.job) ||
      !strings(config.verification?.steps) ||
      // Coverage is the repository's own rule: a coverage step is not required here. See coverage-changed.cjs prMode.
      !(config.promotion === undefined || (config.promotion !== null && typeof config.promotion === 'object' &&
        !Array.isArray(config.promotion) && Object.keys(config.promotion).sort().join(',') === 'job,steps,workflow' &&
        workflow(config.promotion.workflow) && nonempty(config.promotion.job) && strings(config.promotion.steps))) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(config.manual_reviewer || '') ||
      !relative(config.repository_policy) || !relative(config.readme) ||
      !Array.isArray(config.sensitive_paths) || !config.sensitive_paths.every(relative) ||
      !(config.deployment === null || (workflow(config.deployment?.workflow) &&
        strings(config.deployment?.paths) && config.deployment.paths.every(relative)))) {
    throw new Error('Invalid Clouseau configuration; see examples/colombo.json');
  }
  const grace = config.verification_queue_grace_seconds;
  if (grace !== undefined && !(Number.isInteger(grace) && grace >= 0 && grace <= require('./verification-wait.cjs').MAX_QUEUE_GRACE_SECONDS)) {
    throw new Error('Invalid verification queue grace; use whole seconds from 0 to 3600');
  }
  if (config.version === 2) {
    const review = config.acceptance;
    if (!review || !['deepseek-flash', 'deepseek-v4-pro'].includes(review.examiner) ||
        !['deepseek-flash', 'deepseek-v4-pro'].includes(review.challenger) ||
        !['deepseek', 'typesafe', 'routed'].includes(review.grader) || review.grading_model !== 'deepseek-flash' ||
        review.repair_attempts !== 2 || Object.keys(review).filter(name => name !== 'chunked_hosted').sort().join(',') !==
          ['challenger', 'examiner', 'grader', 'grading_model', 'repair_attempts'].join(',')) {
      throw new Error('Invalid Clouseau acceptance configuration; explicit qualified roles and two bounded repair attempts are required');
    }
    if (review.chunked_hosted !== undefined) {
      const hosted = require('./hosted-chunked.cjs');
      const message = hosted.problem(review.chunked_hosted);
      if (message) throw new Error(`Invalid hosted chunked review configuration: ${message}`);
      if (review.chunked_hosted.enabled && review.grader !== 'deepseek') {
        throw new Error('Hosted chunked review grades with the deepseek grader only; set acceptance.grader to deepseek or disable chunked_hosted');
      }
    }
  }
  if (config.managed_agents !== undefined) require('./managed-agents.cjs').validate(config.managed_agents);
  if (config.exact_revert !== undefined) {
    require('./exact-revert.cjs').validate(config.exact_revert);
    if (config.version !== 2) throw new Error('Exact revert acceptance requires acceptance protocol version two');
  }
  if (config.coverage !== undefined) require('./coverage-changed.cjs').validateMode(config.coverage);
  if (config.local_review !== undefined) {
    require('./local-receipt.cjs').validateTrust(config.local_review);
    if (config.version !== 2) throw new Error('Local receipt integration requires acceptance protocol version two');
  }
  // Opt-in, protected: whether the CI AI review of a pull request without a usable receipt starts by itself ("automatic", the
  // default) or only on a maintainer's `/hosted-review <head sha>` ("manual"; acceptance-controller.cjs).
  if (config.hosted_review !== undefined && (config.version !== 2 || !['automatic', 'manual'].includes(config.hosted_review))) {
    throw new Error('Invalid Clouseau hosted review mode; protocol version two requires automatic or manual');
  }
  if (config.merge_mode !== undefined &&
      (config.version !== 2 || !['automatic', 'manual'].includes(config.merge_mode))) {
    throw new Error('Invalid Clouseau merge mode; protocol version two requires automatic or manual');
  }
  return structuredClone(config);
}

function loadConfig(filename) {
  if (!filename) throw new Error('A trusted repository configuration path is required');
  return validateConfig(JSON.parse(fs.readFileSync(filename, 'utf8')));
}

module.exports = {validateConfig, loadConfig};
