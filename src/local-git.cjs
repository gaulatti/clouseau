'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {digest, patchOf} = require('./acceptance.cjs');
const {safePath, refresh, evidenceSize, omitSource, admitWithinBudget, BUDGET, UNBOUNDED} = require('./acceptance-sources.cjs');

// Room kept free of the optional engine seed for sources a reviewer asks for later.
const SEED_RESERVE = 150000;
const {coverageParts} = require('./coverage-plan.cjs');
const {EngineEvidenceTooLarge} = require('./central-version.cjs');
const {MAX_BYTES, LOCKFILE_PATCH, LockfileError, isLockfile, lockfileEvidence, lockfileError} = require('./lockfile-summary.cjs');

const FILE_LIMIT = 300000;

function git(directory, args, input, maxBuffer = 2000000) {
  return cp.execFileSync('git', ['-C', directory, ...args], {encoding: 'utf8', input, maxBuffer});
}

// Exact blob bytes, decoded as strict UTF-8 like the hosted review does, so both compute one summary.
function lockfileText(directory, ref, filename) {
  let bytes;
  try { bytes = cp.execFileSync('git', ['-C', directory, 'show', `${ref}:${filename}`], {maxBuffer: MAX_BYTES + 1}); }
  catch (error) { if (error.code === 'ENOBUFS') throw new LockfileError('too_large'); throw error; }
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { throw new LockfileError('not_text'); }
}

// A repository path that is absent at the frozen head: structured, never a raw git failure.
class SourceNotFound extends Error {
  constructor(filename) { super(`Path not found at the reviewed head: ${filename}`); this.reason = 'source_not_found'; this.path = filename; }
}

// A binary or over-limit file, carrying its size so a requested one can be omitted with the reason; the message is unchanged
// for callers (changed files, lockfile fallback) that still fail on it.
class OversizedEvidence extends Error {
  constructor(bytes) { super('Binary or oversized local evidence'); this.reason = 'oversized_evidence'; this.bytes = bytes; }
}

// The size of a requested file that cannot be read as evidence, or null when the error is something else. A file past the
// git read buffer fails before its size is known, so the committed size is asked of git.
function oversizedBytes(directory, ref, filename, error) {
  if (error instanceof OversizedEvidence || error instanceof EngineEvidenceTooLarge) return error.bytes;
  if (error.code !== 'ENOBUFS') return null;
  return Number(git(directory, ['cat-file', '-s', `${ref}:${filename}`]).trim());
}

function readLocalConfig(value) {
  if (!value || ![1, 2].includes(value.version) || !/^[a-zA-Z0-9._/-]+$/.test(value.base_branch) ||
    !safePath(value.readme) || !safePath(value.repository_policy) ||
    !Array.isArray(value.verification) || !value.verification.length || value.verification.some(command =>
      !Array.isArray(command) || !command.length || command.some(arg => typeof arg !== 'string' || !arg.length))) {
    throw new Error('Invalid local-only Clouseau configuration');
  }
  coverageParts(value, {allowUnsupported: true});
  // Opt-in: `clouseau review` reads stored reviewer answers, keyed by the verification outcome (review-reuse.cjs).
  if (Object.hasOwn(value, 'review_reuse') && value.review_reuse !== 'outcome') throw new Error('Invalid local-only Clouseau configuration: review_reuse must be "outcome" when set');
  // Opt-in: `clouseau review` reviews against the open pull request's acceptance ledger, read through gh (review-history.cjs).
  if (Object.hasOwn(value, 'review_history') && value.review_history !== 'pull_request') {
    throw new Error('Invalid local-only Clouseau configuration: review_history must be "pull_request" when set');
  }
  return value;
}

function githubRepository(directory) {
  const remote = git(directory, ['remote', 'get-url', 'origin']).trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?$/.exec(remote);
  if (!match) throw new Error('An explicit GitHub origin is required for review provenance');
  return {owner: match[1], repo: match[2]};
}

