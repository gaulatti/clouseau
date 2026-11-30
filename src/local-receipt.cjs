'use strict';

const crypto = require('node:crypto');
const {digest, validateReport} = require('./acceptance.cjs');
const {refresh, safePath, fetchText} = require('./acceptance-sources.cjs');
const {MAX_BYTES, LockfileError, isLockfile, lockfileEvidence} = require('./lockfile-summary.cjs');
const {validateInspection, combine} = require('./acceptance-review.cjs');
const {engineDigest} = require('./local-version.cjs');
const {reconcile} = require('./acceptance-ledger.cjs');
const {centralSource, acceptsEngine} = require('./central-version.cjs');
const {chunkedVerifier, ChunkedRecordError, RECORD_LIMIT} = require('./chunked-record.cjs');
const {ReceiptRejected} = require('./receipt-rejection.cjs');
const {partName, isRoot, splitRecord, joinRecord} = require('./receipt-parts.cjs');

const DOMAIN = 'clouseau.local-review.v1';
const MAX_RECEIPT_BYTES = 3000000;
const MARKER = /<!-- clouseau-local-review:v1 ([a-f0-9]{40}) -->/g;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const ACTOR = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/;
// A pull request author may be an app account such as dependabot[bot]; only the allowlist and the attestation use this.
const AUTHOR = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}(\[bot\])?$/;
const fail = message => {throw new Error(`Invalid local review receipt: ${message}`);};
const requireReceipt = (value, message) => {if (!value) fail(message);};

// A failed receipt check carries a fixed class (see receipt-rejection.cjs); configuration and issuance failures do not.
// `detail` holds only values that are safe to show in a notice (receipt-rejection.cjs re-validates them when it renders).
const reject = (value, message, reason, detail) => {if (!value) throw new ReceiptRejected(reason, message, detail);};
// An expiry time that can be shown; anything outside the Date range is not a time at all.
const instant = seconds => Number.isSafeInteger(seconds) && Math.abs(seconds) < 8.64e12 ? new Date(seconds * 1000).toISOString() : undefined;

// Opt-in, protected: which pull request authors an enrolled maintainer key may attest for. Either an explicit nonempty
// list of exact logins or the explicit value "any". Anything else, including an empty list, is a configuration error.
function validateAttest(attest) {
  requireReceipt(attest && typeof attest === 'object' && Object.keys(attest).join(',') === 'authors' &&
    (attest.authors === 'any' || Array.isArray(attest.authors) && attest.authors.length > 0 &&
      attest.authors.every(item => typeof item === 'string' && AUTHOR.test(item)) && new Set(attest.authors).size === attest.authors.length),
  'maintainer attestation needs authors: "any" or a nonempty list of exact distinct logins');
}

// Whether the protected configuration lets an enrolled maintainer key attest for this exact pull request author.
const attestable = (trust, author) => Boolean(trust.attest && (trust.attest.authors === 'any' || trust.attest.authors.includes(author)));

function validateTrust(trust) {
  requireReceipt(trust && (centralSource(trust.central_source) && trust.reviewer_digest === undefined ||
    trust.central_source === undefined && /^[a-f0-9]{64}$/.test(trust.reviewer_digest)) && ['required', 'optional'].includes(trust.mode) &&
    Array.isArray(trust.keys) && trust.keys.length > 0 &&
    Number.isSafeInteger(trust.max_age_seconds) && trust.max_age_seconds > 0 &&
    trust.max_age_seconds <= 172800, 'explicit trust policy and maximum age required');
  if (trust.attest !== undefined) validateAttest(trust.attest);
  // Opt-in, protected: whether a local review whose findings send it to a human is signed ("signed"), so CI holds it for the
  // maintainer instead of reviewing it again. Absent: only a passing review is ever signed.
  requireReceipt(trust.human_review === undefined || trust.human_review === 'signed', 'human_review must be "signed" when set');
  // Opt-in, protected: what a receipt is bound to. Absent binds the exact head and base commits, as always; "diff" binds the
  // normalized diff instead (receipt-patch.cjs), which verifySources then requires to equal the pull request's.
  requireReceipt(trust.binding === undefined || trust.binding === 'diff', 'binding must be "diff" when set');
  // Opt-in, protected: the owner's confirmation follows the diff too (policy.cjs confirms()); only together with the binding.
  requireReceipt(trust.confirmation === undefined || (trust.confirmation === 'diff' && trust.binding === 'diff'),
    'confirmation must be "diff" when set, and only together with binding "diff"');
  // Opt-in, protected: what the gate does when only the base moved under the assessed head (branch-update.cjs settle). "hold"
  // (the meaning when absent) posts the needs-branch-update notice; "update" merges the base server-side with `update-token`.
  // Only together with the binding, under which a base-only update leaves a receipt standing.
  requireReceipt(trust.base_moved === undefined || (['hold', 'update'].includes(trust.base_moved) && trust.binding === 'diff'),
    'base_moved must be "hold" or "update" when set, and only together with binding "diff"');
  const ids = new Set();
  for (const key of trust.keys) {
    requireReceipt(key && typeof key.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(key.id) &&
      !ids.has(key.id) && typeof key.issuer === 'string' && key.issuer.length > 0 &&
      typeof key.github_actor === 'string' && ACTOR.test(key.github_actor) &&
      typeof key.public_key === 'string' && key.public_key.length < 1000 &&
      typeof key.revoked === 'boolean', 'invalid or repeated trusted issuer');
    const publicKey = crypto.createPublicKey(key.public_key);
    requireReceipt(publicKey.asymmetricKeyType === 'ed25519', 'Ed25519 public key required');
    ids.add(key.id);
  }
  return trust;
}

