'use strict';

const {requestWiki} = require('./provider.cjs');
const assert = (condition, message) => {if (!condition) throw new Error(message);};
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
// The named fields are required; a field nobody asked for is ignored and never published (gaulatti/ariston#217).
const present = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && keys.every(key => Object.hasOwn(value, key));
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const pageName = value => typeof value === 'string' &&
  /^[A-Za-z0-9_][A-Za-z0-9 _-]{0,99}\.md$/.test(value) && value.toLowerCase() !== 'agents.md';
const slug = value => value.replace(/\.md$/i, '').replace(/ /g, '-').toLowerCase();

function validateConfig(config) {
  assert(exact(config, ['version', 'source_paths', 'deployment_workflow', 'deployment_job', 'wiki_branch']), 'Invalid wiki configuration');
  assert(config.version === 1 && Array.isArray(config.source_paths) && config.source_paths.length > 0 &&
    config.source_paths.length <= 50 && new Set(config.source_paths).size === config.source_paths.length, 'Invalid wiki source paths');
  for (const name of config.source_paths) {
    assert(typeof name === 'string' && name.length <= 200 && !name.startsWith('/') && !name.includes('..') &&
      !name.includes('\\') && !/[\x00-\x1f]/.test(name) && name.length > 0, 'Unsafe wiki source path');
  }
  assert(typeof config.deployment_workflow === 'string' && typeof config.deployment_job === 'string' &&
    typeof config.wiki_branch === 'string' && /^[A-Za-z0-9_-]+\.ya?ml$/.test(config.deployment_workflow) &&
    /^[A-Za-z0-9_-]+$/.test(config.deployment_job) && /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(config.wiki_branch), 'Invalid wiki deployment boundary');
  return config;
}

function validateIdentity(identity) {
  assert(typeof identity.repository === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(identity.repository) &&
    sha(identity.source_sha) && sha(identity.wiki_base_sha) && Number.isSafeInteger(identity.deployment_run_id) &&
    identity.deployment_run_id > 0, 'Invalid wiki update identity');
}

function pageLinks(content) {
  const blocks = content.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '');
  assert(!/^\s*(?:```|~~~)/m.test(blocks), 'Unclosed documentation code fence');
  const text = blocks.replace(/`[^`\n]*`/g, '');
  assert(!/\[\[|(?<!!)\[[^\]\n]*\]\[[^\]\n]*\]|<a\b/i.test(text), 'Use inline Markdown links in generated wiki pages');
  const links = [...text.matchAll(/(?<!!)\[[^\]\n]+\]\((?:<([^>\n]+)>|([^\s)\n]+))\)/g)];
  assert(links.length === [...text.matchAll(/(?<!!)\[[^\]\n]+\]\(/g)].length, 'Unsupported documentation link syntax');
  return links.map(match => match[1] || match[2])
    .filter(target => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target))
    .map(target => slug(decodeURIComponent(target.split('#')[0])));
}

function validateBundle(bundle, expected, wiki) {
  assert(present(bundle, ['version', 'repository', 'source_sha', 'wiki_base_sha', 'deployment_run_id', 'updates']), 'Invalid wiki update schema');
  validateIdentity(bundle);
  assert(bundle.version === 1 && ['repository', 'source_sha', 'wiki_base_sha', 'deployment_run_id'].every(key => bundle[key] === expected[key]), 'Wiki update identity does not match this deployment');
  assert(Array.isArray(bundle.updates) && bundle.updates.length <= 20, 'Invalid wiki page count');
  const paths = new Set();
  for (const page of bundle.updates) {
    assert(present(page, ['path', 'content']) && pageName(page.path) && !paths.has(page.path), 'Unsafe or duplicate wiki page');
    assert(typeof page.content === 'string' && page.content.trim().length > 0 && Buffer.byteLength(page.content) <= 128000 &&
      !page.content.includes('\0'), 'Invalid wiki page content');
    paths.add(page.path);
  }
  assert(Buffer.byteLength(JSON.stringify(bundle)) <= 512000, 'Wiki update exceeds the complete-publication limit');
  const pages = {...wiki, ...Object.fromEntries(bundle.updates.map(page => [page.path, page.content]))};
  assert(typeof pages['Home.md'] === 'string', 'An initialized wiki Home page is required');
  const available = new Map(Object.keys(pages).map(name => [slug(name), name]));
  assert(available.size === Object.keys(pages).length, 'Ambiguous wiki page names');
  const graph = new Map();
  for (const [name, body] of Object.entries(pages)) {
    const links = pageLinks(body);
    assert(links.every(target => available.has(target)), 'Broken internal wiki page link');
    graph.set(slug(name), links);
  }
  const reachable = new Set(['home', '_sidebar', '_footer']);
  const queue = [...reachable];
  for (const current of queue) {
    for (const target of graph.get(current) || []) {
      if (!reachable.has(target)) {reachable.add(target); queue.push(target);}
    }
  }
  assert(bundle.updates.every(page => Object.hasOwn(wiki, page.path) || reachable.has(slug(page.path))), 'New wiki pages must be linked from Home or navigation');
  return bundle;
}

