import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {data, Evaluator, Lexer, Parser} from '@actions/expressions';
import {parse} from 'yaml';

const workflow = parse(readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8'));
const verify = workflow.jobs.verify;
const selfTestIf = verify.steps[0].if;
const coveredIf = verify.steps.find(step => step.name === 'Enforce 100% line and branch coverage').if;
const upload = verify.steps.find(step => step.name === 'Retain native verification traces');
const gather = verify.steps.find(step => step.name === 'Gather native verification traces from the check jobs');
const typed = value => value == null ? new data.Null() : typeof value === 'boolean' ? new data.BooleanData(value) :
  typeof value === 'string' ? new data.StringData(value) : new data.Dictionary(...Object.entries(value)
    .map(([key, value]) => ({key, value: typed(value)})));
function evaluate(expression, context, alwaysValue = true) {
  const always = {name: 'always', minArgs: 0, maxArgs: 0, call: () => new data.BooleanData(alwaysValue)};
  const ast = new Parser(new Lexer(expression).lex().tokens, Object.keys(context), [always]).parse();
  return new Evaluator(ast, typed(context), new Map([['always', always]])).evaluate().value;
}

test('the actual retention guard follows every code-verification event and still runs after a failed check', () => {
  assert.match(upload.if.trim(), /^always\(\)\s*&&/);
  for (const [event, deleted, pullRequest, expected] of [
    ['push', false, '', true], ['push', true, '', false], ['pull_request', false, '', true],
    ['workflow_dispatch', false, '', true], ['workflow_dispatch', false, '19', false],
    ['pull_request_target', false, '', false], ['issue_comment', false, '', false],
  ]) {
    const context = {github: {event_name: event, event: {deleted}}, inputs: {pull_request: pullRequest},
      job: {status: 'failure'}, needs: {attested: {outputs: {attested: ''}}}};
    // No receipt: every step runs.
    assert.equal(evaluate(coveredIf, context), expected);
    assert.equal(evaluate(selfTestIf, context), expected);
    // A receipt that attests the verification skips the receipt-covered steps only; the self-tests and the upload still run.
    const attested = {...context, needs: {attested: {outputs: {attested: 'true'}}}};
    assert.equal(evaluate(coveredIf, attested), false);
    assert.equal(evaluate(selfTestIf, attested), expected);
    assert.equal(evaluate(upload.if, context), expected, `${event}/${deleted}/${pullRequest}`);
    assert.equal(evaluate(upload.if, context, false), false);
  }
});

test('the upload retains whole same-run traces without new permissions or replacing an earlier attempt', () => {
  assert.equal(upload.uses, 'actions/upload-artifact@v4');
  assert.deepEqual(upload.with, {name: 'native-verification-${{ github.run_id }}-${{ github.run_attempt }}',
    path: '.clouseau-work/verification-runs', 'include-hidden-files': true, 'if-no-files-found': 'warn'});
  assert.equal(Object.hasOwn(upload.with, 'overwrite'), false);
  assert.deepEqual(workflow.permissions, {contents: 'read'});
  assert.equal(verify.permissions, undefined);
  // Measured verify steps total 576-590 s on the shared runner, which a 10 minute cap cancelled; 20 minutes is the margin.
  assert.equal(verify['timeout-minutes'], 20);
  assert.equal(verify['runs-on'], 'ubuntu-latest');
  assert.equal(verify.steps.at(-1), upload);
});

test('the gate jobs run in parallel, unit-only, and their traces reach verify without continue-on-error', () => {
  const coverage = workflow.jobs.coverage;
  for (const name of ['coverage', 'test-approval-policy', 'archive', 'workflow-security']) {
    const job = workflow.jobs[name];
    assert.equal(job.needs, 'attested', name);
    assert.equal(job['timeout-minutes'], 20, name);
    assert.equal(job.if, coverage.if, name);
  }
  // No job in CI starts a database or a service container, and no step invokes an integration, behavior, database, migration or HTTP test.
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job.services, undefined, name);
    assert.equal(job.container, undefined, name);
  }
  assert.equal(gather.uses, 'actions/download-artifact@v4');
  assert.deepEqual(gather.with, {pattern: 'native-trace-*', path: '.clouseau-work/verification-runs', 'merge-multiple': true});
  assert.equal(gather['continue-on-error'], undefined);
  assert.equal(gather.if, coveredIf);
  for (const name of ['coverage', 'archive']) {
    const step = workflow.jobs[name].steps.at(-1);
    assert.equal(step.uses, 'actions/upload-artifact@v4', name);
    assert.equal(step.if, 'always()', name);
    assert.deepEqual(step.with, {name: 'native-trace-' + name + '-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '.clouseau-work/verification-runs', 'include-hidden-files': true, 'if-no-files-found': 'warn', 'retention-days': 1}, name);
  }
  for (const [step, job] of [['Enforce 100% line and branch coverage', 'coverage'], ['Test approval policy', 'test-approval-policy'],
    ['Test distributable action without Git metadata', 'archive'], ['Test workflow security', 'workflow-security']]) {
    const aggregate = verify.steps.find(item => item.name === step);
    assert.equal(aggregate.if, coveredIf, step);
    assert.deepEqual(aggregate.env, {RESULT: '${{ needs.' + job + '.result }}'}, step);
    assert.equal(aggregate.run, 'test "$RESULT" = success', step);
  }
});

test('the resolve action keeps its engine handoff artifact for one day', () => {
  const action = parse(readFileSync(new URL('../../scripts/resolve/action.yml', import.meta.url), 'utf8'));
  const handoff = action.runs.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(handoff.with['retention-days'], 1);
});

test('hosted archive execution uses the retained-report script while every independent native gate remains', () => {
  const {coverage, archive: archiveJob, 'test-approval-policy': approval, 'workflow-security': security} = workflow.jobs;
  const archived = archiveJob.steps.find(step => step.name === 'Test distributable action without Git metadata');
  assert.equal(archived.run, './scripts/verify-archive'); assert.equal(archived.shell, 'bash');
  assert.equal(archiveJob.if, coverage.if);
  assert.equal(coverage.steps.find(step => step.name === 'Enforce 100% line and branch coverage').run, './scripts/verify-coverage');
  assert.deepEqual(approval.steps.find(step => step.name === 'Test approval policy').with, {operation: 'test'});
  assert.equal(approval.if, coverage.if);
  assert.equal(security.if, coverage.if);
  assert.match(coverage.if, /needs\.attested\.outputs\.attested != 'true'/);
  // The engine's own contract self-tests stay in verify under a condition that never reads the receipt decision.
  for (const name of ['Build coverage contract fixtures', 'Accept complete application coverage',
    'Reject a missing branch', 'Verify rejection is enforced', 'Accept complete multi-artifact application coverage',
    'Reject an uncovered multi-artifact component', 'Verify multi-artifact rejection is enforced']) {
    const step = verify.steps.find(step => step.name === name); assert.ok(step, name); assert.equal(step.if, selfTestIf, name);
  }
  assert.equal(verify.steps.find(step => step.id === 'gap')['continue-on-error'], true);
  assert.equal(verify.steps.find(step => step.id === 'multi-gap')['continue-on-error'], true);
  assert.equal(verify.steps.find(step => step.name === 'Verify rejection is enforced').run, 'test "$GAP_OUTCOME" = failure');
  assert.equal(verify.steps.find(step => step.name === 'Verify multi-artifact rejection is enforced').run, 'test "$MULTI_GAP_OUTCOME" = failure');
});

test('a receipt skips exactly the receipt-covered steps; the self-tests and the declaration check run for every verified tree', () => {
  const config = JSON.parse(readFileSync(new URL('../clouseau.json', import.meta.url), 'utf8'));
  assert.equal(config.verification.job, 'verify');
  // Every step the gate requires (and a receipt may attest) is a verify step under the attested guard, and nothing else is.
  const covered = verify.steps.filter(step => step.name && step.if === coveredIf && step.name !== gather.name)
    .map(step => step.name);
  assert.deepEqual(covered, config.verification.steps);
  assert.match(coveredIf, /needs\.attested\.outputs\.attested != 'true'/);
  assert.doesNotMatch(selfTestIf, /attested/);
  assert.deepEqual(verify.needs, ['attested', 'coverage', 'test-approval-policy', 'archive', 'workflow-security']);
  assert.equal(verify.if, '${{ !cancelled() }}');
  // One job: the self-tests share verify's checkout and run whatever a receipt says.
  assert.equal(workflow.jobs['self-tests'], undefined);
  const always = verify.steps.filter(step => step.if === selfTestIf).map(step => step.name ?? step.uses);
  assert.deepEqual(always, ['actions/checkout@v4', 'actions/setup-node@v4', 'Check review-semantics declarations against the verified tree',
    'Build coverage contract fixtures', 'Accept complete application coverage', 'Reject a missing branch', 'Verify rejection is enforced',
    'Accept complete multi-artifact application coverage', 'Reject an uncovered multi-artifact component', 'Verify multi-artifact rejection is enforced']);
  assert.equal(verify.steps.find(step => step.name === 'Check review-semantics declarations against the verified tree').run,
    'node scripts/review-compatibility verify');
  // The decision runs the frozen engine on the base revision, never pull request code, and cannot fail the run.
  const attested = workflow.jobs.attested;
  assert.equal(attested.needs, 'resolve-clouseau');
  assert.equal(attested.if, "${{ !cancelled() && github.event_name == 'pull_request' }}");
  assert.equal(attested['continue-on-error'], true, 'an error in the decision never fails the run the gate requires');
  assert.equal(attested.steps[0].with.ref, '${{ github.event.pull_request.base.sha }}');
  assert.equal(attested.steps[1].with.repository, 'gaulatti/clouseau');
  const decide = attested.steps.find(step => step.id === 'decide');
  assert.equal(decide.uses, './.clouseau-ci'); assert.equal(decide['continue-on-error'], true);
  assert.deepEqual(decide.with, {operation: 'attested', config: '.github/clouseau.json'});
  assert.deepEqual(attested.permissions, {contents: 'read', 'pull-requests': 'read'});
});

test('this repository sets hosted_review "manual" and its reassessment trigger starts on /hosted-review, as the docs require', () => {
  const config = JSON.parse(readFileSync(new URL('../clouseau.json', import.meta.url), 'utf8'));
  assert.equal(config.hosted_review, 'manual');
  const condition = workflow.jobs['request-reassessment'].if;
  const comment = body => ({github: {event_name: 'issue_comment', event: {issue: {pull_request: {}}, comment: {body}}},
    inputs: {pull_request: '', evaluate_acceptance: false}});
  const head = 'a'.repeat(40);
  for (const body of [`/approve-intent ${head}`, `/hosted-review ${head}`]) assert.equal(evaluate(condition, comment(body)), true, body);
  for (const body of ['/hosted-review', 'please /hosted-review', 'looks good']) assert.equal(evaluate(condition, comment(body)), false, body);
});