// The decisions a receipt may carry: a pass, and only with the protected opt-in, findings that a maintainer may clear.
// A maintainer clears findings only: `repair_required` also results from a violated or unresolved gate (scope, security,
// compatibility, completeness), which no owner confirmation waives, so every gate of both reviews must be satisfied or
// inapplicable. A review without a report to read is never signable this way. Nor is one that left an earlier blocking
// finding neither retained nor resolved: the maintainer would see only the new findings, so it is incomplete.
const HUMAN_REVIEW = 'repair_required';
const gatesClear = reviews => Array.isArray(reviews) && reviews.length > 0 && reviews.every(item =>
  Array.isArray(item?.report?.gates) && item.report.gates.every(gate => ['satisfied', 'inapplicable'].includes(gate.state)));
const signable = (decision, humanReview, reviews, unresolved = 0) => decision === 'auto_approve' ||
  (humanReview === true && decision === HUMAN_REVIEW && unresolved === 0 && gatesClear(reviews));

// A record without `partition` takes the unchanged path below. A chunked record is verified by the chunked verifier
// (new shape if present, else current); it only supplies the merged reviews, and the single derivation continues here.
function reviewDecision(record, {chunked = null} = {}) {
  const {snapshot, result} = record;
  const verifier = Object.hasOwn(record, 'partition') ? chunkedVerifier(record, chunked) : null;
  reject(snapshot && result && snapshot.digest === (verifier ? verifier.snapshotDigest() : refresh(structuredClone(snapshot)).digest),
    'altered evidence snapshot', 'record');
  reject(result.snapshot === snapshot.digest && result.policy_digest === snapshot.policy_digest &&
    result.config_digest === snapshot.config_digest, 'review does not match evidence', 'record');
  const graded = role => result.reviews?.find(item => item.role === role)?.report?.findings?.length > 0;
  reject(Array.isArray(result.usage) && result.usage.length >= 2 &&
    result.execution_digest === digest(result.usage) && new Set(result.usage.map(item => item.session)).size === result.usage.length &&
    result.usage.every(item => ['codex', 'claude', 'opencode'].includes(item.harness) && [undefined, 'agent_session'].includes(item.execution) &&
      typeof item.session === 'string' && item.session.length > 0 &&
      ['request_digest', 'response_digest', 'transport_digest'].every(name => /^[a-f0-9]{64}$/.test(item[name]))) &&
    // Grading runs only for findings, so a role without findings has no grading round to record.
    // A chunked record accounts for every unit and the integration pass inside its own verifier.
    (verifier || ['examiner', 'challenger'].every(role => ['investigation', 'grading'].every(phase =>
      (phase === 'grading' && !graded(role)) || result.usage.some(item => item.role === role && item.phase === phase)))),
    'complete independent harness execution records required', 'record');
  reject(Array.isArray(result.reviews) && result.reviews.length === 2 &&
    result.reviews.map(item => item.role).join(',') === 'examiner,challenger', 'two independent roles required', 'record');
  const reviews = verifier ? verifier.reviews() : result.reviews.map(item => ({...item,
    scores: validateReport(item.report, validateInspection(item.report, snapshot, item.drafts))}));
  const prior = record.local_previous?.findings || [];
  reject(digest(snapshot.prior_findings) === digest(prior), 'local finding history differs from the reviewed evidence', 'record');
  const state = reconcile({...result, reviews}, snapshot, prior);
  const combined = combine(reviews);
  const decision = state.unresolved.length && combined === 'auto_approve' ? 'review_incomplete' : combined;
  reject(result.decision === decision, 'claimed decision differs from calculated decision', 'record');
  // The count of earlier findings left unresolved is not enumerable, so the verified result keeps its shape for every caller.
  return Object.defineProperty({decision, reviews}, 'unresolved', {value: state.unresolved.length});
}