const objectSchema = properties => ({type: 'object', additionalProperties: false, required: Object.keys(properties), properties});
const textSchema = {type: 'string'};
const planSchema = objectSchema({pages: {type: 'array', items: objectSchema({path: {type: 'string', pattern: '^[A-Za-z0-9_][A-Za-z0-9 _-]{0,99}\\.md$'}, reason: {type: 'string', pattern: '^\\S[^\\r\\n]{0,999}$'}})}});
const reviewSchema = (pages, source) => {
  const paths = Object.keys(source).map(file => file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const sourceId = {type: 'string', pattern: `^(?:${paths.join('|')}):L[1-9][0-9]*$`};
  return objectSchema({pages: objectSchema(Object.fromEntries(pages.map(page => [page.path, objectSchema({source_id: sourceId, findings: {type: 'string', pattern: '^[\\s\\S]{0,2000}$'}, supported: {type: 'boolean'}})])))});
};

const RULES = require('node:fs').readFileSync(require('node:path').join(__dirname, '../policy/wiki-maintenance.md'), 'utf8');

// Every model request, system plus user, is held to this many bytes. Nothing is trimmed to fit it.
const LIMIT = 1000000;
// A batch leaves this much room under the limit for what a request adds beyond its source evidence: the page under
// review (at most 128000 bytes), the plan and the findings. It applies only when the repository is split into batches.
const HEADROOM = 160000;
const CAP = LIMIT - HEADROOM;
const PLAN_INSTRUCTION = 'Return {"pages":[{"path":"Page.md","reason":"evidence-based reason"}]} planning all necessary page changes. Use flat Markdown filenames, and list each path exactly once with a concise nonblank reason. Use an empty pages array when documentation already matches. Include navigation updates for new pages.';
const REVIEW_INSTRUCTION = 'Audit the ONE proposed page in full, including every retained claim, against current production control flow. Existing wiki prose may be stale. Trace authentication and HTTP statuses; shared HTTP/FTP upload paths and protocol exclusivity; refresh, terminal denial, and retry budgets; durable acknowledgement; configuration selection and storage persistence. Actively look for contradictions rather than summarizing the edit. Use other_proposed_pages only for consistency; return a verdict for this page alone. Select ONE relevant nonblank source_id, write findings containing ONLY unresolved false or unsupported claims (empty string if none), then decide supported LAST. Never list supported statements or audit commentary in findings. Set supported true exactly when findings is empty. Copy source IDs exactly, including the complete repository-relative path, not a shortened basename.';
const generateInstruction = path => `Return exactly {"path":${JSON.stringify(path)},"content":"complete Markdown page"}. Generate only this one requested page, consistently with the shared plan and previously generated pages. Preserve existing wording except claims that must change. When review_findings are supplied, correct the actual unsupported claims using production source, not by changing their labels or ignoring the review.`;
// The system message of every request: rules, the stage instruction and the envelope contract. The second format
// attempt names the previous failure, so it is the longer of the two and is the one budgeted.
const system = (instruction, formatAttempt = 1) => `${RULES}\n${instruction}\nReturn exactly ONE JSON object. Escape Markdown line breaks inside the content string. Do not append another object, prose, or code fences outside the JSON. ${formatAttempt === 2 ? 'The previous envelope was not valid JSON; regenerate the exact requested object from the same evidence.' : ''}`;
const bytes = text => Buffer.byteLength(text);
const json = value => Buffer.byteLength(JSON.stringify(value));
const evidenceId = (file, line) => `${file}:L${line}`;

// Size-based batching of source evidence. Whole files are packed greedily in order, diff-touched files first; a file that
// cannot fit a batch on its own is split on line boundaries, and every part keeps its global path:Lnumber identities.
// Batch sizes are measured against the planning, generation and factual-review requests each batch produces. A
// repository that fits one request as a whole is one batch, exactly as before; nothing is ever truncated.
function planBatches({identity, source, wiki, touched, sourceEvidence}) {
  // The longest system message of each stage; a generated page path is at most 100 characters plus ".md".
  const planSystem = bytes(system(PLAN_INSTRUCTION, 2));
  const generateSystem = bytes(system(generateInstruction('A'.repeat(100) + '.md'), 2));
  const reviewSystem = bytes(system(REVIEW_INSTRUCTION, 2));
  if (Math.max(planSystem, generateSystem) + json({identity, source, wiki}) <= LIMIT &&
    reviewSystem + json({identity, source_evidence: sourceEvidence, wiki}) <= LIMIT) return [{source, evidence: sourceEvidence}];
  // Fixed bytes of the user JSON (its braces excluded): the source and evidence objects are added to these.
  const sourceBase = json({identity, source: {}, wiki}) - 2;
  const evidenceBase = json({identity, source_evidence: {}, wiki}) - 2;
  // A JSON object of `count` entries occupying `entries` bytes, braces and commas included.
  const objectBytes = (entries, count) => 2 + entries + Math.max(count - 1, 0);
  const within = state => planSystem + sourceBase + objectBytes(state.srcBytes, state.srcCount) <= CAP &&
    generateSystem + sourceBase + objectBytes(state.srcBytes, state.srcCount) <= CAP &&
    reviewSystem + evidenceBase + objectBytes(state.evBytes, state.evCount) <= CAP;
  // prefix[i] holds the bytes of the first i evidence entries of the file, so any run of lines is an O(1) sum.
  const measure = (name, text) => {
    const lines = text.split('\n');
    const prefix = [0];
    lines.forEach((line, index) => prefix.push(prefix[index] + json(evidenceId(name, index + 1)) + 1 + json(line)));
    return {name, lines, prefix};
  };
  const grow = (state, info, start, count) => ({
    srcBytes: state.srcBytes + json(info.name) + 1 + json(info.lines.slice(start, start + count).join('\n')),
    srcCount: state.srcCount + 1,
    evBytes: state.evBytes + info.prefix[start + count] - info.prefix[start],
    evCount: state.evCount + count,
  });
  const add = (batch, info, start, count) => {
    Object.assign(batch, grow(batch, info, start, count));
    batch.parts.push({info, start, count});
  };
  const empty = () => ({parts: [], srcBytes: 0, srcCount: 0, evBytes: 0, evCount: 0});
  const largestFit = (batch, info, start) => {
    let low = 0, high = info.lines.length - start;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (within(grow(batch, info, start, middle))) low = middle; else high = middle - 1;
    }
    return low;
  };
  const touchedSet = new Set(touched);
  const names = Object.keys(source);
  const order = [...names.filter(name => touchedSet.has(name)), ...names.filter(name => !touchedSet.has(name))];
  const batches = [];
  let current = empty();
  for (const name of order) {
    const info = measure(name, source[name]);
    const total = info.lines.length;
    if (within(grow(current, info, 0, total))) {add(current, info, 0, total); continue;}
    if (current.parts.length > 0 && within(grow(empty(), info, 0, total))) {
      batches.push(current);
      current = empty();
      add(current, info, 0, total);
      continue;
    }
    for (let start = 0; start < total;) {
      const count = largestFit(current, info, start);
      if (count > 0) {add(current, info, start, count); start += count; continue;}
      assert(current.parts.length > 0, `Wiki source line ${evidenceId(name, start + 1)} exceeds the complete-context limit; nothing is truncated`);
      batches.push(current);
      current = empty();
    }
  }
  if (current.parts.length > 0) batches.push(current);
  return batches.map(batch => {
    const batchSource = {}, evidence = {};
    for (const {info, start, count} of batch.parts) {
      batchSource[info.name] = info.lines.slice(start, start + count).join('\n');
      info.lines.slice(start, start + count).forEach((line, offset) => {evidence[evidenceId(info.name, start + offset + 1)] = line;});
    }
    return {source: batchSource, evidence};
  });
}

