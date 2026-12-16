'use strict';
// Unit tests: every model request is an injected mock; no provider, network, database or filesystem write is touched.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {planWiki} = require('../src/wiki.cjs');

const LIMIT = 1000000;
const identity = {repository: 'example/monorepo', source_sha: 'a'.repeat(40), wiki_base_sha: 'b'.repeat(40), deployment_run_id: 9};
const wiki = {'Home.md': '# Home\n'};
const lineText = (name, number, width = 99) => `${name} line ${number} `.padEnd(width, 'x');
const fileText = (name, lines) => Array.from({length: lines}, (_, index) => lineText(name, index + 1)).join('\n');
const stageOf = input => input.proposed_update ? 'review' : input.requested_page ? 'generate' : 'plan';
const sizeOf = request => Buffer.byteLength(request.messages[0].content) + Buffer.byteLength(request.messages[1].content);

// Records every captured request; `respond` returns the mocked model JSON for each stage.
function harness(respond) {
  const requests = [];
  const complete = async request => {
    requests.push(request);
    const input = JSON.parse(request.messages[1].content);
    return {content: JSON.stringify(respond(input, stageOf(input)))};
  };
  const stage = name => requests.filter(request => stageOf(JSON.parse(request.messages[1].content)) === name);
  return {requests, complete, stage};
}

const supportedReview = input => {
  const page = input.proposed_update[0].path;
  return {pages: {[page]: {source_id: Object.keys(input.source_evidence).at(-1), findings: '', supported: true}}};
};

test('a 2.5 MB repository completes, every request fits the cap, and every source file is reviewed', async () => {
  const source = Object.fromEntries(Array.from({length: 25}, (_, index) => {
    const name = `src/f${String(index + 1).padStart(2, '0')}.rs`;
    return [name, fileText(name, 1010)];
  }));
  assert.ok(Object.values(source).reduce((total, text) => total + Buffer.byteLength(text), 0) >= 2500000);
  const sections = [];
  const run = harness((input, stage) => {
    if (stage === 'plan') {
      sections.push(`Section ${sections.length + 1}`);
      return {pages: [{path: 'Home.md', reason: 'Index every section'}, {path: `${sections.at(-1)}.md`, reason: `Documents ${Object.keys(input.source).length} files`}]};
    }
    if (stage === 'generate') {
      if (input.requested_page === 'Home.md') return {path: 'Home.md', content: `# Home\n${sections.map(name => `[${name}](<${name}>)`).join(' ')}\n`};
      return {path: input.requested_page, content: `# ${input.requested_page}\n[Home](Home) Documents ${Object.keys(input.source).join(' ')}.`};
    }
    return supportedReview(input);
  });
  const result = await planWiki({identity, source, wiki, complete: run.complete});

  const planning = run.stage('plan');
  assert.ok(planning.length >= 3, 'a 2.5 MB repository cannot fit in one request');
  assert.deepEqual(result.updates.map(page => page.path).sort(), ['Home.md', ...sections.map(name => `${name}.md`)].sort());
  for (const request of run.requests) assert.ok(sizeOf(request) <= LIMIT, `request of ${sizeOf(request)} bytes exceeds the cap`);
  assert.ok(Math.max(...run.requests.map(sizeOf)) > 900000, 'batches are packed close to the cap');
  const reviewed = new Set(run.stage('review').flatMap(request => Object.keys(JSON.parse(request.messages[1].content).source_evidence)).map(id => id.split(':L')[0]));
  assert.deepEqual([...reviewed].sort(), Object.keys(source).sort(), 'every source file reaches a factual review');
});