// The only shape of the review reuse claim: the keying and two counts of reviewer calls.
const reuseClaim = claim => claim !== null && typeof claim === 'object' && Object.keys(claim).sort().join(',') === 'fresh,mode,reused' &&
  claim.mode === 'outcome' && [claim.reused, claim.fresh].every(count => Number.isSafeInteger(count) && count >= 0);

function issueReceipt({record, privateKey, keyId, issuer, reviewerSha, reviewerDigest = engineDigest(), reviewerSemantics, now = Date.now(), lifetime = 172800,
  nonce = crypto.randomBytes(32).toString('hex'), chunked = null, attestation, humanReview = false, reviewReuse}) {
  // With `humanReview` (the protected `human_review: "signed"`) a review with findings that require a human is signed too.
  // Integrity violations and incomplete reviews never are; failed verification never reaches signing (verification-attestation.cjs).
  const derived = reviewDecision(record, {chunked});
  requireReceipt(signable(derived.decision, humanReview, derived.reviews, derived.unresolved), 'only a passing review can be signed');
  requireReceipt(sha(reviewerSha) && /^[a-f0-9]{64}$/.test(reviewerDigest) && /^[a-f0-9]{64}$/.test(nonce) && Number.isSafeInteger(lifetime) &&
    lifetime > 0 && lifetime <= 172800 && (reviewerSemantics === undefined || /^[a-f0-9]{64}$/.test(reviewerSemantics)),
  'invalid runner revision, challenge or lifetime');
  requireReceipt(attestation === undefined || attestation && Object.keys(attestation).sort().join(',') === 'author,number,signer' &&
    AUTHOR.test(attestation.author) && ACTOR.test(attestation.signer) && Number.isSafeInteger(attestation.number) && attestation.number > 0,
  'invalid maintainer attestation');
  requireReceipt(reviewReuse === undefined || reuseClaim(reviewReuse), 'invalid review reuse claim');
  const key = crypto.createPrivateKey(privateKey);
  requireReceipt(key.asymmetricKeyType === 'ed25519', 'Ed25519 signing key required');
  // A partitioned record too large for one receipt is signed as a root over consecutive parts (receipt-parts.cjs); the
  // bundle then also carries the parts, which publishing stores as separate files. Any other record is signed as before.
  const split = Object.hasOwn(record, 'partition') && Buffer.byteLength(JSON.stringify(record)) > RECORD_LIMIT ? splitRecord(record) : null;
  const payload = {type: DOMAIN, key_id: keyId, issuer, reviewer_sha: reviewerSha, reviewer_digest: reviewerDigest,
    // Optional signed claim of the issuing engine's review semantics (review-semantics.cjs). Receipts without it are
    // accepted only under the exact engine, as before.
    ...(reviewerSemantics === undefined ? {} : {reviewer_semantics: reviewerSemantics}),
    // Optional signed claim that a maintainer reviewed someone else's pull request: it names the signer, the exact
    // pull request author and the pull request number. Receipts without it are bound to the signer's own login, as before.
    ...(attestation === undefined ? {} : {attestation}),
    // Optional signed claim that the review took stored answers under outcome keying (review-reuse.cjs): how many of its
    // reviewer calls were reused and how many were asked. Receipts without it reused none, or used the exact keying of a refresh.
    ...(reviewReuse === undefined ? {} : {review_reuse: reviewReuse}),
    issued_at: Math.floor(now / 1000), expires_at: Math.floor(now / 1000) + lifetime,
    nonce, record_digest: digest(record), record: split ? split.root : record};
  const signature = crypto.sign(null, Buffer.from(`${DOMAIN}\0${digest(payload)}`), key).toString('base64url');
  return split ? {payload, signature, parts: split.parts.map(part => part.toString('base64'))} : {payload, signature};
}