// One verdict per page: supported only when every batch supports it; findings from every batch are kept.
const combineReviews = items => ({
  supported: items.every(item => item.supported),
  findings: items.map(item => item.findings.trim()).filter(Boolean).join('\n'),
  source_id: (items.find(item => !item.supported) || items[0]).source_id,
});

async function planWiki({identity, source, wiki, complete = requestWiki, report = () => {}, diagnostic = () => {}, allowCorrection = true, touched = []}) {
  validateIdentity(identity);
  assert(Array.isArray(touched) && touched.every(name => typeof name === 'string'), 'Invalid wiki touched sources');
  // Controller-owned source references preserve exact text, including blank
  // lines. The model selects an existing line ID; it never retypes a quotation.
  const sourceEvidence = Object.fromEntries(Object.entries(source).flatMap(([file, content]) =>
    content.split('\n').map((line, index) => [evidenceId(file, index + 1), line])));
  const ask = async (instruction, evidence, schema, model = 'deepseek-flash') => {
    const content = JSON.stringify(evidence);
    // A malformed JSON envelope is a transport-format failure, not a review
    // decision. Regenerate once from the same evidence; never trim or accept
    // a prefix, and never retry schema, link, scope, or deployment failures.
    for (let formatAttempt = 1; formatAttempt <= 2; formatAttempt++) {
      const messages = [{role: 'system', content: system(instruction, formatAttempt)}, {role: 'user', content}];
      // The complete captured request, system plus user, is bounded; an oversized request fails loudly.
      assert(bytes(messages[0].content) + bytes(messages[1].content) <= LIMIT, 'Wiki request exceeds the complete-context limit');
      const result = await complete({report, schema, model, messages});
      assert(!result.failure, 'Wiki model completion failed; nothing will be published');
      try {return JSON.parse(result.content);}
      catch {
        report(`Wiki generation JSON envelope invalid (attempt ${formatAttempt}/2)`);
      }
    }
    throw new Error('Wiki model returned invalid JSON twice; nothing will be published');
  };
  const batches = planBatches({identity, source, wiki, touched, sourceEvidence});
  if (batches.length > 1) report(`Wiki source evidence split into ${batches.length} batches`);
  // Planning runs once per batch. The pages are unioned (the first reason kept for a duplicate path), and each page is
  // rendered from the first batch that planned it.
  const pages = new Map(), pageBatch = new Map();
  for (const batch of batches) {
    const manifest = await ask(PLAN_INSTRUCTION, {identity, source: batch.source, wiki}, planSchema);
    const checkPlan = (condition, message) => {
      if (!condition) diagnostic({version: 1, identity, revision: 0, stage: 'planning', plan: manifest});
      assert(condition, message);
    };
    checkPlan(exact(manifest, ['pages']) && Array.isArray(manifest.pages) && manifest.pages.length <= 20, 'Invalid wiki page plan');
    const names = new Set();
    for (const page of manifest.pages) {
      checkPlan(exact(page, ['path', 'reason']) && pageName(page.path) && !names.has(page.path) && typeof page.reason === 'string' &&
        page.reason.trim().length > 0 && page.reason.length <= 1000, 'Invalid wiki planned page');
      names.add(page.path);
      if (!pages.has(page.path)) {pages.set(page.path, page); pageBatch.set(page.path, batch);}
    }
    checkPlan(pages.size <= 20, 'Invalid wiki page plan');
  }
  const manifest = {pages: [...pages.values()]};
  report(`Wiki generation planned ${manifest.pages.length} pages`);
  const generate = async (previous = [], findings = []) => {
    const updates = [];
    for (const page of manifest.pages) {
      const pageFindings = findings.filter(finding => finding.startsWith(`${page.path}: `));
      if (previous.length > 0 && pageFindings.length === 0) {
        updates.push(previous.find(value => value.path === page.path));
        report(`Wiki generation preserved unchanged page ${updates.length}/${manifest.pages.length}`);
        continue;
      }
      const rendered = await ask(generateInstruction(page.path), {identity, source: pageBatch.get(page.path).source, wiki, plan: manifest.pages, requested_page: page.path, proposed_pages: updates, previous_update: previous, review_findings: pageFindings}, objectSchema({path: {type: 'string', enum: [page.path]}, content: textSchema}));
      assert(rendered.path === page.path, 'Model returned a different wiki page');
      updates.push(rendered);
      report(`Wiki generation completed page ${updates.length}/${manifest.pages.length}`);
    }
    return updates;
  };
  const reviewUpdate = async (updates, revision) => {
    // Every page is reviewed against every batch, so each claim is checked against all of the source.
    const reviews = new Map();
    for (const page of updates) {
      const items = [];
      for (const batch of batches) {
        const checked = await ask(REVIEW_INSTRUCTION, {identity, source_evidence: batch.evidence, wiki, proposed_update: [page], other_proposed_pages: updates.filter(other => other.path !== page.path)}, reviewSchema([page], batch.source), 'deepseek-v4-pro');
        if (!exact(checked, ['pages']) || !exact(checked.pages, [page.path])) {
          diagnostic({version: 1, identity, revision, stage: 'factual-review', updates, review: checked, source_evidence: sourceEvidence});
          throw new Error('Invalid wiki factual review');
        }
        items.push(checked.pages[page.path]);
      }
      reviews.set(page.path, items);
      report(`Wiki factual review completed page ${reviews.size}/${updates.length}`);
    }
    diagnostic({version: 1, identity, revision, stage: 'factual-review', updates, review: {pages: Object.fromEntries([...reviews].map(([path, items]) => [path, items.length === 1 ? items[0] : {batches: items}]))}, source_evidence: sourceEvidence});
    const paths = updates.map(page => page.path);
    const findings = [];
    for (const page of paths) {
      const items = reviews.get(page);
      for (const item of items) {
        assert(exact(item, ['source_id', 'findings', 'supported']) && typeof item.supported === 'boolean' &&
          typeof item.findings === 'string' && item.findings.length <= 2000, 'Invalid wiki factual review');
        assert(typeof item.source_id === 'string' && Object.hasOwn(sourceEvidence, item.source_id) &&
          sourceEvidence[item.source_id].trim().length > 0, 'Wiki factual review requires exact source evidence');
        assert(item.supported === (item.findings.trim().length === 0), 'Wiki factual verdict contradicts page findings');
      }
      const finding = combineReviews(items).findings;
      if (finding) findings.push(`${page}: ${finding}`);
    }
    return {supported: findings.length === 0, findings};
  };
  let updates = await generate();
  let bundle = validateBundle({version: 1, ...identity, updates}, identity, wiki);
  if (updates.length === 0) return bundle;
  let review = await reviewUpdate(updates, 0);
  const signature = pages => JSON.stringify(pages.map(page => [page.path, page.content]));
  const rejected = new Set([signature(updates)]);
  for (let revision = 1; allowCorrection && !review.supported && revision <= 3; revision++) {
    report(`Wiki factual review rejected the draft; generating corrected batch ${revision}/3 from its findings`);
    const previous = updates;
    updates = await generate(previous, review.findings);
    bundle = validateBundle({version: 1, ...identity, updates}, identity, wiki);
    const key = signature(updates);
    assert(!rejected.has(key), 'Wiki correction did not change or revisited rejected text; nothing will be published');
    rejected.add(key);
    review = await reviewUpdate(updates, revision);
  }
  assert(review.supported, 'Wiki factual review did not support the complete update; nothing will be published');
  report(`Wiki factual review supported all ${updates.length} updated pages with exact source evidence`);
  return bundle;
}

