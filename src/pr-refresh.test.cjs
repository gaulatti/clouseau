'use strict';
// Unit tests of `clouseau refresh --pr N` (pr-refresh.cjs). Every dependency is scripted: git answers from an in-memory world
// through a mocked child_process.execFileSync (and spawnSync for `merge --abort` and the harness probe), gh through the injected
// `execute`, and the review, publication, receipt standing, stored requirement and compatibility check are stubs, so no process
// starts and no repository or file is read. The same paths against a real bare origin, clones and git are in the
// pr-refresh*.int.spec.cjs integration specs, which CI never runs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const compat = require('./compat-declarations.cjs');
const requirement = require('./review-requirement.cjs');
const {githubReader} = require('./receipt-standing.cjs');

// pr-refresh.cjs binds readRequirement when it loads, so a fresh copy is loaded whose binding calls the stub of the running test.
let readStub = null;
const realRead = requirement.readRequirement;
requirement.readRequirement = given => readStub(given);
delete require.cache[require.resolve('./pr-refresh.cjs')];
const {refreshPull, withMarker, merge, resumable, bindsDiff, localDiff, repinDeclarations} = require('./pr-refresh.cjs');
requirement.readRequirement = realRead;

const MARKER = sha => `<!-- clouseau-local-review:v1 ${sha} -->`;
const PULL_HEAD = 'a'.repeat(40); const BASE = 'b'.repeat(40); const MERGED = 'c'.repeat(40); const LOCAL = 'd'.repeat(40);
const FORK_POINT = 'f'.repeat(40);
const DIRECTORY = path.resolve('/fictional-clouseau-refresh/work');
const installed = () => ({sha: 'e'.repeat(40), digest: 'e'.repeat(64), clean: true});
const PATCH = (line = '+b') => `diff --git a/src/handler.js b/src/handler.js\n--- a/src/handler.js\n+++ b/src/handler.js\n@@ -1 +1 @@\n-a\n${line}\n`;

// The scripted repository and pull request. `ancestors` holds `candidate>descendant` pairs that `merge-base --is-ancestor` accepts.
function world(change = {}) {
  const w = {head: PULL_HEAD, branch: 'feature', status: '', remote: 'git@github.com:example/local-fixture.git', base: BASE,
    config: {version: 1, base_branch: 'main', readme: 'README.md', repository_policy: 'AGENTS.md', verification: [['node', '--version']],
      coverage: {format: 'istanbul', report: 'coverage.json', source_directory: 'src'}},
    ancestors: new Set(), parents: null, count: 1, ci: null, conflict: null, refuseMerge: false, refusePush: false,
    patches: {before: PATCH(), after: PATCH()}, spawnStatus: 0,
    pull: {number: 7, author: 'fixture-author', state: 'open', base: 'main', head: PULL_HEAD, ref: 'feature', repository: 'example/local-fixture',
      title: 'fix: reject missing input', body: 'Body.'},
    live: {}, reads: 0, calls: [], events: [], spawned: [], ...change};
  return w;
}

function gitAnswer(w, args) {
  const key = args.join(' ');
  w.calls.push(key);
  const fail = (stderr, extra = {}) => {throw Object.assign(new Error(stderr), {status: 1, stderr, ...extra});};
  if (key === 'remote get-url origin') return `${w.remote}\n`;
  if (key === 'status --porcelain') return w.status;
  if (key === 'rev-parse --abbrev-ref HEAD') return `${w.branch}\n`;
  if (key === 'show HEAD:.clouseau-local.json') return JSON.stringify(w.config);
  if (key === 'rev-parse HEAD') return `${w.head}\n`;
  if (key === 'rev-parse origin/main') return `${w.base}\n`;
  if (args[0] === 'rev-list' && args[1] === '--parents') return `${w.parents || w.head}\n`;
  if (args[0] === 'rev-list' && args[1] === '--count') return `${w.count}\n`;
  if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return w.ancestors.has(`${args[2]}>${args[3]}`) ? '' : fail('');
  if (key === 'merge-base HEAD origin/main') return `${FORK_POINT}\n`;
  if (args[0] === 'fetch') return '';
  if (key === 'show origin/main:.github/clouseau.json') return w.ci === null ? fail("fatal: path '.github/clouseau.json' does not exist in 'origin/main'") : w.ci;
  if (args[0] === 'merge-tree') {if (w.conflict) throw w.conflict; return `${'9'.repeat(40)}\n`;}
  if (args[0] === 'merge') {if (w.refuseMerge) fail('error: refused-by-hook\nNot committing merge'); w.head = MERGED; return '';}
  if (args.includes('--name-status')) return 'M\0src/handler.js\0';
  if (args[0] === '--literal-pathspecs') return args.includes('origin/main') ? w.patches.after : w.patches.before;
  if (args[0] === 'push') {if (w.refusePush) fail('! [rejected] HEAD -> feature (fetch first)\nerror: failed to push'); w.events.push('push'); return '';}
  if (args[0] === 'reset') {w.head = args.at(-1); return '';}
  if (args[0] === 'add' || args[0] === 'commit') return '';
  throw new Error(`unscripted git ${key}`);
}