// The enrolled key that signed this envelope, or a refusal. It looks at the signed payload only, never at a record or a
// part, so it can run before anything else is fetched.
function signingKey(bundle, trust) {
  // The parts of a multi-part receipt travel beside the signed envelope; each is bounded like a receipt artifact.
  const keyList = bundle && typeof bundle === 'object' ? Object.keys(bundle).sort().join(',') : '';
  reject(['payload,signature', 'parts,payload,signature'].includes(keyList) &&
    typeof bundle.signature === 'string' && /^[a-zA-Z0-9_-]{86}$/.test(bundle.signature) &&
    Buffer.byteLength(JSON.stringify({payload: bundle.payload, signature: bundle.signature})) <= MAX_RECEIPT_BYTES, 'malformed signature envelope', 'malformed');
  const p = bundle.payload;
  const fields = 'expires_at,issued_at,issuer,key_id,nonce,record,record_digest,reviewer_digest,reviewer_sha,type';
  reject(p && Object.keys(p).filter(name => !['attestation', 'reviewer_semantics', 'review_reuse'].includes(name)).sort().join(',') === fields &&
    p.type === DOMAIN && (!Object.hasOwn(p, 'reviewer_semantics') || /^[a-f0-9]{64}$/.test(p.reviewer_semantics)) &&
    (!Object.hasOwn(p, 'review_reuse') || reuseClaim(p.review_reuse)),
  'unknown receipt type or fields', 'malformed');
  const key = trust.keys.find(item => item.id === p.key_id && item.issuer === p.issuer && !item.revoked);
  reject(key && crypto.verify(null, Buffer.from(`${DOMAIN}\0${digest(p)}`), key.public_key,
    Buffer.from(bundle.signature, 'base64url')), 'untrusted, revoked or invalid signature', 'signature');
  return key;
}

// The running engine is the protected checkout this run resolved; it alone decides (review-semantics.cjs).
const engineVouches = claim => require('./review-semantics.cjs').acceptor()(claim);

function verifySignedRecord(bundle, {trust, repository, author, headSha, baseSha, reviewerSha, reviewerDigest = engineDigest(), configDigest, policyDigest,
  pullNumber, now = Date.now(), engine = null, chunked = undefined, compatible = engineVouches, humanReview = false}) {
  validateTrust(trust);
  const key = signingKey(bundle, trust);
  const p = bundle.payload;
  if (Object.hasOwn(p, 'attestation')) {
    // A maintainer attesting for another author's pull request: only when the protected configuration opted in for that exact
    // author, and only for the signer and pull request the signature names. Nothing here widens what a receipt may authorize.
    const claim = p.attestation;
    reject(attestable(trust, author) && claim && Object.keys(claim).sort().join(',') === 'author,number,signer' && claim.author === author &&
      claim.signer === key.github_actor && Number.isSafeInteger(claim.number) && claim.number === pullNumber,
    'signing identity is not permitted to attest this pull request author', 'attestation');
  } else reject(key.github_actor === author, 'signing identity is not enrolled for this PR author', 'author');
  const timestamp = Math.floor(now / 1000);
  reject(Number.isSafeInteger(p.issued_at) && Number.isSafeInteger(p.expires_at) &&
    p.issued_at <= timestamp && p.expires_at > timestamp && p.expires_at > p.issued_at &&
    p.expires_at - p.issued_at <= trust.max_age_seconds && timestamp - p.issued_at <= trust.max_age_seconds &&
    typeof p.nonce === 'string' && /^[a-f0-9]{64}$/.test(p.nonce), 'expired, future or invalid challenge', 'expired', {expires: instant(p.expires_at)});
  reject(isRoot(p.record) === Object.hasOwn(bundle, 'parts'), 'a multi-part receipt needs its parts, and only it has them', 'malformed');
  let record = p.record;
  if (isRoot(record)) {
    reject(Array.isArray(bundle.parts), 'malformed multi-part record parts', 'malformed');
    try {
      record = joinRecord(record, bundle.parts.map(part => Buffer.from(part, 'base64')));
    } catch (error) {
      reject(false, error.message, 'record');
    }
  }
  const snapshot = record.snapshot;
  const changed = 'repository, revisions, policy, configuration or record changed';
  reject(p.record_digest === digest(record) && sha(p.reviewer_sha) && Boolean(snapshot && record.result), changed, 'record');
  reject(snapshot.repository === repository, changed, 'revision_repository');
  // Under `binding: "diff"` the commits are not the binding: the signed revisions need only be commit ids, and every caller
  // checks the signed diff against the pull request's (verifySources) before the receipt counts for anything.
  const commits = trust.binding !== 'diff';
  reject(commits ? sha(headSha) && snapshot.head_sha === headSha : sha(snapshot.head_sha), changed, 'revision_head', {receipt_head: snapshot.head_sha, current_head: headSha});
  reject(commits ? sha(baseSha) && snapshot.base_sha === baseSha : sha(snapshot.base_sha), changed, 'revision_base', {receipt_base: snapshot.base_sha, current_base: baseSha});
  reject(snapshot.config_digest === configDigest, changed, 'changed', {changed: 'configuration'});
  reject(snapshot.policy_digest === policyDigest, changed, 'changed', {changed: 'policy'});
  // The engine comparison happens after every identity, trust, challenge and binding check. A different engine is
  // only reported once the receipt is otherwise proven bound to this exact change; it is never accepted. Another
  // engine's scoring cannot be re-validated here, so its signed claim must still be a pass.
  const engineMatches = (!(trust.central_source || engine) || acceptsEngine(trust, engine) && engine.digest === reviewerDigest &&
    p.reviewer_digest === engine.digest && p.reviewer_sha === engine.sha) &&
    (!reviewerSha || p.reviewer_sha === reviewerSha) && p.reviewer_digest === reviewerDigest &&
    (engine || trust.reviewer_digest === reviewerDigest);
  if (!engineMatches) {
    reject(signable(record.result.decision, humanReview, record.result.reviews), 'review did not pass', 'not_passing');
    // A different revision is accepted only when the protected engine that is running vouches for the receipt's review
    // semantics (`compatible` reads nothing but that engine's own checkout). Without a vouching decision, or for a
    // fixed-digest trust, the exact comparison above stands and the receipt is ignored.
    reject(compatible !== null && Boolean(trust.central_source) && Boolean(engine) && acceptsEngine(trust, engine) &&
      engine.digest === reviewerDigest && /^[a-f0-9]{64}$/.test(p.reviewer_digest) &&
      (!reviewerSha || p.reviewer_sha === reviewerSha) && Object.hasOwn(p, 'reviewer_semantics') &&
      compatible(p.reviewer_semantics) === true,
    'engine mismatch; the receipt predates the current protected engine and is never accepted as evidence', 'engine',
    {receipt_engine: p.reviewer_sha, current_engine: engine?.sha ?? reviewerSha});
  }
  // A chunked record is verified against the protected parameters of the trust policy unless the caller supplies its own.
  // An invalid protected chunked configuration means this receipt cannot be checked, so it is ignored like any other.
  const wiring = require('./chunked-wiring.cjs');
  reject(wiring.problem(trust.chunked) === null, 'invalid protected chunked review configuration', 'settings');
  const chunkedOptions = chunked !== undefined ? chunked : (Object.hasOwn(record, 'partition') ? wiring.verifierOptions(trust) : null);
  const result = reviewDecision(record, {chunked: chunkedOptions});
  // Only a caller that asks for it ever receives a signed non-pass, marked `human_review`: `clouseau review` checking the receipt
  // it has just signed, and, under `human_review: "signed"`, receipt-standing for refresh and CI's assessment and gate, which hold
  // it for the maintainer. Every other caller refuses it as before, so it can never stand for a pass.
  reject(signable(result.decision, humanReview, result.reviews, result.unresolved), 'review did not pass', 'not_passing');
  return {record, ...result, ...(result.decision === HUMAN_REVIEW ? {human_review: true} : {}), attestation: Object.hasOwn(p, 'attestation') ? p.attestation : null};
}

