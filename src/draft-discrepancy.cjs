'use strict';

// A role's later draft that disagrees with its own earlier one is a discrepancy between two well-formed answers, not a
// malformed answer: a concern restated with a different cause, path or obligation, a concern silently dropped, or a reopening
// of a finding that was never closed. The local review asks again once, naming each discrepancy and quoting the earlier text.
// If it persists, the earlier concern is carried forward verbatim (as the hosted review does), the reopening of a finding
// that was never closed is dropped, and that role's review is held as review_incomplete with each discrepancy named in the
// record. Either way the review ends in a decision. A genuinely malformed answer is still rejected (issue #274).

const {validateFacts} = require('./acceptance.cjs');
const {unsettled, carryForward, validationSnapshot, validateInspection} = require('./acceptance-review.cjs');

const CLOSED = ['corrected', 'dismissed'];
const MAX_QUOTE = 1000;
const MAX_NAMED = 4000;
const quoted = value => JSON.stringify(String(value).slice(0, MAX_QUOTE));

function discrepancies(report, snapshot, drafts) {
  // A register that is not an array is malformed, not a discrepancy: validation rejects it as such.
  if (!Array.isArray(report.resolutions) || !Array.isArray(report.reopenings ?? [])) return [];
  const found = unsettled(report, drafts).map(({finding, retained, field}) => field ?
    {kind: 'restated', id: finding.id, field, earlier: finding[field], later: retained[field]} :
    {kind: 'dropped', id: finding.id, earlier: finding.cause});
  const known = validationSnapshot(snapshot, drafts).prior_findings;
  for (const item of report.reopenings ?? []) {
    const named = known.filter(old => old.id === item?.id);
    // An identifier no earlier finding carries is invented, and stays a validation failure.
    if (named.length && !named.some(old => CLOSED.includes(old.state))) {
      found.push({kind: 'reopening', id: item.id, state: named.find(old => old.state)?.state ?? 'open'});
    }
  }
  return found;
}

function describe(item) {
  if (item.kind === 'restated') {
    return `finding ${quoted(item.id)} restated with a different ${item.field} than the earlier draft ` +
      `(earlier: ${quoted(item.earlier)}; later: ${quoted(item.later)})`;
  }
  if (item.kind === 'dropped') {
    return `finding ${quoted(item.id)} from the earlier draft neither retained nor resolved (earlier cause: ${quoted(item.earlier)})`;
  }
  return `reopening of finding ${quoted(item.id)}, whose recorded state is ${item.state}; only a corrected or dismissed finding reopens`;
}

// Validates a materialized report against its role's earlier drafts and returns the discrepancies it carries. The report
// is settled in place: an invalid reopening is dropped and an unsettled earlier concern is carried forward verbatim, so what
// is returned always passes `validateInspection`. Anything else wrong with the answer throws as before.
function settle(report, snapshot, drafts) {
  const found = discrepancies(report, snapshot, drafts);
  if (found.length) {
    const reopened = new Set(found.filter(item => item.kind === 'reopening').map(item => item.id));
    if (reopened.size) report.reopenings = report.reopenings.filter(item => !reopened.has(item?.id));
    // The answer as given, apart from the discrepancy, must be well formed: a restatement is validated before it is replaced.
    validateFacts(report, validationSnapshot(snapshot, drafts));
    carryForward(report, drafts);
  }
  validateInspection(report, snapshot, drafts);
  return found;
}

// The single re-ask: the discrepancies are named, each with the earlier draft's own text.
function reask(found) {
  return 'Your previous answer disagreed with your own earlier draft and was not accepted. Answer again with these discrepancies settled: ' +
    'retain each earlier concern with its identifier, cause, path and obligation verbatim, or add a resolutions entry citing ' +
    'current-source counterevidence; reopen only a corrected or dismissed finding and state any other concern as a finding. ' +
    `Discrepancies: ${JSON.stringify(found.map(describe))}\n`;
}

// A role whose discrepancy persisted after the re-ask is never an approval: it is held as review_incomplete and the hold names
// every discrepancy. A higher-priority decision (a blocking finding, an integrity violation) stands. No record, no change.
function held(scores, review) {
  const named = review.discrepancies;
  if (named === undefined) return scores;
  if (!Array.isArray(named) || !named.length || !named.every(item => typeof item === 'string' && item.length > 0 && item.length <= MAX_NAMED)) {
    throw new Error('Invalid draft discrepancy record');
  }
  return scores.decision === 'auto_approve' ?
    {...scores, decision: 'review_incomplete', hold: `a draft discrepancy persisted after one re-ask: ${named.join('; ')}`} : scores;
}

module.exports = {discrepancies, describe, settle, reask, held};