// Routes every process the module could start to the world; nothing real runs.
function script(t, w) {
  t.mock.method(cp, 'execFileSync', (program, args, options) => {
    if (program === 'gh') return gh(w)(program, args, options);
    assert.equal(program, 'git'); assert.equal(args[0], '-C');
    w.directories = [...new Set([...(w.directories || []), args[1]])];
    return gitAnswer(w, args.slice(2));
  });
  t.mock.method(cp, 'spawnSync', (program, args) => {w.spawned.push([program, ...args].join(' ')); return {status: w.spawnStatus};});
  return w;
}

const gh = w => (program, args, options) => {
  assert.equal(program, 'gh');
  if (args.includes('PATCH')) {w.events.push('patch'); w.pull.body = JSON.parse(options.input).body; return '';}
  return JSON.stringify(w.reads++ ? {...w.pull, ...w.live} : w.pull);
};

function stubs(w, extra = {}) {
  const seen = {reviews: [], standings: [], publishes: []};
  return {seen, execute: gh(w), available: () => true, installed, state: '/fictional-clouseau-refresh/state',
    standing: async given => {seen.standings.push(given); return extra.standing || {applicable: true, usable: true};},
    review: async (args, options) => {seen.reviews.push({args, options});
      return extra.result ? extra.result() : {decision: 'auto_approve', receipt: '/fictional/receipt.json', head_sha: w.head};},
    publish: async args => {seen.publishes.push(args);
      return {marker: MARKER('1'.repeat(40)), artifact_commit: '1'.repeat(40), ...(extra.warnings ? {warnings: extra.warnings} : {})};},
    ...extra.dependencies};
}
const args = (extra = {}) => ({pr: '7', directory: DIRECTORY, 'request-file': '/fictional/requirement.txt', harness: 'claude', ...extra});
const quiet = t => {
  const written = [];
  const write = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, 'write', (text, ...rest) => /Renewing/.test(text) ? written.push(String(text)) : write(text, ...rest));
  return written;
};
const changes = w => w.calls.filter(call => /^(fetch|merge |merge-tree|push|reset|add|commit)/.test(call));

test('the pull request body keeps exactly one marker: replaced where it was, appended when absent', () => {
  const next = MARKER('2'.repeat(40));
  assert.equal(withMarker('', next), `${next}\n`);
  assert.equal(withMarker('Body.\n\n', next), `Body.\n\n${next}\n`);
  assert.equal(withMarker(`Body.\n${MARKER('1'.repeat(40))}\nTail`, next), `Body.\n${next}\nTail`);
  assert.equal(withMarker(`${MARKER('1'.repeat(40))} and ${MARKER('3'.repeat(40))} end`, next), `${next}  and  end`.replace('  and  end', ' and  end'));
});

test('GitHub reads for a receipt go through gh and keep a missing object distinct from any other failure', async () => {
  const seen = [];
  const reader = githubReader((program, given, options) => {
    seen.push([program, given, options.encoding]);
    if (given[1].includes('missing')) throw Object.assign(new Error('x'), {stderr: 'gh: Not Found (HTTP 404)'});
    if (given[1].includes('broken')) throw Object.assign(new Error('x'), {stderr: 'gh: Server Error (HTTP 500)'});
    return JSON.stringify({size: 2});
  });
  assert.deepEqual(await reader.rest.repos.getContent({owner: 'o', repo: 'r', ref: 'a'.repeat(40), path: 'clouseau-review.json'}), {data: {size: 2}});
  assert.deepEqual(await reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'b'.repeat(40)}), {data: {size: 2}});
  assert.deepEqual(seen.map(([program, given]) => [program, given]), [['gh', ['api', `repos/o/r/contents/clouseau-review.json?ref=${'a'.repeat(40)}`]],
    ['gh', ['api', `repos/o/r/git/blobs/${'b'.repeat(40)}`]]]);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'missing'}), error => error.status === 404);
  await assert.rejects(reader.rest.git.getBlob({owner: 'o', repo: 'r', file_sha: 'broken'}), error => error.status === undefined && /x/.test(error.message));
});