function verifyReceipt(bundle, options) {
  const result = verifySignedRecord(bundle, options);
  const {snapshot} = result.record;
  reject(snapshot.intent_confirmation === null && snapshot.number === 0 &&
    Array.isArray(snapshot.prior_findings) && result.record.controls === false &&
    !Object.hasOwn(result.record, 'installation'), 'receipt cannot grant owner authority', 'record');
  return result;
}

function marker(body) {
  const text = body || '';
  reject(!text.includes('clouseau-installation-review:'), 'installation-only evidence cannot approve an ordinary PR', 'malformed');
  const matches = [...text.matchAll(MARKER)];
  reject(matches.length <= 1, 'multiple receipt references', 'malformed');
  reject([...text.matchAll(/clouseau-local-review:/g)].length === matches.length,
    'malformed or unsupported receipt reference', 'malformed');
  return matches[0]?.[1] || null;
}

// One artifact file of the immutable receipt commit, as bytes.
async function loadFile({github, repo, ref, path}) {
  let {data} = await github.rest.repos.getContent({...repo, ref, path});
  if (data.encoding === 'none') {
    reject(data.type === 'file' && sha(data.sha) && Number.isSafeInteger(data.size) &&
      data.size >= 0 && data.size <= MAX_RECEIPT_BYTES, 'complete receipt artifact unavailable', 'unavailable');
    const metadata = data;
    ({data} = await github.rest.git.getBlob({...repo, file_sha: metadata.sha}));
    reject(data.sha === metadata.sha && data.size === metadata.size,
      'receipt blob differs from immutable artifact', 'unavailable');
    reject(data.encoding === 'base64' && typeof data.content === 'string', 'complete receipt blob unavailable', 'unavailable');
    const bytes = Buffer.from(data.content, 'base64');
    reject(bytes.length === metadata.size && crypto.createHash('sha1')
      .update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === metadata.sha,
    'receipt blob content differs from immutable artifact', 'unavailable');
  }
  reject(data.encoding === 'base64' && typeof data.content === 'string' && data.size <= MAX_RECEIPT_BYTES,
    'complete receipt artifact unavailable', 'unavailable');
  return Buffer.from(data.content, 'base64');
}

