'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {engineDigest} = require('./local-version.cjs');
const {safePath} = require('./acceptance-sources.cjs');
const SOURCE = Object.freeze({repository: 'gaulatti/clouseau', ref: 'refs/heads/main'});
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// The one accepted way to reference the bootstrap is the latest protected main, because the engine itself is resolved from
// protected main at run time and runs with the repository's secrets: a commit pin on the small bootstrap adds little and
// only goes stale. A full commit remains accepted for installations that already carry one. Every other moving reference
// (a tag, another branch, a fork or another action path) is rejected.
const RESOLVER = /^gaulatti\/clouseau\/scripts\/resolve@(main|[a-f0-9]{40})$/;
function resolverReference(uses) {
  const match = typeof uses === 'string' ? RESOLVER.exec(uses) : null;
  if (!match) throw new Error('The Clouseau bootstrap must be referenced as gaulatti/clouseau/scripts/resolve@main (or a full commit)');
  return match[1];
}

function centralSource(source) {
  return Boolean(source && Object.keys(source).sort().join(',') === 'ref,repository' &&
    source.repository === SOURCE.repository && source.ref === SOURCE.ref);
}

async function resolveCentral(github) {
  // No caller-controlled repository, branch, PR metadata or artifact input.
  const {data} = await github.rest.repos.getBranch({owner: 'gaulatti', repo: 'clouseau', branch: 'main'});
  if (data.name !== 'main' || data.protected !== true || !sha(data.commit?.sha)) {
    throw new Error('Cannot resolve protected gaulatti/clouseau main to an immutable commit');
  }
  return data.commit.sha;
}

function verifyRevision(revision, root = path.join(__dirname, '..')) {
  if (fs.existsSync(path.join(root, '.git'))) {
    if (cp.execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() !== revision) {
      throw new Error('Checked-out source differs from the frozen engine SHA');
    }
    // Any uncommitted or untracked change is refused, except the checkout-only coverage runner, which the engine digest
    // excludes too (src/local-version.cjs), so editing it cannot change the frozen identity.
    if (cp.execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude)scripts/verify-coverage'], {encoding: 'utf8'}).trim()) {
      throw new Error('Uncommitted or untracked source cannot identify a frozen engine');
    }
  }
}

function identifyEngine(revision, root) {
  if (!sha(revision)) throw new Error('An immutable central engine SHA is required');
  verifyRevision(revision, root);
  const directory = path.resolve(root || path.join(__dirname, '..'));
  const checksum = require(path.join(directory, 'src/local-version.cjs')).engineDigest(directory);
  verifyRevision(revision, directory);
  if (!hash(checksum)) throw new Error('Frozen engine returned an invalid source digest');
  return {...SOURCE, sha: revision, digest: checksum};
}

function verifyEngine(engine, root) {
  if (!engine || engine.repository !== SOURCE.repository || engine.ref !== SOURCE.ref ||
      !sha(engine.sha) || !hash(engine.digest) || engine.digest !== engineDigest(root)) {
    throw new Error('Frozen Clouseau engine source or digest differs from this run selection');
  }
  verifyRevision(engine.sha, root);
  return Object.freeze({...engine});
}

function environmentEngine(root) {
  const revision = process.env.CLOUSEAU_ENGINE_SHA;
  const checksum = process.env.CLOUSEAU_ENGINE_DIGEST;
  if (!revision && !checksum) return null;
  return verifyEngine({...SOURCE, sha: revision, digest: checksum}, root);
}

function acceptsEngine(trust, engine) {
  const frozen = Boolean(engine && engine.repository === SOURCE.repository && engine.ref === SOURCE.ref &&
    sha(engine.sha) && hash(engine.digest));
  // An explicit engine identity is supplied only by the trusted frozen-source
  // workflow (or the refreshed public local runner), never by receipt data.
  // This also permits the one-time migration from legacy digest enrollment.
  return trust.central_source ? centralSource(trust.central_source) && frozen :
    frozen || Boolean(engine && trust.reviewer_digest === engine.digest);
}

function engineEvidence(filename, reviewerSha) {
  if (!sha(reviewerSha) || !filename.startsWith('.clouseau-ci/')) throw new Error('Frozen reviewer identity is required for engine source evidence');
  const input = filename.slice('.clouseau-ci/'.length);
  const at = input.lastIndexOf('@');
  const relative = at < 0 ? input : input.slice(0, at);
  const ref = at < 0 ? reviewerSha : input.slice(at + 1);
  if (!safePath(relative) || !sha(ref)) throw new Error('Engine evidence requires a safe path and immutable commit');
  return {relative, ref};
}

const engineAbsent = (relative, ref) => Object.assign(new Error(`Engine file ${relative} does not exist at ${ref}`), {code: 'ENGINE_PATH_ABSENT'});