test('refresh refuses before it changes anything: arguments, harness, dirty worktree, pull request facts and head (scripted git)', async t => {
  const w = script(t, world({ancestors: new Set()}));
  const dependencies = stubs(w);
  const refuses = (given, pattern, dependency = dependencies) => assert.rejects(refreshPull(given, dependency), pattern);
  await refuses(args({pr: 'x'}), /pull request number/);
  await refuses(args({pr: undefined}), /pull request number/);
  await refuses(args({harness: undefined}), /exactly one of --agent/);
  await refuses(args({agent: 'claude'}), /exactly one of --agent/);
  await refuses(args({harness: undefined, agent: 'nope'}), /Supported agent harnesses/);
  await refuses(args({harness: 'nope'}), /Unsupported --harness/);
  await refuses(args(), /claude harness is not installed/, {...dependencies, available: () => false});
  // Without an injected probe the harness is probed with `<harness> --version`.
  w.spawnStatus = 1;
  const {available: _probe, ...unprobed} = dependencies;
  await refuses(args(), /claude harness is not installed/, unprobed);
  assert.deepEqual(w.spawned, ['claude --version']);
  w.spawnStatus = 0; w.status = '?? untracked.txt\n';
  await refuses(args(), /uncommitted or untracked/, unprobed);
  await refuses(args({harness: undefined, agent: 'claude'}), /uncommitted or untracked/);
  w.status = '';
  for (const [change, pattern] of [[{state: 'closed'}, /not open/], [{repository: 'someone/fork'}, /comes from someone\/fork/],
    [{ref: 'other-branch'}, /not the pull request branch other-branch/], [{base: 'release'}, /against release, not the configured base main/],
    [{title: ''}, /has no title/], [{title: undefined}, /has no title/]]) {
    w.pull = {...world().pull, ...change}; w.reads = 0;
    await refuses(args(), pattern);
  }
  w.pull = world().pull;
  // A head that is not the pull request head, not its descendant and not a refresh merge of it.
  w.head = LOCAL;
  await refuses(args(), /is not the head of pull request 7 \(a{40}\), and the pull request head is not an ancestor of it; check out exactly that commit/);
  // A merge, but of another head, or of this head and a commit that is not in the base, is not resumable either.
  w.parents = `${LOCAL} ${FORK_POINT} ${BASE}`;
  await refuses(args(), /pull request head is not an ancestor/);
  w.parents = `${LOCAL} ${PULL_HEAD} ${FORK_POINT}`;
  await refuses(args(), /pull request head is not an ancestor/);
  // Local commits on top of the pull request head are named, with the push that fixes it.
  w.parents = null; w.ancestors.add(`${PULL_HEAD}>${LOCAL}`);
  await refuses(args(), /the local branch has 1 unpushed commit that the pull request does not have.*push first \(git push origin HEAD:refs\/heads\/feature\), then refresh again; nothing was changed or pushed/);
  w.count = 2;
  await refuses(args(), /has 2 unpushed commits/);
  // Without --request-file the stored requirement is asked for; its refusal is the command's.
  w.head = PULL_HEAD;
  readStub = () => {throw new Error('No accepted review of example/local-fixture branch feature is recorded here, so there is no requirement to default to; pass --request-file');};
  await refuses(args({'request-file': undefined}), /No accepted review.*--request-file/);
  // The checkout defaults to the current directory.
  w.directories = [];
  await refuses(args({directory: undefined, 'request-file': undefined}), /No accepted review/);
  assert.deepEqual(w.directories, [process.cwd()]);
  assert.deepEqual(dependencies.seen.reviews, []);
  assert.deepEqual(changes(w).filter(call => !call.startsWith('fetch')), [], 'nothing but a fetch of the base');
});