test('a finding from the last batch names its exact file:Lnumber and is corrected before publication', async () => {
  const target = 'src/f25.rs:L7';
  const source = Object.fromEntries(Array.from({length: 25}, (_, index) => {
    const name = `src/f${String(index + 1).padStart(2, '0')}.rs`;
    return [name, fileText(name, 1010)];
  }));
  const sections = [], planInputs = [];
  let reported = false;
  const run = harness((input, stage) => {
    if (stage === 'plan') {
      planInputs.push(input);
      sections.push(`Section ${sections.length + 1}`);
      return {pages: [{path: 'Home.md', reason: 'Index every section'}, {path: `${sections.at(-1)}.md`, reason: 'Documents the batch'}]};
    }
    if (stage === 'generate') {
      if (input.requested_page === 'Home.md') return {path: 'Home.md', content: `# Home\n${sections.map(name => `[${name}](<${name}>)`).join(' ')}\n`};
      const corrected = input.review_findings.length > 0 ? ' Corrected against the production source.' : '';
      return {path: input.requested_page, content: `# ${input.requested_page}\n[Home](Home) Documents the batch.${corrected}`};
    }
    const page = input.proposed_update[0].path;
    const lastPage = `${sections.at(-1)}.md`;
    if (page === lastPage && Object.hasOwn(input.source_evidence, target) && !reported) {
      reported = true;
      return {pages: {[page]: {source_id: target, findings: `The claim contradicts ${target}.`, supported: false}}};
    }
    return supportedReview(input);
  });
  const diagnostics = [];
  const result = await planWiki({identity, source, wiki, diagnostic: value => diagnostics.push(value), complete: run.complete});

  const lastPlan = planInputs.at(-1);
  assert.ok(Object.hasOwn(lastPlan.source, 'src/f25.rs'), 'the last batch holds the file named by the finding');
  const lastPage = `${sections.at(-1)}.md`;
  const firstReview = diagnostics.find(value => value.stage === 'factual-review');
  assert.equal(firstReview.review.pages[lastPage].source_id, target);
  assert.equal(firstReview.source_evidence[target], lineText('src/f25.rs', 7), 'the id names the true line in the full evidence map');
  const correction = run.stage('generate').find(request => {
    const input = JSON.parse(request.messages[1].content);
    return input.requested_page === lastPage && input.review_findings.length > 0;
  });
  assert.deepEqual(JSON.parse(correction.messages[1].content).review_findings, [`${lastPage}: The claim contradicts ${target}.`]);
  assert.ok(result.updates.find(page => page.path === lastPage).content.includes('Corrected'));
  for (const request of run.requests) assert.ok(sizeOf(request) <= LIMIT);
});

test('a file too large for one batch splits on line boundaries and keeps true path:Lnumber ids', async () => {
  const source = {'big.txt': fileText('big.txt', 25000)};
  const run = harness((input, stage) => {
    if (stage === 'plan') return {pages: [{path: 'Home.md', reason: 'Summarise the large file'}]};
    if (stage === 'generate') return {path: 'Home.md', content: '# Home\nThe large file is documented.'};
    return {pages: {'Home.md': {source_id: Object.keys(input.source_evidence).at(-1), findings: '', supported: true}}};
  });
  const result = await planWiki({identity, source, wiki, complete: run.complete});
  assert.equal(result.updates.length, 1);
  const planned = run.stage('plan');
  assert.ok(planned.length >= 3);
  for (const request of planned) {
    for (const key of Object.keys(JSON.parse(request.messages[1].content).source)) assert.match(key, /^big\.txt:L\d+-L\d+$/);
  }
  const ids = run.stage('review').flatMap(request => Object.keys(JSON.parse(request.messages[1].content).source_evidence));
  assert.equal(ids.length, 25000, 'every line is reviewed exactly once');
  assert.equal(new Set(ids).size, 25000);
  assert.ok(ids.includes('big.txt:L25000'));
  for (const request of run.requests) assert.ok(sizeOf(request) <= LIMIT);
});

test('a repository that fits one batch makes exactly one planning request and the same per-page requests as before', async () => {
  const source = {'README.md': '# Gateway\nAuth.\n', 'src/app.rs': 'fn main() {}\n'};
  const run = harness((input, stage) => {
    if (stage === 'plan') return {pages: [{path: 'Home.md', reason: 'Index the guide'}, {path: 'Guide.md', reason: 'Gateway guide'}]};
    if (stage === 'generate') {
      if (input.requested_page === 'Home.md') return {path: 'Home.md', content: '# Home\n[Guide](Guide)\n'};
      return {path: 'Guide.md', content: '# Guide\n[Home](Home) Gateway.\n'};
    }
    return {pages: {[input.proposed_update[0].path]: {source_id: 'README.md:L1', findings: '', supported: true}}};
  });
  const result = await planWiki({identity, source, wiki, complete: run.complete});
  assert.equal(result.updates.length, 2);
  const planned = run.stage('plan');
  assert.equal(planned.length, 1, 'one source request for planning');
  assert.deepEqual(JSON.parse(planned[0].messages[1].content).source, source);
  assert.equal(run.stage('generate').length, 2, 'one generation request per page');
  assert.equal(run.stage('review').length, 2, 'one review request per page');
  assert.equal(run.requests.length, 5);
  const everyId = ['README.md:L1', 'README.md:L2', 'README.md:L3', 'src/app.rs:L1', 'src/app.rs:L2'];
  for (const request of run.stage('review')) {
    assert.deepEqual(Object.keys(JSON.parse(request.messages[1].content).source_evidence), everyId, 'a single batch carries the full evidence map');
  }
});