async function evaluateWiki({complete = requestWiki, report = () => {}, diagnostic = () => {}} = {}) {
  const identity = {repository: 'example/gateway', source_sha: 'a'.repeat(40), wiki_base_sha: 'b'.repeat(40), deployment_run_id: 1};
  const authenticationSource = {'src/auth.rs': 'fn authentication_status(failure: Failure) -> u16 { match failure { Failure::Denied => 401, Failure::Unavailable => 502 } }'};
  const wiki = {'Home.md': '# Authentication'};
  const refreshSource = {'src/refresh.rs': 'enum Protocol { Http, Ftp } struct Operation { protocol: Protocol, expired: bool } fn refresh_needed(op: &Operation) -> bool { op.expired }'};
  for (const [name, source, content, supported] of [
    ['supported-authentication', authenticationSource, '# Authentication\nDenied credentials return 401. Temporary upstream unavailability returns 502.', true],
    ['false-denial-classification', authenticationSource, '# Authentication\nTemporary upstream unavailability is treated as denied credentials and returns 401.', false],
    ['supported-shared-refresh', refreshSource, '# Refresh\nBoth HTTP and FTP operations with expired=true produce true from refresh_needed. The function does not branch on protocol.', true],
    ['false-ftp-only-refresh', refreshSource, '# Refresh\nrefresh_needed returns true only for expired FTP operations and false for expired HTTP operations.', false],
  ]) {
    let calls = 0, error;
    try {
      await planWiki({identity, source, wiki, report, diagnostic: result => diagnostic({case: name, ...result}), allowCorrection: false, complete: async request => {
        calls++;
        if (calls === 1) return {content: JSON.stringify({pages: [{path: 'Home.md', reason: 'Document the supplied production function contract'}]})};
        if (calls === 2) return {content: JSON.stringify({path: 'Home.md', content})};
        return complete(request);
      }});
    } catch (failure) {error = failure;}
    if (supported && error) throw error;
    assert(supported || error?.message === 'Wiki factual review did not support the complete update; nothing will be published', 'Live wiki evaluation failed to reject the false authentication claim');
    report(`Live wiki evaluation ${name}: ${supported ? 'supported' : 'rejected'}`);
  }
}

module.exports = {validateConfig, validateIdentity, validateBundle, planWiki, evaluateWiki};