test('with the base unmoved a receipt that still stands, or a repository without receipts, is up to date and nothing is reviewed (scripted git)', async t => {
  for (const [standing, note] of [
    [{applicable: false}, 'Pull request 7 already contains origin/main; nothing to refresh'],
    [{applicable: true, usable: true}, 'Pull request 7 already contains origin/main and its local review receipt still verifies; nothing to refresh'],
    [{applicable: true, usable: true, human_review: true}, `Pull request 7 already contains origin/main and its local review receipt still verifies (its signed review requires a human: a maintainer approves this head with /approve-intent ${PULL_HEAD}, or repair and review again); nothing to refresh`]]) {
    const w = script(t, world({ancestors: new Set(['origin/main>HEAD'])}));
    const dependencies = stubs(w, {standing});
    // Without an injected gh, refresh reads the pull request through `gh` itself.
    const {execute: _gh, ...defaults} = dependencies;
    const result = await refreshPull(args(), defaults);
    assert.deepEqual(result, {status: 'up_to_date', pull_request: 7, head_sha: PULL_HEAD, base_sha: BASE, pushed: false, note});
    assert.equal(dependencies.seen.standings[0].base, 'origin/main'); assert.equal(dependencies.seen.standings[0].installed, installed);
    assert.deepEqual(dependencies.seen.reviews, []);
    assert.deepEqual(changes(w), ['fetch origin +refs/heads/main:refs/remotes/origin/main']);
  }
});

test('with the base unmoved a receipt that does not stand is renewed: same head, no merge, review, publication, marker, and no push (scripted git)', async t => {
  const written = quiet(t);
  const w = script(t, world({ancestors: new Set(['origin/main>HEAD'])}));
  w.pull.body = `Body.\n${MARKER('2'.repeat(40))}\n`;
  const dependencies = stubs(w, {standing: {applicable: true, usable: false, cause: 'receipt_expired', sentence: 'The receipt expired.'}});
  const result = await refreshPull(args(), dependencies);
  assert.equal(result.status, 'renewed'); assert.equal(result.pushed, false); assert.equal(result.cause, 'receipt_expired');
  assert.equal(result.reason, 'The receipt expired.'); assert.equal(result.marker, MARKER('1'.repeat(40)));
  assert.equal(result.warnings, undefined);
  assert.equal(w.pull.body, `Body.\n${MARKER('1'.repeat(40))}\n`);
  assert.deepEqual(w.events, ['patch']);
  assert.deepEqual(changes(w), ['fetch origin +refs/heads/main:refs/remotes/origin/main']);
  assert.match(written.join(''), /Renewing the local review receipt of pull request 7 \(cause: receipt_expired\): The receipt expired\./);
  // A renewal whose review does not pass pushes nothing and names no merge.
  const failing = script(t, world({ancestors: new Set(['origin/main>HEAD'])}));
  const declined = await refreshPull(args(), stubs(failing, {standing: {applicable: true, usable: false, cause: 'absent', sentence: 'No marker.'},
    result: () => ({decision: 'repair_required'})}));
  assert.equal(declined.note, 'The review did not pass; nothing was pushed.'); assert.equal(declined.pushed, false);
});

test('a moved base is merged (never rebased), the merge reviewed, the marker written, and the branch pushed once, last (scripted git)', async t => {
  const w = script(t, world());
  const dependencies = stubs(w, {warnings: ['fictional warning']});
  const result = await refreshPull(args({identity: '/fictional/identity.json', engine: 'latest'}), dependencies);
  assert.deepEqual(result, {decision: 'auto_approve', receipt: '/fictional/receipt.json', head_sha: MERGED, pull_request: 7,
    previous_head_sha: PULL_HEAD, pushed: true, status: 'refreshed', marker: MARKER('1'.repeat(40)), artifact_commit: '1'.repeat(40), warnings: ['fictional warning']});
  assert.deepEqual(changes(w), ['fetch origin +refs/heads/main:refs/remotes/origin/main', 'merge-tree --write-tree --name-only HEAD origin/main',
    'merge --no-ff --no-edit -m Merge origin/main into feature origin/main', 'push origin HEAD:refs/heads/feature']);
  assert.deepEqual(w.events, ['patch', 'push']);
  assert.equal(w.pull.body, `Body.\n\n${MARKER('1'.repeat(40))}\n`);
  assert.deepEqual(dependencies.seen.reviews, [{args: {directory: DIRECTORY, base: 'origin/main', 'request-file': '/fictional/requirement.txt', harness: 'claude',
    agent: undefined, identity: '/fictional/identity.json', 'additional-checks': undefined, engine: 'latest'}, options: {title: 'fix: reject missing input', pullRequest: 7}}]);
  assert.deepEqual(dependencies.seen.publishes, [{directory: DIRECTORY, receipt: '/fictional/receipt.json'}]);
  // The stored requirement is used when no file is given, and is trusted only for a head of this pull request alone.
  const stored = script(t, world({ancestors: new Set([`${LOCAL}>${PULL_HEAD}`, `${FORK_POINT}>${PULL_HEAD}`, `${FORK_POINT}>origin/main`])}));
  const asked = [];
  readStub = given => {asked.push(given.contains(LOCAL), given.contains(FORK_POINT), given.contains(MERGED)); return {file: '/fictional/stored.txt'};};
  const storedDependencies = stubs(stored);
  await refreshPull(args({'request-file': undefined}), storedDependencies);
  assert.deepEqual(asked, [true, false, false]);
  assert.equal(storedDependencies.seen.reviews[0].args['request-file'], '/fictional/stored.txt');
});

