import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import test from 'node:test';
import {parse} from 'yaml';
import {data, Evaluator, Lexer, Parser} from '@actions/expressions';
import {assertFrozenWorkflow, assertBoundedVerificationWait, assertReassessmentOnVerification, assertBaseReconciliation} from '../../test/automatic-upgrade-contract.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const action = parse(readFileSync(path.join(root, 'action.yml'), 'utf8'));
const workflow = parse(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
const typed = value => value === null ? new data.Null() : typeof value === 'boolean' ? new data.BooleanData(value) :
  typeof value === 'string' ? new data.StringData(value) :
  new data.Dictionary(...Object.entries(value).map(([key, value]) => ({key, value: typed(value)})));
const evaluate = (expression, context) => new Evaluator(
  new Parser(new Lexer(expression.startsWith('${{') ? expression.slice(3, -2) : expression).lex().tokens, Object.keys(context), []).parse(), typed(context)).evaluate();

test('the actual job expressions keep the original engine after main advances and reject missing resolver output', () => {
  assertFrozenWorkflow(workflow, evaluate);
  const substituted = structuredClone(workflow);
  substituted.jobs['assess-intent'].steps.find(step => step.with?.repository === 'gaulatti/clouseau').with.ref = 'main';
  assert.throws(() => assertFrozenWorkflow(substituted, evaluate));
  const independent = structuredClone(workflow);
  independent.jobs['assess-intent'].needs = [];
  assert.throws(() => assertFrozenWorkflow(independent, evaluate), /directly consumes/);
  const overwritten = structuredClone(workflow);
  overwritten.jobs['assess-intent'].steps.push({uses: 'actions/checkout@v4', with: {
    repository: 'gaulatti/clouseau', ref: 'c88bb23a03c35f703f86ad1c419b80e390a07f03', path: '.clouseau-ci'}});
  assert.throws(() => assertFrozenWorkflow(overwritten, evaluate), /cannot overwrite/);
  const redirected = structuredClone(workflow);
  redirected.jobs['assess-intent'].steps.find(step => step.with?.repository === 'gaulatti/clouseau').with.repository = 'attacker/engine';
  assert.throws(() => assertFrozenWorkflow(redirected, evaluate), /authorized repository/);
});

test('the reference consumer workflow follows protected main through the shared contract', () => {
  const example = parse(readFileSync(path.join(root, 'examples/consumer-ci.yml'), 'utf8'));
  assert.equal(example.jobs['resolve-clouseau'].steps[0].uses, 'gaulatti/clouseau/scripts/resolve@main');
  assert.doesNotMatch(readFileSync(path.join(root, 'examples/consumer-ci.yml'), 'utf8'), /FULL_REVIEWED_RELEASE_SHA/);
});

test('the bootstrap reference follows protected main or an existing full commit, and every other moving reference is rejected', () => {
  const withUses = uses => {const copy = structuredClone(workflow); copy.jobs['resolve-clouseau'].steps[0].uses = uses; return copy;};
  assertFrozenWorkflow(withUses('gaulatti/clouseau/scripts/resolve@main'), evaluate);
  assertFrozenWorkflow(withUses(`gaulatti/clouseau/scripts/resolve@${'a'.repeat(40)}`), evaluate);
  for (const rejected of ['gaulatti/clouseau/scripts/resolve@v1', 'gaulatti/clouseau/scripts/resolve@develop', 'gaulatti/clouseau/scripts/resolve@refs/heads/main',
    'gaulatti/clouseau/scripts/resolve@Main', 'gaulatti/clouseau/scripts/resolve@abc123', 'attacker/clouseau/scripts/resolve@main',
    'gaulatti/clouseau-fork/scripts/resolve@main', 'gaulatti/clouseau/scripts/other@main', 'gaulatti/clouseau/scripts/resolve']) {
    assert.throws(() => assertFrozenWorkflow(withUses(rejected), evaluate), /bootstrap follows protected main/, rejected);
  }
});

test('protected self review uses one frozen engine while candidate tests and explicit installation retain their own boundaries', () => {
  const resolver = workflow.jobs['resolve-clouseau'];
  assert.equal(resolver.steps[0].uses, 'gaulatti/clouseau/scripts/resolve@main');
  for (const name of ['assess-intent', 'approve-and-merge', 'apply-repair', 'finalize-merge', 'request-reassessment', 'reconcile-base']) {
    const job = workflow.jobs[name];
    assert.ok([job.needs].flat().includes('resolve-clouseau'), name);
    assert.equal(job.steps.find(s => s.with?.repository === 'gaulatti/clouseau').with.ref, "${{ needs.resolve-clouseau.outputs.sha || '0000000000000000000000000000000000000000' }}");
    assert.ok(job.steps.some(s => s.uses === './.clouseau-ci'), name);
  }
  assert.ok(workflow.jobs['test-approval-policy'].steps.some(s => s.uses === './' && s.with.operation === 'test'));
  assert.equal(workflow.jobs['assess-installation'].steps[0].with.ref, '${{ needs.prepare-installation.outputs.head }}');
  const repair = action.runs.steps.find(s => s.name === 'Apply bounded repair with an independent author');
  assert.match(repair.with.script, /verifyRecord\(record, assessment, config,.*environmentEngine/);
  assert.ok(action.runs.steps.find(s => s.name === 'Verify and record this run frozen engine').with.script.includes('environmentEngine'));
});


test('explicit controller installation freezes its own candidate without publishing an unused automatic selection', () => {
  const condition = workflow.jobs['resolve-clouseau'].if;
  for (const event_name of ['pull_request', 'pull_request_target', 'issue_comment', 'workflow_dispatch']) {
    assert.equal(evaluate(condition, {github: {event_name, ref: 'refs/heads/main'}}).value, true);
  }
  assert.equal(evaluate(condition, {github: {event_name: 'pull_request_target', ref: 'refs/heads/policy-install/pr-43'}}).value, true);
  assert.equal(evaluate(condition, {github: {event_name: 'push', ref: 'refs/heads/main'}}).value, true);
  assert.equal(evaluate(condition, {github: {event_name: 'push', ref: 'refs/heads/policy-install/pr-43'}}).value, false);
  assert.equal(workflow.jobs['assess-installation'].steps[0].with.ref, '${{ needs.prepare-installation.outputs.head }}');
});

test('resolver failures keep the required approval check red while an authorized candidate installation remains independent', () => {
  const gate = workflow.jobs['approve-and-merge'];
  assert.equal(gate.if, 'always()');
  for (const result of ['failure', 'cancelled', 'skipped']) {
    const context = {github: {event_name: 'pull_request_target', event: {pull_request: {draft: false}}},
      needs: {'resolve-clouseau': {result, outputs: {}}, 'assess-intent': {result: 'skipped'}, 'assess-installation': {result: 'skipped'}}};
    assert.equal(evaluate(gate.name, context).coerceString(), 'approve-and-merge');
    assert.equal(evaluate(gate.steps[0].if, context).value, true);
    assert.equal(gate.steps[0].run, 'exit 1');
  }
  const installation = {github: {event_name: 'push', event: {deleted: false}, ref: 'refs/heads/policy-install/pr-43'},
    needs: {'resolve-clouseau': {result: 'skipped'}, 'assess-intent': {result: 'skipped'}, 'assess-installation': {result: 'success'}}};
  assert.equal(evaluate(gate.steps[0].if, installation).value, false);
});

test('review workflows wait for verification through the bounded engine operation, never an inline polling loop', () => {
  assert.equal(assertBoundedVerificationWait(workflow), 0, 'the self review uses assess with the guarded engine wait');
  assert.ok(action.runs.steps.some(step => step.if === "inputs.operation == 'await-verification'"));
  assert.match(action.inputs.operation.description, /await-verification/);
  const consumer = structuredClone(workflow);
  consumer.jobs['assess-intent'].steps.splice(1, 0, {name: 'Wait for tests', uses: 'actions/github-script@v7',
    with: {script: 'const result = await policy.technicalRun(github, context.repo, pr);'}});
  assert.throws(() => assertBoundedVerificationWait(consumer), /use operation: await-verification/);
});

test('a pending review is reassessed when verification completes, and later steps wait for the bounded step', () => {
  const wait = {id: 'wait', uses: './.clouseau-ci', with: {operation: 'await-verification'}};
  const assess = {uses: './.clouseau-ci', if: "steps.wait.outputs.verified == 'true'", with: {operation: 'assess'}};
  const consumer = {name: 'Reassess', on: {workflow_run: {workflows: ['CI'], types: ['completed']}}, jobs: {
    'assess-intent': {outputs: {assessment: '${{ steps.assess.outputs.assessment || steps.wait.outputs.assessment }}'}, steps: [wait, assess]},
    'request-reassessment': {if: "github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request'",
      permissions: {actions: 'write'}, steps: [{uses: './.clouseau-ci', with: {operation: 'request-reassessment'}}]}}};
  assert.equal(assertBoundedVerificationWait(consumer), 1);
  assert.equal(assertReassessmentOnVerification(consumer), 1);
  const ungated = structuredClone(consumer); delete ungated.jobs['assess-intent'].steps[1].if;
  assert.throws(() => assertBoundedVerificationWait(ungated), /skip assessment/);
  const silent = structuredClone(consumer); silent.jobs['assess-intent'].outputs.assessment = '${{ steps.assess.outputs.assessment }}';
  assert.throws(() => assertBoundedVerificationWait(silent), /visible notice/);
  const outputless = structuredClone(consumer); delete outputless.jobs['assess-intent'].outputs;
  assert.throws(() => assertBoundedVerificationWait(outputless), /visible notice/);
  const anonymous = structuredClone(consumer); delete anonymous.jobs['assess-intent'].steps[0].id;
  assert.throws(() => assertBoundedVerificationWait(anonymous), /identify/);
  const untriggered = structuredClone(consumer); delete untriggered.on.workflow_run;
  assert.throws(() => assertReassessmentOnVerification(untriggered), /trigger on completed/);
  const unnamed = structuredClone(consumer); unnamed.on.workflow_run.types = ['requested'];
  assert.throws(() => assertReassessmentOnVerification(unnamed), /completed type/);
  const selfWatching = structuredClone(consumer); selfWatching.name = 'CI';
  assert.throws(() => assertReassessmentOnVerification(selfWatching), /different workflow than the one containing it/);
  assert.equal(assertReassessmentOnVerification({...consumer, name: undefined}, 'Other'), 1, 'an explicit own name is honoured');
  const unrouted = structuredClone(consumer); unrouted.jobs['request-reassessment'].permissions = {actions: 'read'};
  assert.throws(() => assertReassessmentOnVerification(unrouted), /workflow_run events/);
});

test('a push to the base branch reconciles approved PRs that a sibling merge left behind', () => {
  assert.equal(assertBaseReconciliation(workflow), 1);
  assert.match(action.inputs['update-token'].description, /reconcile-base/);
  const step = action.runs.steps.find(s => s.if === "inputs.operation == 'reconcile-base'");
  assert.match(step.with.script, /reconcileBase/);
  assert.equal(step.env.CLOUSEAU_UPDATE_TOKEN, '${{ inputs.update-token }}');
  const untriggered = structuredClone(workflow); delete untriggered.on.push;
  assert.throws(() => assertBaseReconciliation(untriggered), /pushes to the base branch or on completed review runs/);
  const other = structuredClone(workflow); other.on.push.branches = ['release'];
  assert.throws(() => assertBaseReconciliation(other), /include the main branch/);
  const missing = structuredClone(workflow); delete missing.jobs['reconcile-base'];
  assert.throws(() => assertBaseReconciliation(missing), /reconcile-base job must exist/);
  const ungated = structuredClone(workflow); ungated.jobs['reconcile-base'].if = 'true';
  assert.throws(() => assertBaseReconciliation(ungated), /only for pushes to the base branch or completed/);
  const silent = structuredClone(workflow); delete silent.jobs['reconcile-base'].permissions.issues;
  assert.throws(() => assertBaseReconciliation(silent), /issues write/);
  const powerful = structuredClone(workflow); powerful.jobs['reconcile-base'].permissions.contents = 'write';
  assert.throws(() => assertBaseReconciliation(powerful), /no contents or actions write/);
  const readOnlyPulls = structuredClone(workflow); readOnlyPulls.jobs['reconcile-base'].permissions['pull-requests'] = 'read';
  assert.throws(() => assertBaseReconciliation(readOnlyPulls), /pull-requests write/);
  const racing = structuredClone(workflow); racing.jobs['reconcile-base'].concurrency['cancel-in-progress'] = true;
  assert.throws(() => assertBaseReconciliation(racing), /queue, not cancel/);
});

test('the unattended path reconciles from a separate workflow_run of the review workflow, because a bot merge raises no push event', () => {
  const separate = {name: 'Clouseau reassess', on: {workflow_run: {workflows: ['Palazzo CI'], types: ['completed']}}, jobs: {
    'reconcile-base': {
      if: "github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request_target'",
      permissions: {contents: 'read', 'pull-requests': 'write', issues: 'write'}, concurrency: {group: 'clouseau-reconcile-base', 'cancel-in-progress': false},
      steps: [{uses: './.clouseau-ci', with: {operation: 'reconcile-base'}}]}}};
  assert.equal(assertBaseReconciliation(separate), 1);
  const selfWatching = structuredClone(separate); selfWatching.name = 'Palazzo CI';
  assert.throws(() => assertBaseReconciliation(selfWatching), /different workflow than the one containing it/);
  assert.equal(assertBaseReconciliation(selfWatching, 'main', 'Other'), 1, 'an explicit own name is honoured');
  const wrongType = structuredClone(separate); wrongType.on.workflow_run.types = ['requested'];
  assert.throws(() => assertBaseReconciliation(wrongType), /completed type/);
  const unnamed = structuredClone(separate); unnamed.on.workflow_run.workflows = [];
  assert.throws(() => assertBaseReconciliation(unnamed), /review workflow/);
  const everyRun = structuredClone(separate); everyRun.jobs['reconcile-base'].if = "github.event_name == 'workflow_run'";
  assert.throws(() => assertBaseReconciliation(everyRun), /only for pushes to the base branch or completed/);
  const both = structuredClone(separate); both.on.push = {branches: ['main']};
  both.jobs['reconcile-base'].if = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
  assert.equal(assertBaseReconciliation(both), 1, 'a push-gated job satisfies the human-merge path');
  const wrongBranch = structuredClone(both); wrongBranch.on.push.branches = ['release'];
  assert.throws(() => assertBaseReconciliation(wrongBranch), /include the main branch/);
});

test('the composite action exposes the wait step assessment, so a failed verification reaches the write-capable job', () => {
  assert.match(action.outputs.assessment.value, /steps\.assess\.outputs\.assessment/);
  assert.match(action.outputs.assessment.value, /steps\.await\.outputs\.assessment/, 'await-verification publishes its assessment through the same composite output');
  assert.ok(action.runs.steps.some(step => step.id === 'await' && step.if === "inputs.operation == 'await-verification'"));
});

test('this repository reconciles bot merges from its own separate workflow_run file, never checking out pull request code', () => {
  const file = parse(readFileSync(path.join(root, '.github/workflows/clouseau-reconcile.yml'), 'utf8'));
  assert.equal(assertBaseReconciliation(file), 1, 'one reconcile-base job that satisfies the shared contract');
  assert.deepEqual(file.on.workflow_run.workflows, [workflow.name], 'it watches the repository CI workflow, which is a different file than itself');
  assert.notEqual(file.name, workflow.name);
  assert.deepEqual(file.on.workflow_run.types, ['completed']);
  assert.ok(file.on.schedule && file.on.workflow_dispatch !== undefined, 'a schedule and a manual dispatch back it up');
  const cron = file.on.schedule[0].cron;
  assert.match(cron, /^\d+,\d+ \* \* \* \*$/); assert.ok(!/^(0|30),/.test(cron) && !/,(0|30) /.test(cron), 'off the hour and half hour so schedules do not align');
  const job = file.jobs['reconcile-base'];
  assert.deepEqual(job.permissions, {contents: 'read', 'pull-requests': 'write', issues: 'write'});
  const explain = file.jobs.explain;
  assert.deepEqual(explain.permissions, {}, 'the explanation job needs no token scope');
  assert.equal(explain.if, undefined, 'it runs for every trigger, including those whose reconcile job is skipped');
  assert.match(explain.steps[0].run, /GITHUB_STEP_SUMMARY/);
  assert.ok(!explain.steps.some(step => String(step.uses || '').startsWith('actions/checkout')), 'and checks out nothing');
  assert.equal(job.concurrency['cancel-in-progress'], false);
  assert.equal(job.needs, 'resolve-clouseau', 'it consumes the one pinned engine selection');
  const engine = job.steps.find(step => step.with?.path === '.clouseau-ci');
  assert.equal(engine.with.repository, 'gaulatti/clouseau');
  assert.equal(engine.with.ref, "${{ needs.resolve-clouseau.outputs.sha || '0000000000000000000000000000000000000000' }}");
  assert.equal(file.jobs['resolve-clouseau'].steps[0].uses, 'gaulatti/clouseau/scripts/resolve@main');
  assert.ok(!JSON.stringify(file).includes('update-token') && !JSON.stringify(file).includes('secrets.'), 'no update credential');
  for (const [name, entry] of Object.entries(file.jobs)) for (const step of entry.steps || []) {
    if (!String(step.uses || '').startsWith('actions/checkout@')) continue;
    assert.equal(step.with['persist-credentials'], false, name);
    assert.ok(step.with.ref === 'main' || /needs\.resolve-clouseau\.outputs\.sha/.test(step.with.ref), `${name} checks out only trusted main or the frozen engine`);
    assert.ok(!/pull_request|head/.test(JSON.stringify(step.with)), `${name} never references pull request code`);
  }
  assert.ok(!/github\.event\.(pull_request|workflow_run\.(head_sha|head_branch|head_repository))/.test(JSON.stringify(Object.values(file.jobs).flatMap(entry => entry.steps || []))), 'no step uses event-supplied PR identity');
});