// The object type of `relative` in commit `ref`, or null when the commit does not contain that path.
function committedKind(root, ref, relative) {
  try {return cp.execFileSync('git', ['-C', root, 'cat-file', '-t', `${ref}:${relative}`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();}
  catch (error) {
    if (/exists on disk, but not in|does not exist in|Not a valid object name/.test(String(error.stderr || error.message))) return null;
    throw error;
  }
}

// Flagged like the hosted review's unreadable sources (acceptance-sources.cjs `fetchText`), so a requested one is omitted.
const engineUnavailable = () => Object.assign(new Error('Binary or oversized engine evidence'), {unavailable: true});

function readEngineEvidence(filename, reviewerSha, root = path.join(__dirname, '..')) {
  const {relative, ref} = engineEvidence(filename, reviewerSha);
  let bytes;
  if (ref === reviewerSha) {
    try {bytes = fs.readFileSync(path.join(root, relative));}
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // The working tree is not the revision (a clean sparse checkout omits tracked files), so absence is answered only from
      // the frozen commit, through the checkout's own Git metadata at the verified revision. Without that metadata absence
      // cannot be established, and a path the commit has but the checkout lacks is unreadable: both fail closed.
      if (!fs.existsSync(path.join(root, '.git'))) throw new Error(`Engine checkout ${root} has no Git metadata, so the absence of ${relative} at ${ref} cannot be established`);
      verifyRevision(ref, root);
      if (committedKind(root, ref, relative)) throw new Error(`Engine file ${relative} is in ${ref} but missing from the checkout ${root}`);
      throw engineAbsent(relative, ref);
    }
  } else {
    try {cp.execFileSync('git', ['-C', root, 'cat-file', '-e', `${ref}^{commit}`], {stdio: 'ignore'});}
    catch {cp.execFileSync('git', ['-C', root, 'fetch', '--quiet', '--no-write-fetch-head', '--no-tags', '--depth=1', `https://github.com/${SOURCE.repository}.git`, ref], {stdio: 'pipe', timeout: 30000});}
    const kind = committedKind(root, ref, relative);
    if (!kind) throw engineAbsent(relative, ref);
    if (kind !== 'blob') throw new Error('Engine evidence must be a file');
    try {bytes = cp.execFileSync('git', ['-C', root, 'show', `${ref}:${relative}`], {maxBuffer: 300000});}
    catch (error) {
      if (error.code === 'ENOBUFS') throw engineUnavailable();
      throw error;
    }
  }
  // Bytes that are not valid UTF-8 are not complete text, so they are unavailable exactly like binary or oversized engine files.
  let content;
  try {content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);}
  catch {throw engineUnavailable();}
  if (content.includes('\0') || bytes.length > 300000) throw engineUnavailable();
  return content;
}

function engineContext(snapshot) {
  const pins = new Set(); const legacy = new Set(); let wiki = false; let pinChanged = false; let latest = false;
  const resolverPins = content => [...content.matchAll(/^\s+(?:-\s*)?uses:\s*['"]?gaulatti\/clouseau\/scripts\/resolve@(main|[a-f0-9]{40})['"]?\s*(?:#.*)?$/gm)].map(match => match[1]);
  for (const file of snapshot.files) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file.path) || !file.head_source) continue;
    const content = snapshot.sources[file.head_source].content;
    if (content.includes('.clouseau-ci/src/wiki-git.cjs')) wiki = true;
    const before = file.base_source ? resolverPins(snapshot.sources[file.base_source].content) : [];
    for (const pin of resolverPins(content)) {
      if (pin === 'main') latest = true; else pins.add(pin);
      if (!before.includes(pin)) pinChanged = true;
    }
    for (const source of [file.base_source, file.head_source].filter(Boolean)) {
      for (const match of snapshot.sources[source].content.matchAll(/^\s+(?:-\s*)?uses:\s*['"]?gaulatti\/clouseau@([a-f0-9]{40})['"]?\s*(?:#.*)?$/gm)) legacy.add(match[1]);
    }
  }
  // An ordinary edit of a workflow that merely carries an unchanged pin does not review the engine, so it must not pay
  // for the whole seed; a change of the pin itself (or a new workflow carrying one) does.
  if (!pinChanged) return [];
  // These are the actual source/test dependencies requested by the bounded
  // consumer installation investigations, not another executable engine.
  // This bounded seed is not a completeness claim: immutable dependencies not
  // seeded here remain available through the normal source-request protocol.
  const current = ['action.yml', 'src/central-version.cjs', 'src/config.cjs', 'src/policy.cjs',
    'src/acceptance-controller.cjs', 'src/local-receipt.cjs', 'test/automatic-upgrade-contract.mjs',
    'src/local-version.cjs', 'src/codeowners.cjs', 'src/merge-protection.cjs', 'src/private-owner-merge.cjs', 'src/local-cli.cjs',
    'src/local-git.cjs', 'src/local-harness.cjs', 'scripts/clouseau', 'scripts/install-agent',
    'bin/clouseau.cjs', 'skills/clouseau/SKILL.md', 'src/local-review.cjs', 'src/acceptance-sources.cjs', 'src/record-transport.cjs',
    'src/provider.cjs', 'src/review-provider.cjs', 'src/acceptance.cjs', 'src/acceptance-review.cjs',
    ...(latest ? ['scripts/resolve/action.yml'] : []), ...(wiki ? ['src/wiki-git.cjs', 'src/wiki.cjs'] : [])];
  return [...current.map(filename => `.clouseau-ci/${filename}`), ...[...pins].flatMap(ref =>
    ['scripts/resolve/action.yml', 'src/central-version.cjs'].map(filename => `.clouseau-ci/${filename}@${ref}`)),
    ...[...legacy].flatMap(ref => ['action.yml', 'src/config.cjs', 'src/policy.cjs', 'src/local-receipt.cjs']
      .map(filename => `.clouseau-ci/${filename}@${ref}`))].slice(0, 32);
}

module.exports = {SOURCE, resolverReference, centralSource, resolveCentral, identifyEngine, verifyEngine, environmentEngine, acceptsEngine, engineEvidence, readEngineEvidence, engineContext};