test('refresh leaves the checkout alone on a conflict and an unrelated base, and aborts a refused merge (scripted git)', async t => {
  const conflicted = script(t, world({conflict: Object.assign(new Error('conflict'), {stdout: `${'9'.repeat(40)}\nsrc/handler.js\nsrc/new.js\n\nCONFLICT (content): Merge conflict\n`, stderr: ''})}));
  await assert.rejects(refreshPull(args(), stubs(conflicted)),
    /^Error: origin\/main cannot be merged cleanly \(conflicts in src\/handler\.js, src\/new\.js\)\. Nothing was changed; merge the base yourself, resolve it and review again\.$/);
  const unrelated = script(t, world({conflict: Object.assign(new Error('unrelated'), {stderr: 'fatal: refusing to merge unrelated histories\n'})}));
  await assert.rejects(refreshPull(args(), stubs(unrelated)), /origin\/main cannot be merged cleanly \(fatal: refusing to merge unrelated histories\)/);
  for (const w of [conflicted, unrelated]) assert.equal(w.head, PULL_HEAD);
  const refused = script(t, world({refuseMerge: true}));
  const dependencies = stubs(refused);
  await assert.rejects(refreshPull(args(), dependencies), /^Error: Merging origin\/main failed \(error: refused-by-hook\); the branch is unchanged and nothing was pushed$/);
  assert.deepEqual(refused.spawned, [`git -C ${DIRECTORY} merge --abort`]);
  assert.deepEqual(dependencies.seen.reviews, []);
});

test('a review that does not pass, awaits an agent, continues elsewhere or fails never pushes; neither does a pass without a receipt (scripted git)', async t => {
  const run = async result => {
    const w = script(t, world());
    const outcome = await refreshPull(args(), stubs(w, {result: () => result}));
    assert.deepEqual(changes(w).filter(call => call.startsWith('push')), []);
    return outcome;
  };
  const failed = await run({decision: 'repair_required'});
  assert.equal(failed.note, 'The review did not pass; nothing was pushed. The merge commit remains in the local branch.');
  assert.equal(failed.pushed, false); assert.equal(failed.previous_head_sha, PULL_HEAD);
  const awaiting = await run({status: 'awaiting_agent', request: '/fictional/request.json'});
  assert.match(awaiting.then, /Repeat the identical refresh command/); assert.equal(awaiting.pull_request, 7);
  const other = await run({status: 'review_incomplete'});
  assert.deepEqual(other, {status: 'review_incomplete', pull_request: 7, previous_head_sha: PULL_HEAD, pushed: false});
  // A review continued on a pinned engine ran this very command there; its result is the final one.
  const continued = {status: 'refreshed', pushed: true, fixture: 'pinned engine'};
  assert.equal(await run(continued), continued);
  await assert.rejects(run({decision: 'auto_approve', receipt: null}), /passed but produced no signed receipt.*nothing was pushed/);
});

test('a pass is not pushed when the checkout, the pull request or the push itself changed underneath it (scripted git)', async t => {
  const moved = script(t, world());
  await assert.rejects(refreshPull(args(), stubs(moved, {result: () => ({decision: 'auto_approve', receipt: '/fictional/receipt.json', head_sha: LOCAL})})),
    /Local source changed during review/);
  assert.deepEqual(moved.events, []);
  for (const live of [{state: 'closed'}, {head: LOCAL}]) {
    const w = script(t, world({live}));
    await assert.rejects(refreshPull(args(), stubs(w)), new RegExp(`Pull request 7 changed during the refresh \\(head ${live.head || PULL_HEAD}, expected ${PULL_HEAD}\\); nothing was pushed`));
    assert.deepEqual(w.events, []);
  }
  const rejected = script(t, world({refusePush: true}));
  await assert.rejects(refreshPull(args(), stubs(rejected)),
    /^Error: The push failed \(! \[rejected\] HEAD -> feature \(fetch first\)\); the pull request body was restored and the branch on GitHub is unchanged$/);
  assert.deepEqual(rejected.events, ['patch', 'patch']); assert.equal(rejected.pull.body, 'Body.');
});