// The signed envelope and, for a multi-part receipt, its parts in the order the signed root lists them. Parts are fetched
// only for an envelope that an enrolled key signed (`trust`), so an unsigned root can never make CI read files.
async function loadReceipt({github, repo, ref, trust}) {
  reject(sha(ref), 'immutable receipt reference required', 'malformed');
  let bundle;
  try {bundle = JSON.parse((await loadFile({github, repo, ref, path: 'clouseau-review.json'})).toString('utf8'));}
  catch (error) {
    if (error instanceof SyntaxError) throw new ReceiptRejected('malformed', 'receipt artifact is not JSON');
    throw error;
  }
  const root = bundle?.payload?.record;
  if (isRoot(root)) {
    reject(trust, 'a multi-part receipt is only loaded against a trust policy', 'malformed');
    signingKey(bundle, validateTrust(trust));
    reject(Array.isArray(root.parts) && root.parts.length > 0, 'malformed multi-part record root', 'malformed');
    bundle.parts = [];
    for (let index = 0; index < root.parts.length; index++) {
      bundle.parts.push((await loadFile({github, repo, ref, path: partName(index)})).toString('base64'));
    }
  }
  return bundle;
}

// A derived dependency summary is never trusted as signed: it is recomputed from the exact base and head
// lockfile bytes at the live revisions, and must equal the signed source byte for byte.
async function verifyLockfileSummary({github, repo, pr, snapshot, id, source, files, diff = false}) {
  const live = files.find(item => item.filename === source.path);
  const item = snapshot.files.find(candidate => candidate.path === source.path);
  reject(live && item && item.lockfile === true && isLockfile(source.path) && source.authority === 'derived', 'derived lockfile evidence is not bound to a changed lockfile', 'source');
  const view = {head_sha: pr.head.sha, head_repository: {owner: pr.head.repo.owner.login, repo: pr.head.repo.name}};
  let expected;
  try {
    const baseText = live.status === 'added' ? null :
      await fetchText({github, repo, snapshot: view, filename: live.previous_filename || live.filename, ref: pr.base.sha, limit: MAX_BYTES});
    const headText = live.status === 'removed' ? null : await fetchText({github, repo, snapshot: view, filename: live.filename, ref: pr.head.sha, limit: MAX_BYTES});
    expected = lockfileEvidence({file: live, baseSha: pr.base.sha, headSha: pr.head.sha, baseText, headText});
  } catch (error) {
    if (error instanceof LockfileError || error.unavailable) reject(false, 'derived lockfile evidence cannot be recomputed', 'source');
    throw error;
  }
  // Under the diff binding the summary of the live change must equal the signed one; only the revision it names may differ.
  const same = diff ? digest({...expected.source, ref: null}) === digest({...source, ref: null}) : digest(expected.source) === digest(source);
  reject(expected.id === id && same, 'derived lockfile evidence differs from the repository lockfiles', 'source');
}