test('an oversized single line fails loudly before any request and never describes truncation', async () => {
  const run = harness(() => ({pages: []}));
  await assert.rejects(planWiki({identity, source: {'big.md': 'x'.repeat(1000001)}, wiki, complete: run.complete}), error => {
    assert.match(error.message, /complete-context limit: big\.md:L1$/);
    assert.ok(!/truncat/i.test(error.message));
    assert.ok(!error.message.includes('xxxx'), 'the error never echoes source text');
    return true;
  });
  assert.equal(run.requests.length, 0, 'no provider request is made');
});

test('wiki pages that alone exhaust the request budget fail loudly before any request', async () => {
  const run = harness(() => ({pages: []}));
  await assert.rejects(planWiki({identity, source: {'README.md': 'Gateway.'}, wiki: {'Home.md': 'x'.repeat(995000)}, complete: run.complete}),
    /Wiki evidence exceeds the complete-context limit/);
  assert.equal(run.requests.length, 0);
});

test('a review request over the cap is refused before its provider call', async () => {
  const source = {'big.md': 'y'.repeat(900000)};
  const run = harness((input, stage) => {
    if (stage === 'plan') return {pages: [{path: 'Home.md', reason: 'Large page'}]};
    if (stage === 'generate') return {path: 'Home.md', content: 'x'.repeat(128000)};
    return supportedReview(input);
  });
  await assert.rejects(planWiki({identity, source, wiki, complete: run.complete}), /complete-context limit/);
  assert.equal(run.stage('review').length, 0, 'the over-cap review is never sent');
  for (const request of run.requests) assert.ok(sizeOf(request) <= LIMIT);
});

test('changed files are packed into the first batch, ahead of unchanged files', async () => {
  const source = {'a.txt': 'a'.repeat(600000), 'b.txt': 'b'.repeat(600000)};
  const firstPlanKeys = async changed => {
    const run = harness(() => ({pages: []}));
    const result = await planWiki({identity, source, wiki, changed, complete: run.complete});
    assert.deepEqual(result.updates, []);
    return run.stage('plan').map(request => Object.keys(JSON.parse(request.messages[1].content).source));
  };
  assert.deepEqual(await firstPlanKeys([]), [['a.txt'], ['b.txt']]);
  assert.deepEqual(await firstPlanKeys(['b.txt']), [['b.txt'], ['a.txt']]);
});

test('plans are unioned across batches, each page is rendered once from its first batch, and each batch reviews it', async () => {
  const source = {'a.txt': 'a'.repeat(600000), 'b.txt': 'b'.repeat(600000)};
  const run = harness((input, stage) => {
    if (stage === 'plan') {
      return Object.hasOwn(input.source, 'a.txt') ?
        {pages: [{path: 'Home.md', reason: 'home from a'}, {path: 'Shared.md', reason: 'first reason'}]} :
        {pages: [{path: 'Shared.md', reason: 'second reason'}, {path: 'Other.md', reason: 'other reason'}]};
    }
    if (stage === 'generate') {
      if (input.requested_page === 'Home.md') return {path: 'Home.md', content: '# Home\n[Shared](Shared) [Other](Other)\n'};
      return {path: input.requested_page, content: `# ${input.requested_page}\n[Home](Home) Documented.`};
    }
    return supportedReview(input);
  });
  const result = await planWiki({identity, source, wiki, complete: run.complete});
  assert.deepEqual(result.updates.map(page => page.path), ['Home.md', 'Shared.md', 'Other.md']);
  const generated = run.stage('generate').map(request => JSON.parse(request.messages[1].content));
  assert.deepEqual(generated.map(input => input.requested_page), ['Home.md', 'Shared.md', 'Other.md'], 'each page is rendered once');
  assert.deepEqual(generated[0].plan, [{path: 'Home.md', reason: 'home from a'}, {path: 'Shared.md', reason: 'first reason'}, {path: 'Other.md', reason: 'other reason'}]);
  assert.deepEqual(Object.keys(generated[1].source), ['a.txt'], 'Shared is rendered from the batch that first planned it');
  assert.deepEqual(Object.keys(generated[2].source), ['b.txt']);
  assert.equal(run.stage('review').length, 6, 'three pages, each reviewed against two batches');
});

test('the 20-page cap applies to the union of batch plans', async () => {
  const source = {'a.txt': 'a'.repeat(600000), 'b.txt': 'b'.repeat(600000)};
  const run = harness((input, stage) => {
    if (stage !== 'plan') throw new Error('no page should be generated');
    const prefix = Object.hasOwn(input.source, 'a.txt') ? 'P' : 'Q';
    return {pages: Array.from({length: 11}, (_, index) => ({path: `${prefix}${index + 1}.md`, reason: 'Batch page'}))};
  });
  await assert.rejects(planWiki({identity, source, wiki, complete: run.complete}), /Invalid wiki page plan/);
  assert.equal(run.stage('plan').length, 2);
  assert.equal(run.stage('generate').length, 0);
});