test('an interrupted refresh resumes on its own merge commit: no fetch, no second merge (scripted git)', async t => {
  const w = script(t, world({head: MERGED, parents: `${MERGED} ${PULL_HEAD} ${FORK_POINT}`, ancestors: new Set([`${FORK_POINT}>origin/main`])}));
  const result = await refreshPull(args({harness: undefined, agent: 'claude'}), stubs(w));
  assert.equal(result.status, 'refreshed');
  assert.deepEqual(changes(w), ['push origin HEAD:refs/heads/feature']);
});

test('under binding "diff" a base move that leaves the normalized diff unchanged is merged and pushed with no review; one that changes it is reviewed (scripted git)', async t => {
  const diff = JSON.stringify({local_review: {binding: 'diff'}});
  const unchanged = script(t, world({ci: diff}));
  const dependencies = stubs(unchanged);
  t.mock.method(fs, 'existsSync', filename => filename.startsWith(DIRECTORY) ? false : true);
  const updated = await refreshPull(args(), dependencies);
  assert.deepEqual(updated, {status: 'updated', pull_request: 7, previous_head_sha: PULL_HEAD, head_sha: MERGED, base_sha: BASE, pushed: true,
    note: 'Merged origin/main into pull request 7 and pushed it. Its local review receipt still covers the unchanged diff (protected binding: diff); nothing was reviewed or published'});
  // The receipt is judged against the base being merged, not GitHub's possibly lagging base_sha.
  assert.equal(dependencies.seen.standings[0].pull.base_sha, BASE);
  assert.deepEqual([...dependencies.seen.reviews, ...dependencies.seen.publishes], []);
  assert.deepEqual(unchanged.events, ['push']);
  // A merge that moved a line inside a hunk's context changes the diff, so the merged head is reviewed, with no second merge.
  const moved = script(t, world({ci: diff, patches: {before: PATCH(), after: PATCH('+c')}}));
  const reviewed = await refreshPull(args(), stubs(moved));
  assert.equal(reviewed.status, 'refreshed');
  assert.equal(changes(moved).filter(call => call.startsWith('merge ')).length, 1);
  // A receipt that does not stand gets the ordinary merge and review; so does a base without the protected binding.
  for (const ci of [diff, JSON.stringify({}), JSON.stringify({local_review: {binding: 'head'}})]) {
    const w = script(t, world({ci}));
    const plain = stubs(w, {standing: {applicable: true, usable: false}});
    assert.equal((await refreshPull(args(), plain)).status, 'refreshed');
    assert.equal(plain.seen.standings.length, ci === diff ? 1 : 0);
    assert.equal(changes(w).filter(call => call.startsWith('merge ')).length, 1);
  }
});

test('under binding "diff" a refresh that merged the base and then has no requirement leaves the branch as it found it (scripted git)', async t => {
  const w = script(t, world({ci: JSON.stringify({local_review: {binding: 'diff'}}), patches: {before: PATCH(), after: PATCH('+c')}}));
  readStub = () => {throw new Error('No accepted review is recorded here, so there is no requirement to default to; pass --request-file');};
  const dependencies = stubs(w);
  await assert.rejects(refreshPull(args({'request-file': undefined}), dependencies), /requirement/);
  assert.equal(w.head, PULL_HEAD);
  assert.ok(w.calls.includes(`reset --quiet --hard ${PULL_HEAD}`));
  assert.deepEqual([...dependencies.seen.reviews, ...dependencies.seen.publishes], []);
});