async function verifySources({github, repo, pr, snapshot, config, files, reviewerSha, installation = null}) {
  // Under the protected `binding: "diff"` (never for an installation) the receipt is bound to the change: the signed diff must
  // equal the pull request's, and the signed revisions take the place of the live ones for every revision check below. The
  // signed full-file sources are then not compared with the live repository; they are the record of what was reviewed. The
  // repository's own contracts (`readme`, `repository_policy`) are the exception: they are what the change was judged
  // against, so each must still equal its file at the live base, as the declared recipe must (verification-attestation.cjs).
  const diff = !installation && config.local_review?.binding === 'diff';
  const revisions = diff ? {base: snapshot.base_sha, head: snapshot.head_sha} : {base: pr.base.sha, head: pr.head.sha};
  reject(files.length === pr.changed_files && files.length > 0, 'changed-file inventory differs', 'source');
  // Under the binding a compatibility declaration is compared by what it declares, not by its bytes (receipt-patch.cjs).
  const covered = diff ? require('./receipt-patch.cjs').withoutDeclarations({snapshot, files}) : {snapshot, files};
  reject(digest(covered.files.map(file => file.filename).sort()) === digest(covered.snapshot.paths), 'changed-file inventory differs', 'source');
  reject(covered.snapshot.files.length === covered.files.length && covered.files.every(file => covered.snapshot.files.some(item =>
    item.path === file.filename && item.status === file.status)), 'changed-file status differs', 'source');
  require('./receipt-patch.cjs').verifyPatches({snapshot: covered.snapshot, files: covered.files, binding: diff ? 'diff' : null});
  reject(snapshot.tickets.length === 0 &&
    snapshot.intent_confirmation === null, 'unsupported mutable prior history or requirements', 'record');
  for (const filename of [config.readme, config.repository_policy]) {
    reject(Object.values(snapshot.sources).some(source => source.path === filename &&
      source.ref === (installation ? pr.head.sha : revisions.base) && source.authority === 'trusted' && source.kind === 'contract'),
    'protected purpose evidence omitted', 'source');
  }
  try {require('./screenshot-evidence.cjs').checkImages(snapshot);} catch (error) {reject(false, error.message, 'source');}
  for (const [id, source] of Object.entries(snapshot.sources)) {
    if (id === 'installation-authorization') {
      reject(installation && source.authority === 'trusted' && source.kind === 'contract' &&
        source.path === `commits/${pr.head.sha}/comments/${installation.comment_id}` && source.ref === digest(installation) &&
        source.content === JSON.stringify(installation), 'installation authority was substituted', 'source');
      continue;
    }
    if (id === 'verification') {
      reject(source.authority === 'trusted' && source.kind === 'verification' && source.ref === revisions.head,
        'invalid local execution receipt', 'source');
      continue;
    }
    if (id === 'local-request') {
      reject(source.authority === 'untrusted' && source.kind === 'requirement' &&
        source.ref === digest(source.content), 'local request is not sealed untrusted evidence', 'source');
      continue;
    }
    if (source.kind === 'image') {
      const images = require('./screenshot-evidence.cjs');
      reject(safePath(source.path) && [revisions.base, revisions.head].includes(source.ref) && id === `${source.ref}:${source.path}` &&
        source.authority === 'untrusted', 'invalid screenshot source attribution', 'source');
      // Images always bind live bytes, including under diff binding where GitHub has no textual patch.
      const liveRef = source.ref === revisions.head ? pr.head.sha : pr.base.sha;
      const sourceRepo = source.ref === revisions.head ? {owner: pr.head.repo.owner.login, repo: pr.head.repo.name} : repo;
      const {data} = await github.rest.repos.getContent({...sourceRepo, path: source.path, ref: liveRef});
      reject(data.encoding === 'base64' && typeof data.content === 'string' && data.size <= images.MAX_BYTES,
        'screenshot bytes unavailable', 'source');
      let expected;
      try {expected = images.imageSource(source.path, source.ref, Buffer.from(data.content, 'base64'));}
      catch (error) {reject(false, error.message, 'source');}
      reject(digest(expected) === digest(source) && data.sha === source.image.blob_sha && data.size === source.image.bytes,
        'signed screenshot differs from repository bytes', 'source');
      continue;
    }
    if (source.kind === 'lockfile-summary') {
      await verifyLockfileSummary({github, repo, pr, snapshot, id, source, files, diff});
      continue;
    }
    if (source.path.startsWith('.clouseau-ci/')) {
      let reference;
      try {reference = require('./central-version.cjs').engineEvidence(source.path, reviewerSha);}
      catch {reject(false, 'invalid frozen engine evidence', 'source');}
      const {relative, ref} = reference;
      reject(source.ref === ref &&
        source.authority === 'untrusted' && source.kind === 'source', 'invalid frozen engine evidence', 'source');
      const root = require('node:path').join(__dirname, '..');
      // The action has already checked this source against the run digest.
      // Git-free distributions compare the same file bytes without invoking Git.
      let content;
      if (ref === reviewerSha) content = require('node:fs').readFileSync(require('node:path').join(root, relative), 'utf8');
      else {
        const {data} = await github.rest.repos.getContent({owner: 'gaulatti', repo: 'clouseau', ref, path: relative});
        reject(data.encoding === 'base64' && typeof data.content === 'string' && data.size <= 300000, 'historical engine evidence unavailable', 'source');
        content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Buffer.from(data.content, 'base64'));
        reject(!content.includes('\0'), 'binary historical engine evidence', 'source');
      }
      reject(content === source.content, 'signed engine evidence differs from the accepted engine', 'source');
      continue;
    }
    reject(safePath(source.path) && [revisions.base, revisions.head].includes(source.ref) &&
      ['source', 'contract'].includes(source.kind), 'source outside exact repository revisions', 'source');
    const contract = (source.ref === revisions.base || (installation && source.ref === pr.head.sha)) && [config.readme, config.repository_policy].includes(source.path);
    reject(source.authority === (contract ? 'trusted' : 'untrusted') &&
      source.kind === (contract ? 'contract' : 'source'), 'source authority was promoted', 'source');
    if (diff) {
      if (contract) {
        const {data} = await github.rest.repos.getContent({...repo, path: source.path, ref: pr.base.sha});
        reject(data.type === 'symlink' ? data.target === source.content :
          data.encoding === 'base64' && Buffer.from(data.content, 'base64').toString('utf8') === source.content,
        'repository contract changed on the live base', 'source', {file: source.path});
      }
      continue;
    }
    const sourceRepo = source.ref === pr.head.sha ? {owner: pr.head.repo.owner.login, repo: pr.head.repo.name} : repo;
    const {data} = await github.rest.repos.getContent({...sourceRepo, path: source.path, ref: source.ref});
    // The Contents API describes a symlink by its target; `git show` yields the same bytes locally.
    reject(data.type === 'symlink' ? data.target === source.content :
      data.encoding === 'base64' && Buffer.from(data.content, 'base64').toString('utf8') === source.content,
    'signed evidence differs from repository source', 'source');
  }
  for (const file of snapshot.files) {
    const live = files.find(item => item.filename === file.path);
    if (file.lockfile === true) {
      const derived = [file.base_source, file.head_source].filter(Boolean);
      reject(isLockfile(file.path) && derived.length === (file.status === 'added' || file.status === 'removed' ? 1 : 2) &&
        derived.every(id => snapshot.sources[id]?.kind === 'lockfile-summary' && snapshot.sources[id].path === file.path && id === derived[0]) &&
        (file.status === 'added' ? !file.base_source : file.status === 'removed' ? !file.head_source : true), 'changed-file evidence omitted or substituted', 'source');
      continue;
    }
    for (const side of ['base', 'head']) {
      if ((side === 'base' && file.status === 'added') || (side === 'head' && file.status === 'removed')) continue;
      const source = snapshot.sources[file[`${side}_source`]];
      reject(source && source.ref === revisions[side] &&
        source.path === (side === 'base' ? live.previous_filename || file.path : file.path),
      'changed-file evidence omitted or substituted', 'source');
    }
  }
}

