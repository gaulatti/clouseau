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

// Every complete request (system plus user) must fit this many bytes. Source is
// batched to fit it; nothing is truncated.
const REQUEST_LIMIT = 1000000;
// Room for the instruction text, the batch note and the JSON envelope.
const INSTRUCTION_MARGIN = 4096;
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
// Serialized size of a JSON object. Each entry costs JSON(key) + JSON(value) + 2
// (colon, and a comma between entries, with the outer braces counted once).
const objectBytes = (sum, count) => count === 0 ? 2 : 1 + sum;
const EMPTY = {raw: 0, rawCount: 0, evidenceBytes: 0, evidenceCount: 0};

// Packs source into batches whose planning, generation and review requests each
// fit REQUEST_LIMIT. Whole files are packed first-fit, changed files first. A file
// too large for one batch is split on line boundaries; every chunk keeps the true
// path:Lnumber ids of its lines. Batch evidence is keyed by those ids.
function planSourceBatches(source, wiki, identity, changed = []) {
  const budget = REQUEST_LIMIT - Buffer.byteLength(RULES) - INSTRUCTION_MARGIN - jsonBytes({identity, wiki});
  assert(budget > 0, 'Wiki evidence exceeds the complete-context limit');
  const touched = new Set(changed);
  const files = Object.keys(source);
  const ordered = [...files.filter(file => touched.has(file)), ...files.filter(file => !touched.has(file))];
  const fitsWith = (batch, unit) => objectBytes(batch.raw + unit.raw, batch.rawCount + 1) <= budget &&
    objectBytes(batch.evidenceBytes + unit.evidence, batch.evidenceCount + unit.end - unit.start) <= budget;
  const units = [];
  for (const file of ordered) {
    const lines = source[file].split('\n');
    const values = lines.map(line => jsonBytes(line));
    const evidence = lines.map((_, index) => jsonBytes(`${file}:L${index + 1}`) + values[index] + 2);
    const sum = list => list.reduce((total, value) => total + value, 0);
    const whole = {key: file, lines, start: 0, end: lines.length, raw: jsonBytes(file) + sum(values) + 2, evidence: sum(evidence)};
    if (fitsWith(EMPTY, whole)) {units.push({...whole, file}); continue;}
    for (let start = 0; start < lines.length;) {
      let end = start, value = 0, bytes = 0;
      while (end < lines.length) {
        const key = `${file}:L${start + 1}-L${end + 1}`;
        const probe = {raw: jsonBytes(key) + value + values[end] + 2, evidence: bytes + evidence[end], start, end: end + 1};
        if (!fitsWith(EMPTY, probe)) break;
        value += values[end]; bytes += evidence[end]; end++;
      }
      assert(end > start, `Wiki source line exceeds the complete-context limit: ${file}:L${start + 1}`);
      const key = `${file}:L${start + 1}-L${end}`;
      units.push({key, file, lines, start, end, raw: jsonBytes(key) + value + 2, evidence: bytes});
      start = end;
    }
  }
  const batches = [];
  for (const unit of units) {
    let batch = batches.find(candidate => fitsWith(candidate, unit));
    if (!batch) {batch = {...EMPTY, source: {}, evidence: {}}; batches.push(batch);}
    batch.raw += unit.raw; batch.rawCount++; batch.evidenceBytes += unit.evidence; batch.evidenceCount += unit.end - unit.start;
    batch.source[unit.key] = unit.lines.slice(unit.start, unit.end).join('\n');
    for (let index = unit.start; index < unit.end; index++) batch.evidence[`${unit.file}:L${index + 1}`] = unit.lines[index];
  }
  if (batches.length === 0) return [{source: {}, evidence: {}}];
  return batches.map(({source: batchSource, evidence}) => ({source: batchSource, evidence}));
}

// One verdict per batch. A page is supported only when every batch supports it.
const combineVerdicts = list => list.length === 1 ? list[0] : {
  source_id: (list.find(item => item?.supported !== true) || list[0])?.source_id,
  findings: list.map(item => (typeof item?.findings === 'string' ? item.findings.trim() : '')).filter(Boolean).join('\n'),
  supported: list.every(item => item?.supported === true),
};