test('an unchanged-diff push re-pins a stale compatibility declaration in the same push when that is the whole repair (scripted git)', async t => {
  const w = script(t, world({ci: JSON.stringify({local_review: {binding: 'diff'}})}));
  const files = {[compat.MANIFEST]: true, [compat.DECLARATIONS]: true};
  t.mock.method(fs, 'existsSync', filename => filename.startsWith(DIRECTORY) ? Boolean(files[path.relative(DIRECTORY, filename)]) : true);
  t.mock.method(fs, 'rmSync', () => {});
  t.mock.method(fs, 'readdirSync', () => ['old.json', 'new.json']);
  const states = [{problems: ['old.json pins stale content of src/a.cjs'], staleProblems: 1, undeclared: [], stale: ['old.json'], changed: new Map([['src/a.cjs', {}]]),
    declarations: [{name: 'old.json', decision: 'compatible', changes: [{path: 'src/a.cjs'}]}]}, {problems: [], undeclared: []}];
  t.mock.method(compat, 'inspect', () => states.shift());
  t.mock.method(compat, 'declare', () => {});
  const result = await refreshPull(args(), stubs(w));
  assert.equal(result.status, 'updated'); assert.equal(result.declaration, 're-pinned');
  assert.match(result.note, /The merge changed a declared semantic file, so the compatible compatibility declaration was re-pinned to the merged content in the same push \(old\.json replaced by new\.json\)$/);
  assert.deepEqual(changes(w).slice(-3), ['add --all -- compat/declarations',
    'commit --quiet -m chore(compat): re-pin the compatibility declaration after merging origin/main', 'push origin HEAD:refs/heads/feature']);
});