// Only the receipt's own verdict is ignored. A GitHub failure other than a missing object (outage, rate limit, permission) is
// something CI itself could not do and keeps its ordinary classification.
const rejection = error => error instanceof ReceiptRejected ? error.reason : error instanceof ChunkedRecordError ? 'record' : null;
const detailOf = error => error instanceof ReceiptRejected ? error.detail : {};

// The one decision for a claimed receipt: `ref` is set only when it verifies in every respect. Any other outcome returns
// the fixed class in `rejected` (or neither, when no receipt is claimed) and the receipt is never consulted again.
async function screenReceipt({github, repo, pr, engine, trust, configDigest, policyDigest, reviewerDigest, humanReview = false}) {
  let ref;
  try {ref = marker(pr.body);} catch (error) {return {ref: null, rejected: error.reason, detail: error.detail};}
  if (!ref) return {ref: null, rejected: null};
  let bundle;
  try {bundle = await loadReceipt({github, repo, ref, trust});} catch (error) {
    const reason = rejection(error) ?? (error.status === 404 ? 'unavailable' : null);
    if (!reason) throw error;
    return {ref: null, rejected: reason, detail: detailOf(error)};
  }
  try {
    const verified = verifyReceipt(bundle, {engine, trust, repository: `${repo.owner}/${repo.repo}`, author: pr.user.login, pullNumber: pr.number,
      headSha: pr.head.sha, baseSha: pr.base.sha, configDigest, policyDigest, reviewerDigest, humanReview});
    return {ref, bundle, verified, rejected: null};
  } catch (error) {return {ref: null, rejected: rejection(error) ?? 'malformed', detail: detailOf(error)};}
}

// The same decision for the live repository: the signed sources, inventory and patches must equal what GitHub reports.
async function screenSources(options) {
  try {
    await verifySources(options);
    return null;
  } catch (error) {
    const reason = rejection(error) ?? (error.status === 404 ? 'source' : null);
    if (!reason) throw error;
    // A patch mismatch names its file to the caller, but only a file the pull request itself changed: the path
    // otherwise comes from the receipt, which is untrusted text.
    if (error.code === 'RECEIPT_PATCH_MISMATCH' && options.files.some(file => file.filename === error.path)) options.note?.(error.path);
    // A repository contract that changed on the live base names its file. verifySources sets `detail.file` only there, and only
    // to a path the protected configuration names (readme, repository_policy), so it is never receipt text.
    if (error instanceof ReceiptRejected && error.detail?.file !== undefined) options.note?.(error.detail.file);
    return reason;
  }
}

module.exports = {signable, screenReceipt, screenSources, DOMAIN, MAX_RECEIPT_BYTES, validateTrust, validateAttest, attestable, AUTHOR, reviewDecision, issueReceipt, verifySignedRecord, verifyReceipt, marker, loadReceipt, verifySources};
