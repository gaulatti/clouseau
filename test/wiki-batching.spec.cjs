'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
// Every provider transport validates the credential shape before its first request. Every request here is mocked.
process.env.DEEPSEEK_API_KEY ??= 'fictional-test-key';
const {planWiki} = require('../src/wiki.cjs');

const LIMIT = 1000000;
const identity = {repository: 'example/upload', source_sha: 'a'.repeat(40), wiki_base_sha: 'b'.repeat(40), deployment_run_id: 12};
const wiki = {'Home.md': '# Home\n[Guide](Guide)\n'};
const done = value => ({content: JSON.stringify(value)});
const inputOf = request => JSON.parse(request.messages[1].content);
const requestBytes = request => Buffer.byteLength(request.messages[0].content) + Buffer.byteLength(request.messages[1].content);
const kind = request => {
  const input = inputOf(request);
  return input.proposed_update ? 'review' : input.requested_page ? 'generate' : 'plan';
};
const moduleLine = (module, line, width) => `fn module_${module}_line_${line}() -> u32 { ${line} }`.padEnd(width, ' ');
// Synthetic repository: `files` modules of `lines` lines, each line `width` bytes.
const corpus = (files, lines, width) => Object.fromEntries(Array.from({length: files}, (_, index) => {
  const module = index + 1;
  return [`src/module-${String(module).padStart(2, '0')}.rs`,
    Array.from({length: lines}, (_, line) => moduleLine(module, line + 1, width)).join('\n')];
}));
const evidenceIds = source => Object.entries(source).flatMap(([file, text]) => text.split('\n').map((_, index) => `${file}:L${index + 1}`));

// A mocked model. Planning returns `plan(batch)`, generation renders `render(input)`, and each factual review supports
// the page unless `reject(input)` names a source id and its finding. Nothing reaches a provider.
function model({requests = [], plan = () => [{path: 'Guide.md', reason: 'Document the generated modules'}],
  render = () => '[Home](Home) Generated modules are documented.', reject = () => null} = {}) {
  let planned = 0;
  return async request => {
    requests.push(request);
    const input = inputOf(request);
    if (input.proposed_update) {
      const rejection = reject(input);
      return done(rejection ? {pages: {'Guide.md': {source_id: rejection.source_id, findings: rejection.findings, supported: false}}} :
        {pages: {'Guide.md': {source_id: Object.keys(input.source_evidence)[0], findings: '', supported: true}}});
    }
    if (input.requested_page) return done({path: 'Guide.md', content: render(input)});
    return done({pages: plan(planned++, input)});
  };
}

test('a 2,500,000-byte repository completes in size batches, reviews every source and keeps every request within the cap', async () => {
  const source = corpus(25, 2000, 50);
  assert.ok(Buffer.byteLength(Object.values(source).join('')) >= 2500000);
  const requests = [];
  const result = await planWiki({identity, source, wiki, complete: model({requests})});
  assert.deepEqual(result.updates.map(page => page.path), ['Guide.md']);
  assert.ok(requests.every(request => requestBytes(request) <= LIMIT), 'each captured request, system plus user, is within the cap');
  const planning = requests.filter(request => kind(request) === 'plan');
  const reviews = requests.filter(request => kind(request) === 'review');
  assert.ok(planning.length >= 3, 'a 2.5 MB repository needs several planning batches');
  assert.equal(reviews.length, planning.length, 'the one page is reviewed against every batch');
  assert.deepEqual(new Set(planning.flatMap(request => Object.keys(inputOf(request).source))).size, 25, 'every source file is planned');
  // Every source line is reviewed: the evidence of the review requests covers the complete source map exactly.
  const reviewed = reviews.flatMap(request => Object.keys(inputOf(request).source_evidence));
  assert.deepEqual(reviewed.sort(), evidenceIds(source).sort());
  // The page is rendered once, from the first batch that planned it.
  const generated = requests.filter(request => kind(request) === 'generate');
  assert.equal(generated.length, 1);
  assert.deepEqual(Object.keys(inputOf(generated[0]).source), Object.keys(inputOf(planning[0]).source));
});

test('a finding from the last batch names the correct file:Lnumber in the full source map', async () => {
  const source = corpus(25, 2000, 50);
  const requests = [], diagnostics = [];
  const reject = 'src/module-25.rs:L2000';
  await assert.rejects(planWiki({identity, source, wiki, allowCorrection: false, diagnostic: value => diagnostics.push(value),
    complete: model({requests, reject: input => Object.hasOwn(input.source_evidence, reject) ? {source_id: reject, findings: 'Final batch claim is stale.'} : null})}),
  /did not support/);
  const reviews = requests.filter(request => kind(request) === 'review');
  assert.ok(Object.hasOwn(inputOf(reviews.at(-1)).source_evidence, reject), 'the last batch holds the rejected line');
  assert.ok(reviews.slice(0, -1).every(request => !Object.hasOwn(inputOf(request).source_evidence, reject)));
  const [first] = diagnostics;
  const items = first.review.pages['Guide.md'].batches;
  assert.equal(items.length, reviews.length, 'one verdict per batch for the one page');
  assert.deepEqual(items.at(-1), {source_id: reject, findings: 'Final batch claim is stale.', supported: false});
  assert.ok(items.slice(0, -1).every(item => item.supported));
  assert.equal(first.source_evidence[reject], moduleLine(25, 2000, 50));
});

test('a repository that fits one request makes exactly one source request per stage', async () => {
  const source = {'src/app.rs': 'fn accepts_upload() {}', 'README.md': '# Upload gateway'};
  const requests = [];
  const result = await planWiki({identity, source, wiki, complete: model({requests})});
  assert.equal(result.updates.length, 1);
  assert.deepEqual(requests.map(kind), ['plan', 'generate', 'review']);
  assert.deepEqual(inputOf(requests[0]).source, source);
  assert.deepEqual(inputOf(requests[2]).source_evidence, {'src/app.rs:L1': 'fn accepts_upload() {}', 'README.md:L1': '# Upload gateway'});
});