test('the compatibility re-pin applies only to a repository with the tooling and refuses every finding it cannot provably repair (scripted)', t => {
  const w = script(t, world());
  const present = new Set();
  t.mock.method(fs, 'existsSync', filename => present.has(path.relative(DIRECTORY, filename)));
  const removed = []; t.mock.method(fs, 'rmSync', filename => removed.push(path.basename(filename)));
  t.mock.method(fs, 'readdirSync', () => ['new.json', 'kept.json']);
  let states = [];
  t.mock.method(compat, 'inspect', () => states.shift());
  const declared = []; t.mock.method(compat, 'declare', (directory, decision) => declared.push(decision));
  const repin = () => repinDeclarations({directory: DIRECTORY, remoteBase: 'origin/main', head: PULL_HEAD});
  // Without a manifest, or without a declarations directory, nothing is read.
  assert.equal(repin(), null);
  present.add(compat.MANIFEST);
  assert.equal(repin(), null);
  present.add(compat.DECLARATIONS);
  assert.equal(compat.inspect.mock.callCount(), 0);
  const declaration = (name, decision, ...paths) => ({name, decision, changes: paths.map(file => ({path: file}))});
  const state = change => ({problems: [], staleProblems: 0, undeclared: [], stale: [], changed: new Map(), declarations: [], ...change});
  states = [state()];
  assert.equal(repin(), null, 'a clean tree needs nothing');
  const refuses = (given, pattern) => {states = given; assert.throws(repin, pattern);};
  const suffix = `Nothing was pushed; the merge commit remains in the local branch for you to inspect \\(git reset --hard ${PULL_HEAD} discards it\\)`;
  refuses([state({problems: ['a.json is not JSON'], staleProblems: 0})],
    new RegExp(`do not verify: it has problems besides stale content pins, so the base's change to a declared file is not folded yet or the tree needs a repair \\(a\\.json is not JSON\\)\\. ${suffix}`));
  refuses([state({undeclared: ['src/b.cjs']})], /an undeclared semantic change \(src\/b\.cjs\)/);
  refuses([state({problems: ['stale'], staleProblems: 1, stale: ['a.json'], declarations: [declaration('a.json', 'compatible', 'src/a.cjs')],
    changed: new Map([['src/a.cjs', {}], ['src/b.cjs', {}]])})], /the declared path set \(src\/a\.cjs\) differs from the pull request's changed semantic paths \(src\/a\.cjs, src\/b\.cjs\)/);
  refuses([state({problems: ['stale', 'stale'], staleProblems: 2, stale: ['a.json', 'b.json'],
    declarations: [declaration('a.json', 'compatible', 'src/a.cjs'), declaration('b.json', 'breaking', 'src/b.cjs'), declaration('kept.json', 'compatible', 'src/c.cjs')],
    changed: new Map([['src/b.cjs', {}], ['src/a.cjs', {}]])})], /the stale declarations carry mixed decisions \(breaking, compatible\)/);
  assert.deepEqual([removed, declared], [[], []]);
  const stale = state({problems: ['stale', 'stale'], staleProblems: 2, stale: ['a.json', 'b.json'],
    declarations: [declaration('a.json', 'compatible', 'src/a.cjs'), declaration('b.json', 'compatible', 'src/a.cjs', 'src/b.cjs'), declaration('kept.json', 'compatible', 'src/c.cjs')],
    changed: new Map([['src/b.cjs', {}], ['src/a.cjs', {}]])});
  // A re-pin that still fails its check keeps both commits and pushes nothing, whether the problem is a finding or undeclared.
  for (const after of [state({problems: ['new.json is malformed']}), state({undeclared: ['src/c.cjs']})]) {
    refuses([stale, after], new RegExp(`Re-pinning the compatibility declaration after merging origin/main left the tree failing its check \\(${[...after.problems, ...after.undeclared].join('; ').replace(/\./g, '\\.')}\\)\\. Nothing was pushed; the merge and re-pin commits remain`));
  }
  states = [stale, state()];
  assert.deepEqual(repin(), {decision: 'compatible', removed: ['a.json', 'b.json'], added: ['new.json']});
  assert.deepEqual(declared, ['compatible', 'compatible', 'compatible']);
  assert.deepEqual(removed, ['a.json', 'b.json', 'a.json', 'b.json', 'a.json', 'b.json']);
  assert.ok(w.calls.length > 0);
});

test('the merge, resume and binding helpers read exactly what git reports (scripted git)', t => {
  const w = script(t, world({parents: `${MERGED} ${PULL_HEAD} ${FORK_POINT}`, ancestors: new Set([`${FORK_POINT}>origin/main`])}));
  assert.equal(resumable({directory: DIRECTORY, head: MERGED, pullHead: PULL_HEAD, remoteBase: 'origin/main'}), true);
  assert.equal(resumable({directory: DIRECTORY, head: MERGED, pullHead: LOCAL, remoteBase: 'origin/main'}), false);
  w.parents = `${MERGED} ${PULL_HEAD}`;
  assert.equal(resumable({directory: DIRECTORY, head: MERGED, pullHead: PULL_HEAD, remoteBase: 'origin/main'}), false);
  w.ci = '{not json';
  assert.equal(bindsDiff(DIRECTORY, 'origin/main'), false);
  w.ci = JSON.stringify({local_review: {binding: 'diff'}});
  assert.equal(bindsDiff(DIRECTORY, 'origin/main'), true);
  merge({directory: DIRECTORY, remoteBase: 'origin/main', branch: 'feature'});
  assert.equal(w.head, MERGED);
});

test('the local normalized diff names a rename by both paths, reads literal paths and gives a change that shows no text an empty patch (scripted git)', t => {
  const answers = {status: 'A\0src/café.js\0M\0src/[ab].js\0D\0src/gone.js\0R087\0src/old.js\0src/new.js\0', patches: {}};
  const seen = [];
  t.mock.method(cp, 'execFileSync', (program, given) => {
    assert.equal(program, 'git');
    const rest = given.slice(2);
    if (rest.includes('--name-status')) {
      assert.deepEqual(rest, ['-c', 'core.quotePath=false', 'diff', '-z', '--name-status', '-M', 'from', 'to']);
      return answers.status;
    }
    assert.deepEqual(rest.slice(0, 8), ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '-M', 'from', 'to', '--']);
    seen.push(rest.slice(8));
    return answers.patches[rest.at(-1)] ?? `diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+${rest.at(-1)}\n`;
  });
  const first = localDiff(DIRECTORY, 'from', 'to');
  assert.deepEqual(seen, [['src/café.js'], ['src/[ab].js'], ['src/gone.js'], ['src/old.js', 'src/new.js']]);
  assert.equal(localDiff(DIRECTORY, 'from', 'to'), first, 'the same revisions give the same digest');
  // A change git shows without a hunk (a mode change, an empty file) still counts, with an empty patch.
  answers.patches['src/gone.js'] = 'diff --git a/src/gone.js b/src/gone.js\ndeleted file mode 100644\n';
  const empty = localDiff(DIRECTORY, 'from', 'to');
  assert.notEqual(empty, first);
  // The previous path of a rename is part of what the digest covers.
  answers.status = answers.status.replace('src/old.js', 'src/elsewhere.js');
  assert.notEqual(localDiff(DIRECTORY, 'from', 'to'), empty);
  // An empty comparison is the digest of no entries.
  answers.status = '';
  assert.equal(localDiff(DIRECTORY, 'from', 'to'), require('./receipt-patch.cjs').diffDigest([]));
});