async function planWiki({identity, source, wiki, complete = requestWiki, report = () => {}, diagnostic = () => {}, allowCorrection = true, changed = []}) {
  validateIdentity(identity);
  // Paths touched by this revision are packed into the first batches.
  const batches = planSourceBatches(source, wiki, identity, changed);
  const ask = async (instruction, evidence, schema, model = 'deepseek-flash') => {
    const content = JSON.stringify(evidence);
    // A malformed JSON envelope is a transport-format failure, not a review
    // decision. Regenerate once from the same evidence; never trim or accept
    // a prefix, and never retry schema, link, scope, or deployment failures.
    for (let formatAttempt = 1; formatAttempt <= 2; formatAttempt++) {
      const system = `${RULES}\n${instruction}\nReturn exactly ONE JSON object. Escape Markdown line breaks inside the content string. Do not append another object, prose, or code fences outside the JSON. ${formatAttempt === 2 ? 'The previous envelope was not valid JSON; regenerate the exact requested object from the same evidence.' : ''}`;
      // The complete request, system plus user, is checked before the provider call.
      assert(Buffer.byteLength(system) + Buffer.byteLength(content) <= REQUEST_LIMIT, 'Wiki request exceeds the complete-context limit');
      const result = await complete({report, schema, model, messages: [
        {role: 'system', content: system},
        {role: 'user', content},
      ]});
      assert(!result.failure, 'Wiki model completion failed; nothing will be published');
      try {return JSON.parse(result.content);}
      catch {
        report(`Wiki generation JSON envelope invalid (attempt ${formatAttempt}/2)`);
      }
    }
    throw new Error('Wiki model returned invalid JSON twice; nothing will be published');
  };
  // Each batch is planned; the union is the plan. A page keeps the first batch that listed it.
  const planned = new Map();
  const plan = [];
  for (const [index, batch] of batches.entries()) {
    const manifest = await ask('Return {"pages":[{"path":"Page.md","reason":"evidence-based reason"}]} planning all necessary page changes. Use flat Markdown filenames, and list each path exactly once with a concise nonblank reason. Use an empty pages array when documentation already matches. Include navigation updates for new pages.', {identity, source: batch.source, wiki}, planSchema);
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
      if (!planned.has(page.path)) {planned.set(page.path, index); plan.push({path: page.path, reason: page.reason});}
    }
    // The 20-page cap applies to the union of every batch's plan.
    checkPlan(plan.length <= 20, 'Invalid wiki page plan');
  }
  report(`Wiki generation planned ${plan.length} pages`);
  const generate = async (previous = [], findings = []) => {
    const updates = [];
    for (const page of plan) {
      const pageFindings = findings.filter(finding => finding.startsWith(`${page.path}: `));
      if (previous.length > 0 && pageFindings.length === 0) {
        updates.push(previous.find(value => value.path === page.path));
        report(`Wiki generation preserved unchanged page ${updates.length}/${plan.length}`);
        continue;
      }
      // Each page is rendered once, from the batch whose plan first listed it.
      const {source: pageSource} = batches[planned.get(page.path)];
      const rendered = await ask(`Return exactly {"path":${JSON.stringify(page.path)},"content":"complete Markdown page"}. Generate only this one requested page, consistently with the shared plan and previously generated pages. Preserve existing wording except claims that must change. When review_findings are supplied, correct the actual unsupported claims using production source, not by changing their labels or ignoring the review.`, {identity, source: pageSource, wiki, plan, requested_page: page.path, proposed_pages: updates, previous_update: previous, review_findings: pageFindings}, objectSchema({path: {type: 'string', enum: [page.path]}, content: textSchema}));
      assert(rendered.path === page.path, 'Model returned a different wiki page');
      updates.push(rendered);
      report(`Wiki generation completed page ${updates.length}/${plan.length}`);
    }
    return updates;
  };
  // Controller-owned source references preserve exact text, including blank
  // lines. The model selects an existing line ID; it never retypes a quotation.
  // Ids are validated against the full map, whichever batch the review saw.
  const sourceEvidence = Object.fromEntries(Object.entries(source).flatMap(([file, content]) =>
    content.split('\n').map((line, index) => [`${file}:L${index + 1}`, line])));
  const reviewInstruction = index => 'Audit the ONE proposed page in full, including every retained claim, against current production control flow. Existing wiki prose may be stale. Trace authentication and HTTP statuses; shared HTTP/FTP upload paths and protocol exclusivity; refresh, terminal denial, and retry budgets; durable acknowledgement; configuration selection and storage persistence. Actively look for contradictions rather than summarizing the edit. Use other_proposed_pages only for consistency; return a verdict for this page alone. Select ONE relevant nonblank source_id, write findings containing ONLY unresolved false or unsupported claims (empty string if none), then decide supported LAST. Never list supported statements or audit commentary in findings. Set supported true exactly when findings is empty. Copy source IDs exactly, including the complete repository-relative path, not a shortened basename.' +
    (batches.length > 1 ? ` This evidence is batch ${index + 1} of ${batches.length} of the repository; a claim may rely on evidence in another batch. Report a finding only for a claim this batch contradicts or for a claim that depends on this batch's evidence and is unsupported by it.` : '');
  const reviewUpdate = async (updates, revision) => {
    const verdicts = new Map(updates.map(page => [page.path, []]));
    let completed = 0;
    for (const page of updates) {
      for (const [index, batch] of batches.entries()) {
        const checked = await ask(reviewInstruction(index), {identity, source_evidence: batch.evidence, wiki, proposed_update: [page], other_proposed_pages: updates.filter(other => other.path !== page.path)}, reviewSchema([page], source), 'deepseek-v4-pro');
        if (!exact(checked, ['pages']) || !exact(checked.pages, [page.path])) {
          diagnostic({version: 1, identity, revision, stage: 'factual-review', updates, review: checked, source_evidence: sourceEvidence});
          throw new Error('Invalid wiki factual review');
        }
        verdicts.get(page.path).push(checked.pages[page.path]);
      }
      report(`Wiki factual review completed page ${++completed}/${updates.length}`);
    }
    const raw = {pages: Object.fromEntries(updates.map(page => [page.path, combineVerdicts(verdicts.get(page.path))]))};
    diagnostic({version: 1, identity, revision, stage: 'factual-review', updates, review: raw, source_evidence: sourceEvidence});
    const findings = [];
    for (const page of updates) {
      for (const item of verdicts.get(page.path)) {
        assert(exact(item, ['source_id', 'findings', 'supported']) && typeof item.supported === 'boolean' &&
          typeof item.findings === 'string' && item.findings.length <= 2000, 'Invalid wiki factual review');
        assert(typeof item.source_id === 'string' && Object.hasOwn(sourceEvidence, item.source_id) &&
          sourceEvidence[item.source_id].trim().length > 0, 'Wiki factual review requires exact source evidence');
        assert(item.supported === (item.findings.trim().length === 0), 'Wiki factual verdict contradicts page findings');
      }
      const finding = combineVerdicts(verdicts.get(page.path)).findings.trim();
      if (finding) findings.push(`${page.path}: ${finding}`);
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