test('a repository near the request limit that fits one request is still one batch', async () => {
  const source = {'README.md': 's'.repeat(900000)};
  const requests = [];
  await planWiki({identity, source, wiki, complete: model({requests})});
  assert.deepEqual(requests.map(kind), ['plan', 'generate', 'review']);
  assert.ok(requests.every(request => requestBytes(request) <= LIMIT));
});

test('a single line that cannot fit a batch fails loudly before any request and nothing is truncated', async () => {
  let calls = 0;
  const complete = async () => {calls++; return done({pages: []});};
  await assert.rejects(planWiki({identity, source: {'big.txt': 'x'.repeat(LIMIT + 1)}, wiki, complete}), /complete-context limit/);
  await assert.rejects(planWiki({identity, source: {'a.md': 'short', 'big.txt': 'x'.repeat(LIMIT + 1)}, wiki, complete}),
    /big\.txt:L1 exceeds the complete-context limit; nothing is truncated/);
  assert.equal(calls, 0);
});

test('a line that fits the whole repository but not one batch share fails loudly instead of being truncated', async () => {
  let calls = 0;
  const complete = async () => {calls++; return done({pages: []});};
  await assert.rejects(planWiki({identity, source: {'big.md': 'x'.repeat(900000), 'other.md': 'y'.repeat(200000)}, wiki, complete}),
    /big\.md:L1 exceeds the complete-context limit/);
  assert.equal(calls, 0);
});

test('a file larger than one batch splits on line boundaries and keeps every path:Lnumber id', async () => {
  const text = Array.from({length: 50}, (_, index) => `line ${index + 1} `.padEnd(50000, 'z')).join('\n');
  const source = {'src/big.rs': text};
  const requests = [];
  const result = await planWiki({identity, source, wiki, complete: model({requests})});
  assert.equal(result.updates.length, 1);
  assert.ok(requests.every(request => requestBytes(request) <= LIMIT));
  const planning = requests.filter(request => kind(request) === 'plan');
  assert.ok(planning.length > 1, 'the oversized file is split across batches');
  assert.equal(planning.map(request => inputOf(request).source['src/big.rs']).join('\n'), text, 'the parts rebuild the file exactly');
  const reviewed = requests.filter(request => kind(request) === 'review').flatMap(request => Object.keys(inputOf(request).source_evidence));
  assert.deepEqual(reviewed, Array.from({length: 50}, (_, index) => `src/big.rs:L${index + 1}`));
});

test('diff-touched files are packed first and any other touched name is ignored', async () => {
  const source = corpus(25, 2000, 50);
  const requests = [];
  await planWiki({identity, source, wiki, touched: ['src/module-25.rs', 'src/absent.rs'], complete: model({requests})});
  assert.equal(Object.keys(inputOf(requests[0]).source)[0], 'src/module-25.rs');
  await assert.rejects(planWiki({identity, source: {}, wiki, touched: [null], complete: model()}), /Invalid wiki touched sources/);
});

test('batch plans are unioned: the first reason is kept for a duplicate path', async () => {
  const source = corpus(25, 2000, 50);
  const requests = [];
  await planWiki({identity, source, wiki, complete: model({requests, plan: index => [{path: 'Guide.md', reason: index === 0 ? 'first batch' : 'later batch'}]})});
  const generated = requests.filter(request => kind(request) === 'generate');
  assert.equal(generated.length, 1);
  assert.deepEqual(inputOf(generated[0]).plan, [{path: 'Guide.md', reason: 'first batch'}]);
});

test('the twenty-page cap applies to the union of batch plans', async () => {
  const source = corpus(25, 2000, 50);
  const requests = [];
  await assert.rejects(planWiki({identity, source, wiki, complete: model({requests, plan: index => Array.from({length: 5}, (_, page) => ({path: `Page-${index}-${page}.md`, reason: 'unique'}))})}),
    /Invalid wiki page plan/);
  assert.ok(requests.filter(request => kind(request) === 'plan').length >= 5);
  assert.equal(requests.filter(request => kind(request) === 'generate').length, 0, 'no page is rendered from an invalid union');
});

test('a finding in one batch rejects the page, and the correction is reviewed against every batch again', async () => {
  const source = corpus(25, 2000, 50);
  const requests = [];
  const result = await planWiki({identity, source, wiki, complete: model({requests,
    render: input => input.review_findings.length ? '[Home](Home) Corrected modules are documented.' : '[Home](Home) Generated modules are documented.',
    reject: input => input.proposed_update[0].content.includes('Generated') && Object.hasOwn(input.source_evidence, 'src/module-01.rs:L1') ?
      {source_id: 'src/module-01.rs:L1', findings: 'First batch: the claim is not supported.'} : null})});
  assert.match(result.updates[0].content, /Corrected/);
  const planning = requests.filter(request => kind(request) === 'plan').length;
  assert.equal(requests.filter(request => kind(request) === 'review').length, 2 * planning, 'each revision is reviewed against every batch');
  assert.deepEqual(inputOf(requests.filter(request => kind(request) === 'generate')[1]).review_findings, ['Guide.md: First batch: the claim is not supported.']);
});

test('invalid batch planning and generation are refused before any page is published', async () => {
  const source = corpus(25, 2000, 50);
  await assert.rejects(planWiki({identity, source, wiki, complete: model({plan: index => index === 0 ? [{path: 'Guide.md', reason: ''}] : []})}), /Invalid wiki planned page/);
});