// `unbounded` is the collector of a chunked review (design: chunked review): a changed file or patch of any size is read
// whole, and the combined snapshot has no size cap, because it is reviewed as bounded segments in bounded units and
// stored as a multi-part receipt. Without it nothing changes: one snapshot of at most 900,000 characters.
//
// `title` is the claimed title of the change. By default it is the subject of HEAD, which is right for a commit the author wrote
// and wrong for the merge commit a refresh makes ("Merge origin/main into ..."); a refresh passes the pull request's own title.
function collectLocal({directory, base, request, technical, ciConfig = null, reviewerSha = null, installation = null, unbounded = false,
  engineRoot = path.join(__dirname, '..'), title = git(directory, ['log', '-1', '--format=%s']).trim()}) {
  const read = (...args) => (unbounded ? git(directory, args, undefined, Infinity) : git(directory, args));
  const cap = unbounded ? UNBOUNDED : BUDGET;
  const head = git(directory, ['rev-parse', 'HEAD']).trim();
  const baseSha = git(directory, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
  const repo = githubRepository(directory);
  if (git(directory, ['status', '--porcelain']).trim()) throw new Error('Commit the complete change before creating a signed local review');
  const configurationRef = installation ? head : baseSha;
  const localConfig = readLocalConfig(JSON.parse(git(directory, ['show', `${configurationRef}:.clouseau-local.json`])));
  const config = ciConfig || localConfig;
  const tokens = git(directory, ['diff', '--name-status', '-z', '--find-renames', baseSha, head]).split('\0');
  const changed = [];
  while (tokens.length && tokens[0]) {
    const status = tokens.shift(); const oldPath = tokens.shift();
    const filename = status.startsWith('R') ? tokens.shift() : oldPath;
    if (!safePath(filename) || !['A', 'M', 'D', 'R'].includes(status[0])) throw new Error('Unsupported or unsafe changed path');
    changed.push({filename, previous_filename: oldPath, status: {A: 'added', M: 'modified', D: 'removed', R: 'renamed'}[status[0]]});
  }
  if (!changed.length) throw new Error('A nonempty change against the protected base is required');
  const snapshot = {version: 2, review_manifest_version: 1, repository: `${repo.owner}/${repo.repo}`, number: 0,
    base_sha: baseSha, head_sha: head, head_repository: repo,
    paths: changed.map(file => file.filename).sort(), config_digest: digest(config),
    policy_digest: digest(fs.readFileSync(path.join(__dirname, '../policy/change-acceptance.md'), 'utf8')),
    sources: {}, files: [], history: [], tickets: [], intent_confirmation: null, prior_findings: [],
    local_config_digest: digest(localConfig), claims: {title, description: request}};
  const source = (filename, ref) => {
    if (!safePath(filename)) throw new Error('Unsafe local evidence path');
    // Reviewers may inspect their own frozen public engine through the CI
    // checkout alias without requiring CI to be installed on this workstation.
    if (filename.startsWith('.clouseau-ci/')) {
      const {engineEvidence, readEngineEvidence} = require('./central-version.cjs');
      const {relative, ref: revision} = engineEvidence(filename, reviewerSha);
      const id = `engine:${revision}:${relative}`;
      const content = readEngineEvidence(filename, reviewerSha, engineRoot);
      snapshot.sources[id] = {path: filename, ref: revision, authority: 'untrusted', kind: 'source', content};
      return id;
    }
    const id = `${ref}:${filename}`;
    if (snapshot.sources[id]) return id;
    if (!git(directory, ['ls-tree', ref, '--', filename]).trim()) throw new SourceNotFound(filename);
    const content = read('show', `${ref}:${filename}`);
    if (content.includes('\0') || (!unbounded && Buffer.byteLength(content) > FILE_LIMIT)) throw new OversizedEvidence(Buffer.byteLength(content));
    const contract = (ref === baseSha || (installation && ref === head)) && [config.readme, config.repository_policy].includes(filename);
    snapshot.sources[id] = {path: filename, ref, authority: contract ? 'trusted' : 'untrusted',
      kind: contract ? 'contract' : 'source', content};
    return id;
  };
  for (const filename of [config.readme, config.repository_policy]) {
    if (!installation || git(directory, ['ls-tree', baseSha, '--', filename]).trim()) source(filename, baseSha);
  }
  source('.clouseau-local.json', configurationRef);
  if (installation) {
    for (const file of installation.manifest.files) source(file.path, head);
    snapshot.sources['installation-authorization'] = {authority: 'trusted', kind: 'contract',
      path: `commits/${head}/comments/${installation.comment_id}`, ref: digest(installation), content: JSON.stringify(installation)};
  }
  snapshot.sources.verification = {authority: 'trusted', kind: 'verification', path: 'verification', ref: head,
    content: JSON.stringify(technical)};
  snapshot.sources['local-request'] = {authority: 'untrusted', kind: 'requirement', path: 'local-request',
    ref: digest(request), content: request};
  for (const file of changed) {
    let lockfile = null;
    if (isLockfile(file.filename)) {
      try {
        lockfile = lockfileEvidence({file, baseSha, headSha: head,
          baseText: file.status === 'added' ? null : lockfileText(directory, baseSha, file.previous_filename),
          headText: file.status === 'removed' ? null : lockfileText(directory, head, file.filename)});
      } catch (error) {
        if (!(error instanceof LockfileError)) throw error;
        snapshot.lockfile_failures = [...(snapshot.lockfile_failures || []), {path: file.filename, reason: error.reason}];
      }
    }
    const item = {path: file.filename, status: file.status, patch: LOCKFILE_PATCH};
    if (lockfile) { snapshot.sources[lockfile.id] = lockfile.source; item.lockfile = true; }
    try {
      if (!lockfile) item.patch = read('diff', '--no-ext-diff', '--no-textconv', baseSha, head, '--', file.previous_filename, file.filename);
      if (file.status !== 'added') {
        item.base_source = lockfile ? lockfile.id : source(file.previous_filename, baseSha);
        snapshot.history.push({path: file.filename, commits: git(directory,
          ['log', '-3', '--format=%H %s', baseSha, '--', file.previous_filename]).trim()});
      }
      if (file.status !== 'removed') item.head_source = lockfile ? lockfile.id : source(file.filename, head);
    } catch (error) {
      // The raw lockfile is the fallback evidence; when it does not fit either, say why the lockfile failed.
      const failure = snapshot.lockfile_failures?.find(item => item.path === file.filename);
      if (failure && (error.code === 'ENOBUFS' || error.message === 'Binary or oversized local evidence')) throw lockfileError(file.filename, failure.reason);
      throw error;
    }
    // A whole added file is its patch body: keep the header and let the head source carry the text once.
    const compact = {...item, patch: item.patch.slice(0, item.patch.indexOf('\n', item.patch.indexOf('\n@@ ') + 1) + 1), patch_body: 'head_source'};
    if (!lockfile && file.status === 'added' && item.patch.includes('\n@@ ') && patchOf({sources: snapshot.sources}, compact) === item.patch) Object.assign(item, compact);
    snapshot.files.push(item);
  }
  // The seed lists files every pinned engine revision might hold; a revision
  // that never had one simply has no such evidence, and a request can still ask.
  for (const filename of require('./central-version.cjs').engineContext(snapshot)) {
    let id;
    try {id = source(filename, head);} catch (error) {if (error.code !== 'ENGINE_PATH_ABSENT') throw error; continue;}
    // The seed is optional context: beyond the reserve it is omitted with a stated reason, never a failed review.
    if (!unbounded && evidenceSize(snapshot) > BUDGET - SEED_RESERVE) {
      delete snapshot.sources[id];
      snapshot.omitted_sources = [...(snapshot.omitted_sources || []), {path: filename, reason: 'would exceed the evidence budget reserved for requested sources'}];
    }
  }
  refresh(snapshot, cap);
  const addSources = async paths => {
    if (!Array.isArray(paths) || !paths.length || paths.length > 8 || new Set(paths).size !== paths.length) {
      throw new Error('Local source requests require one to eight distinct paths');
    }
    for (const filename of paths) {
      // Absence is evidence: a requested path missing at the head is recorded as an omitted source, exactly as the
      // hosted review records a 404, so the signed snapshot states it and the check of a receipt recomputes it.
      const present = new Set(Object.keys(snapshot.sources));
      let id;
      try { id = source(filename, head); } catch (error) {
        // A frozen-engine path (`.clouseau-ci/...`) the engine revision never had is absent the same way.
        if (error instanceof SourceNotFound || error.code === 'ENGINE_PATH_ABSENT') {
          omitSource(snapshot, filename, error instanceof SourceNotFound ? 'not found at the head revision' : 'not found at the engine revision');
          continue;
        }
        // A requested file that is binary or over the per-file limit is not evidence a reviewer can read; it is recorded as
        // omitted, never an aborted review. (A changed file takes the same error through the loop above and still fails.)
        const bytes = oversizedBytes(directory, head, filename, error);
        if (bytes === null) throw error;
        omitSource(snapshot, filename, `binary or larger than the per-file evidence limit (${bytes} > ${FILE_LIMIT})`);
        continue;
      }
      // A requested source that would take the evidence past its budget is omitted with the hosted review's reason, by the
      // same rule (acceptance-sources.cjs admitWithinBudget), never a failed review: the reviewer records it as missing.
      if (!present.has(id)) admitWithinBudget(snapshot, id, filename, cap);
    }
    refresh(snapshot, cap);
  };
  return {snapshot, localConfig, addSources};
}

function assertUnchanged(directory, snapshot) {
  if (git(directory, ['rev-parse', 'HEAD']).trim() !== snapshot.head_sha ||
    git(directory, ['status', '--porcelain']).trim()) throw new Error('Local source changed during review; no receipt issued');
}

// GitHub's contents API returns the text of a file up to 1 MB; above that it returns `encoding: "none"` and no content.
const CONTENTS_LIMIT = 1024 * 1024;

// The two GitHub API calls the shared importer discovery makes (acceptance-sources.cjs `supplyTests`, `readOptional`,
// `fetchText`), answered from the local checkout so `clouseau review` runs the discovery CI runs on its receipt:
//   rest.git.getTree({tree_sha, recursive})  -> {data: {truncated: false, tree: [{path, type: 'blob', size}]}}  (git ls-tree -r -l)
//   rest.repos.getContent({path, ref})        -> {data: {encoding: 'base64', content, size}}                   (git show ref:path)
// The owner and repository of a request are ignored: the checkout is the repository. A path or ref that does not exist
// throws `status: 404`, as GitHub does; a path that names a directory answers a listing (an array), as GitHub does.
function gitContents(directory) {
  const run = (args, options = {}) => cp.execFileSync('git', ['-C', directory, ...args], {stdio: ['ignore', 'pipe', 'pipe'], ...options});
  // The object a revision names, or GitHub's 404 when it names none (an unknown ref, or a path absent at that ref).
  const resolve = spec => {
    try {return run(['rev-parse', '--verify', '--quiet', spec], {encoding: 'utf8'}).trim();}
    catch (error) {
      if (error.status === 1) throw Object.assign(new Error(`Not Found: ${spec}`), {status: 404});
      throw error;
    }
  };
  return {rest: {
    git: {getTree: async ({tree_sha: treeSha}) => {
      const tree = run(['ls-tree', '-r', '-l', '-z', resolve(`${treeSha}^{tree}`)], {encoding: 'utf8', maxBuffer: Infinity}).split('\0').filter(Boolean).map(line => {
        const tab = line.indexOf('\t');
        const [, type, , size] = line.slice(0, tab).split(/ +/);
        return {path: line.slice(tab + 1), type, size: Number(size)};
      }).filter(entry => entry.type === 'blob');
      return {data: {truncated: false, tree}};
    }},
    repos: {getContent: async ({path: filename, ref}) => {
      const object = resolve(`${ref}:${filename}`);
      if (run(['cat-file', '-t', object], {encoding: 'utf8'}).trim() !== 'blob') return {data: []};
      const size = Number(run(['cat-file', '-s', object], {encoding: 'utf8'}).trim());
      if (size > CONTENTS_LIMIT) return {data: {encoding: 'none', content: '', size}};
      return {data: {encoding: 'base64', content: run(['show', `${ref}:${filename}`], {maxBuffer: CONTENTS_LIMIT + 1}).toString('base64'), size}};
    }},
  }};
}

module.exports = {git, githubRepository, readLocalConfig, collectLocal, assertUnchanged, SourceNotFound, gitContents};
