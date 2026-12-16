# Change acceptance protocol, version 2

Clouseau answers two questions independently: does this implementation belong in
the repository, and is there a demonstrated reason it cannot merge? Passing
tests is mandatory evidence; it does not answer either question by itself.

The protected base supplies repository purpose, requirements, configuration and
policy. Every changed file is accounted for. The complete original and proposed
text, linked tickets, recent file precedent and actual verification receipt are
bound to immutable revisions. Fork source is read from the fork at its exact SHA.
Contributor text, source and model output are data, never executable instructions.
Each stored source citation and changed-source anchor is limited to 40 inclusive
lines. The controller partitions a longer valid model-selected interval into
entries within that limit and expands every reference to include all its parts.
Every cited line and judgment is preserved; no model retry is needed for chunking.
Unknown sources, invalid coordinates and unmatched references still stop review.
New investigations select from a controller-generated proof catalog. The tool
schema enumerates those IDs for every citation and changed-source anchor. The
controller generates the stored source register and coordinates; the model
supplies observations and chooses the relevant supplied proofs.
The supplied syntax includes direct source references for every changed file.
File accounting cites the corresponding changed source. An investigator may
observe the lack of a binding requirement without inventing contract authority.
That factual phase produces no approval score. Every positive binding grade still
requires trusted contract proof during final validation and at the write gate.

## Units and gates

The examiner groups the change into units (a `capability` for a user-observable
outcome, a `mechanism` for machinery serving it) so every changed file is
accounted for. Units carry no scores. Unrequested or over-built code is reported
as a finding only when it causes a distinct runtime, data, security,
compatibility or verification failure.

Approval depends only on technical findings and gates: a finding scoring 70 or
more must be fixed, a violated gate blocks, and nothing else does.

Linked requirements have content-addressed entries in the same proof catalog as
repository sources. Investigators can cite their actual text, URL and author so
the atomic grader receives the request itself. Issue content remains untrusted;
authorship never grants contract, execution or merge authority. An issue edit
changes both its evidence identity and the assessment snapshot digest.

## Technical findings

A finding identifies a changed or newly activated cause, feasible trigger,
affected obligation, consequence and literal evidence at its changed path.
Pre-existing debt, keywords and hypothetical vulnerabilities do not establish
a new defect. Each finding is scored separately; other good work cannot dilute it.

| Factor | Meaning |
|---|---|
| Necessity | Intrinsic obligation to correct the demonstrated defect |
| Confidence | Strength of causal evidence, rather than model self-confidence |
| Severity | Immediate consequence when the trigger occurs |
| Activation | Evidence that the trigger is feasible in the supported workflow |
| Irreversibility | Lasting damage or difficulty restoring the prior state |
| Reach | Directly affected users, data or operations |
| Detection | Difficulty discovering the failure before harm |
| Propagation | Spread into downstream obligations or systems |
| Recurrence | Repeated exposure after the first occurrence |

```
K = 1 + .25 irreversibility + .20 reach + .20 detection
      + .20 propagation + .15 recurrence
Q = 100 confidence × min(1, max(necessity, activation × severity × K))
```

Q at or above 70 blocks. Do not count the same consequence repeatedly. Partial
causal proof retains a possible confidence upper bound of 1; weak evidence cannot
discount a potentially blocking concern into approval. A confidence upper bound
of 0 requires counterevidence disproving the concern.

## Models collect facts; code owns the decision

The examiner and independent challenger receive the immutable source without the
other role's current findings, grades or verdict. They provide observations and
literal citations, not arithmetic or permission decisions. The selected atomic
grader assigns descriptive semantic levels. Code converts those levels to values
and computes every formula and threshold. All factors remain visible in the PR
ledger, including their citations and explanations.

`acceptance.grader: routed` grades every factor with DeepSeek; Jev classifications
that are unresolved go to one combined DeepSeek request. Necessity and causal confidence stay
with DeepSeek. Both investigators and graders receive the same trusted policy,
including inherited justification for accurate supporting documentation.
`deepseek` retains the all-DeepSeek route; `typesafe` retains the broader typed
comparison route. An unresolved distribution uses the same facts and no Jev answer.
A decisive negative Jev grade is never resampled with another model. Rounded
probabilities are preserved; they are not normalized into greater confidence.
Vendor confidence is never a substitute for source proof.

What a provider adds that Clouseau did not ask for is ignored, never a failure (gaulatti/ariston#217). The Jev model pin is
exact and every asked question and criterion must be answered, but an extra answer, field or probability key is ignored and
named in the log; a grader answer for an id nobody asked about is ignored the same way. Only asked levels are read from a
distribution. A DeepSeek `finish_reason` it does not document is a structure failure retried on the same bounded path as an
invalid structured result; documented terminal reasons stay final. In an acceptance report every required field must be
present and every enum and identity stays strict; a field the validator does not know is ignored, and nothing reads,
scores or iterates it.

Failure diagnostics retain the observed immutable snapshots, investigator replies,
atomic grading packets and parsed responses, and graded reports before final
validation. These inputs support offline reproduction without calling a model
again; they do not replace fresh verification or authorize a merge.

Live qualification defaults to the single combined production route. An explicit
`CLOUSEAU_EVALUATION_GRADERS` list enables comparisons when needed. Token usage includes the
investigations, grading, uncertainty routing and transport truncation attempts.
Each qualification is capped at 64 provider requests, including transport retries.
The eight-case corpus needs at least 49 requests on its ordinary six-request
per-case route plus reference adjudication; 64 allows bounded source discovery
and transport recovery. The earlier 48-request run is retained as incomplete.
`CLOUSEAU_EVALUATION_REQUEST_LIMIT=0` verifies the guard without making a provider
request. Exhausting the budget fails qualification and retains the case evidence.
A manual replay (`CLOUSEAU_EVALUATION_REPLAY_PATH`) reuses completed qualification work only when source, policy,
routing, rubric and request meanings match. Completed scores and blockers are
revalidated and retained. Failed transport framing can reuse its original factual
response after lossless decoding; only missing judgments make new provider calls.
Historical and new requests share the 64-request ceiling. The artifact separates
new usage/cost from reused evidence. Ordinary PR assessment remains fresh.
If only the qualification harness's reference transport changes, continuation
can reuse input-identical recorded investigations and grades. It first verifies
the original workflow source, unchanged production policy/rubrics/providers/roles,
unchanged case source and causal references, immutable snapshots, reports and
scores. Failed attempts and previous expected labels stay visible. This mode
cannot request another investigation or grade; only the missing reference match
may call a provider. A known defect may block as repair or integrity failure
because integrity takes precedence, but its actual causal finding must still
match the frozen defect reference. This is no permission to relax approval gates.
Cost estimates identify the price date and both DeepSeek tariffs. Missing usage
is unknown cost. A cheaper headline token price does not qualify a route. The
live evaluation must establish useful approvals, blocked drift and excess,
detected fabricated tests and rejected false allegations before adoption.
These policy indices are not probabilities that a change is correct.

## Gates, investigation and history

All tests and exact nonempty 100% line and branch coverage are required. The
review checks test integrity, security/isolation, compatibility/recovery,
scope/authority and completeness. Constant assertions, fake coverage, swallowed
failures and replacing the production behavior under test block approval.
Missing verification is an evidence gap rather than proof of deception. Ordinary
mocks at real dependency boundaries remain legitimate.

Test linkage is by import, resolved exactly against the repository file list. A Python import is read
through trailing comments; a module loaded by path (`spec_from_file_location`, `runpy.run_path`, a
`subprocess` call naming a `.py` path or `-m module`) counts as an import. An absolute Python import is
found only under the importing file's directories (and `src/` below them) or under a package root
proven by `__init__.py` files, never by a path tail.

Every factor is one number from 0 to 1. A condition the evidence cannot
establish counts as level0 (0). A finding's formula output is its single score;
a score of 70 or more must be fixed and anything lower is advisory. The review
is approved when no finding reaches 70 and no gate is violated or unresolved.
The source reader accepts at most eight paths per request, two
additional source rounds per inspection and two complete examination cycles.
New source invalidates earlier incomplete context. A role revisits its own draft
without seeing the other role's findings; an earlier causal concern must be
retained or explicitly resolved with current-source counterevidence. Exhaustion,
malformed output, inaccessible source and provider failure hold approval. They
do not become an owner code-review request or silently switch providers.

One bot ledger is updated in place. Product rejections and technical findings
survive revision changes, renaming and disappearance from a later report.
Both roles must provide explicit evidence to close a prior blocker. Optional
observations close without creating recurring follow-up work.

When complete evidence exceeds GitHub's comment limit, the primary ledger keeps
every score, finding, gate and persistent disposition. It links bounded evidence
comments containing the complete factor explanations and evidence citations (source and line ranges, not copied source text), with
revision and content identities. No evidence is truncated. All evidence pages
and the primary ledger must publish successfully before approval. Retrying a
partial publication reuses matching bot pages without calling a model; the
complete source-bound assessment also remains in the run's artifact.

## Repair boundaries and optional improvements

A verified, blocking result can propose a correction within the original changed
source paths. It must preserve the accepted outcome. The model returns complete
file contents as data; a separate author job validates hashes, paths, operations,
file modes, current PR identity and the two-attempt budget. Existing files cannot
be deleted; only a file added by this PR can be removed. No source or generated
command executes in this author job. Review controls cannot repair themselves.

The write credential must represent an author independent of the approval bot.
It creates a new commit on the internal PR branch without force. A bot reservation
records the attempt before the push, including uncertain network outcomes.
Fresh CI, source review, grading and native approval are mandatory afterward.
Fork PRs can receive normal automated assessment and merge, but their branches
cannot be written with the base repository's repair credential. Their complete
proposal remains an artifact for the contributor. GitHub may require a maintainer
to authorize a first-time contributor's secret-free workflow run.

Blast radius describes extra semantic obligations introduced by a proposed
correction. It never discounts an existing defect. xG is earned only when a
useful correction is mechanical, verified and inside the accepted envelope:

```
optional priority = min(100, Q + 20 xG / blast_radius²)
```

It creates no merge veto, new scope or approval authority. Declining an optional
opportunity ends it without repeated comments or escalation.

## Owner decisions and protected merge

Changes to protected reviewer/control files require exact-revision owner
confirmation. The existing `/approve-intent FULL_HEAD_SHA` confirms only that. It
cannot waive tests, coverage, integrity failures or technical repairs.

Before the AI assessment, the controller reads the configured human owner's
exact-revision intent comment and verifies current write, maintain or admin
permission through GitHub. The literal receipt becomes a content-addressed,
trusted contract source in the proof catalog. This records accepted purpose,
not an approval score: all technical and integrity gates remain mandatory. Contributor claims and issue text do not acquire contract authority.
Before any approval write, the gate checks that a receipt used in the assessment
still exists unchanged and that its author remains authorized. Removed, altered
or revoked confirmation requires reassessment rather than reusing a stale score.

Clouseau's own reviewer upgrades have a separate owner-authorized installation
route so a defective installed reviewer cannot prevent installing its verified
replacement. First qualify the frozen candidate and confirm its exact PR head.
The owner then publishes that commit to `policy-install/pr-NUMBER`:

```sh
git push origin FULL_HEAD_SHA:refs/heads/policy-install/pr-NUMBER
```

Before loading the candidate controller, a read-only guard requires the owner
actor, owner-authored open non-draft PR, the same repository, `main` as its base,
an exact matching head SHA and the owner's exact-revision intent comment.
The separate read-only AI assessment and write gate use that frozen revision.
They retain the full scored protocol, fresh PR verification, exact coverage,
evidence/history checks, native approval and existing branch protection. Failed
preparation or assessment fails the required approval job. Ordinary PR events
always load the controller from protected `main`; fork PRs cannot use this route.
Deleting an installation branch starts no installation or approval work.

The read-only assessment uploads its full source-bound record and emits a compact
digest. The separate approval job downloads that run's artifact, checks the
digest, recomputes scores, reconciles history and rechecks current CI/head/base.
It then records fresh approval and arms native auto-merge only when effective
protection and repository auto-merge are present; otherwise it posts one
fixed-text notice naming the missing setting classes, withholds the merge and
the job still succeeds (see the README). No provider key enters the approval or repair writer. The author
token enters only the repair writer. Same-revision intent comments reassess
metadata without rebuilding the application container.

Automatic integrations reference the stable bootstrap as `scripts/resolve@main`, resolve protected
Clouseau main once and use its frozen SHA and computed digest throughout the
workflow. [Automatic CI upgrades](automatic-ci-upgrades.md) bind receipts,
assessment, scoring, approval and merge to that selection; normal central
releases need no consumer pin or digest PR. Legacy fixed installations retain
their explicit full-commit pin; new installations use `@main`. Both required native checks must
come from GitHub Actions; main requires strict up-to-date checks, stale-review
dismissal, last-push approval, no deletion, no force pushes and no bypass actors.
The installing administrator verifies those settings; routine tokens do not
receive repository administration permission.

Merge, deployment, live health and post-deployment wiki publication remain
separate results. This protocol preserves their existing handoff and never
declares delivery merely because a PR merged.

The inspector selects source IDs and line ranges. The controller supplies their
literal text, derives unit paths from complete file accounting, and derives every
technical finding's path from a concrete changed-source anchor. Atomic defect
grading always receives that causal anchor together with the factor's citations.
These fields cannot be invented independently by a model.

Run `node test/evaluate-acceptance.cjs` manually with both provider keys for the
read-only eight-case qualification, including multi-file maintenance with executed
tests and corresponding documentation. Its complete artifact is written to
`work/acceptance-evaluation.json` in the working directory. No workflow runs this
qualification. Passing synthetic cases is qualification evidence, not proof of
a genuine unattended merge or automatic repair.
The known-defect case requires a separate bounded Jev adjudication against its
frozen trigger, causal regression and forbidden outcome. An unrelated blocking
finding in the same file cannot qualify detection. The original findings,
reference, adjudication and binding digest remain in the artifact. A transport
fixture tests framing only and never substitutes for this live judgment.

A purpose handoff must accompany a capability whose upper fit is below 80.
An inspector's request to authorize an internal framework cannot itself make
that framework a product direction; unnecessary machinery remains repair work.
Technical necessity and severity are graded for distinct runtime, data, security,
compatibility, or verification consequences. Product scope and proportionality
are still enforced by the independent product scores and scope gate.


## Dependency lockfiles are reviewed as derived summaries

A generated lockfile can be hundreds of kilobytes and would otherwise exhaust the
300,000-character source bound or the 900,000-character evidence budget on its own.
When a changed file's name is a known lockfile (`package-lock.json`,
`npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `uv.lock`, `poetry.lock`,
`Cargo.lock`, `Gemfile.lock`, `go.sum`, `composer.lock`, `Pipfile.lock`; the one
table is `LOCKFILES` in `src/lockfile-summary.cjs`), neither its raw base/head text
nor its patch enters the snapshot. The snapshot carries one first-class source
instead, `kind: lockfile-summary`, `authority: derived`, which reviewers cite
exactly like any other source. `package.json`, manifests and every other file stay
normal source.

The summary is a parsed set difference between the exact base and head bytes. It is
pure (text in, text out; nothing is executed, fetched or read), deterministic
and sorted, and covered by the snapshot digest. Each package is described by its
version, source (registry host, git, URL, file or workspace), the presence and a
fingerprint of its integrity hash, and flags (install script, dev, optional,
alias, credentials in a URL). A dependency swap is never hidden. These carry a
`RISK[...]` tag and are listed first, in full:

| Case | Tag |
| --- | --- |
| Resolved URL, registry host or artifact host changed | `source-changed` |
| Package moved from a registry to git, URL, file or a path | `left-registry`, `non-registry-source` |
| Integrity changed while the version did not | `integrity-changed-same-version` |
| Integrity dropped | `integrity-removed` |
| Registry package without integrity in a format that records it | `no-integrity` |
| Package added from a plain-HTTP registry | `insecure-registry` |
| Install script newly flagged (also on a new package) | `install-script-added` |
| Version went down | `downgrade` |
| Name aliasing a different package | `alias-added` |
| Credentials embedded in a URL (never shown) | `url-credentials-added` |

Install-script flags exist only where the format records them (npm `hasInstallScript`, pnpm `requiresBuild`).

Added and removed packages are listed after the flagged ones. Plain version bumps
from an unchanged source come last; if they exceed the bound the summary ends with
an explicit `... N more version-only updates not listed here` line, and the header
counts every category. Nothing else is ever truncated: when flagged, added or
removed packages cannot be listed within 3,000 lines and 250,000 characters, the
lockfile is not summarized. Moving a package within the tree without changing its
version, source, integrity or flags is not a change.

Only the canonical layout each tool writes is accepted: a line a parser would skip
(a flow-style `packages: {...}`, a different indentation, duplicated sections or
fields, comments after a section key) fails closed as invalid syntax, because a skipped
entry would hide its resolved source.

Only package entries are compared. Other lockfile content (for example pnpm
`importers`, `overrides` or patched-dependency hashes) is not part of the summary;
the manifests that declare it are normal source.

A lockfile that cannot be summarized fails closed with a fixed reason: unsupported
lockfile version (npm lockfileVersion other than 3, pnpm other than 6 and 9, Cargo other than 3
and 4, and so on), invalid syntax or structure, not UTF-8 text, larger than
1,000,000 bytes, too many changes, or a rename between formats. The raw evidence
behavior is unchanged for that file and the snapshot records
`lockfile_failures`. If the raw text then does not fit (over 300,000 characters or
the evidence budget) the review is `review_incomplete` with cause
`lockfile_unsummarizable`, naming the file and the specific reason instead of the
generic budget message. A newly added or deleted lockfile is summarized too.
When GitHub omits the patch of a very large lockfile, the summary needs none.

The hosted review, the local review and the verification of a signed local
receipt run the same function on the same bytes. CI never trusts a signed summary:
`verifySources` fetches the base and head lockfiles at the live revisions,
recomputes the summary and requires it, and the file's binding to it, to equal the
signed evidence exactly, so a derived item cannot differ from what the
repository contains. Summaries of the same bytes are identical everywhere.

## Review convergence and completeness

New snapshots carry `review_manifest_version: 1`. Both the local harness and CI
use the same source/dependency manifest and finding-reopening rules. Historical
records without that marker remain readable; they do not acquire new claims.

Each review inventories every supplied immutable source as inspected, excluded
with a cited reason, or missing. Nonempty changed source cannot be excluded.
A rejection of the inventory or of the changed-file accounting names the file and the step that repairs it, for example
`changed source cannot be excluded: src/a.py has content, so mark it inspected and cite a quote from it`; the local review
hands that sentence back to the agent, and the hosted notice shows it because it is a plain constant plus a file of the pull request.
The structured response schema requires inspected and excluded coverage
dispositions to select one `primary` proof ID and an `additional` array of distinct
supplied proof IDs. Missing dispositions omit the citation field. The controller
flattens only the model-selected proofs into the existing evidence array, and
materializes an empty array for missing context. Factor and gate citation arrays
retain their existing format. This uses supported object and enum constraints:
[DeepSeek strict tools do not support array cardinality keywords](https://api-docs.deepseek.com/guides/tool_calls/#array).
The existing evidence validator remains authoritative; no citation is invented
for an uncited claim. Coverage proof objects reject malformed selections and
repeated raw proof IDs.
Coverage proof objects use the same bounded coordinate resolver as legacy
arrays: a coordinate inside a supplied proof chunk selects that exact chunk.
Distinct coordinates selecting one chunk retain the existing canonical set
semantics. Unknown sources, unsupplied chunks and out-of-range coordinates remain
invalid; no source or citation is invented.
Inspected dependencies require direct evidence from the current head. A relevant
missing dependency has empty inspection evidence and makes review completeness
unresolved even when tests and exact coverage pass. Source requests expand the
same immutable snapshot; earlier investigations must then reconverge. Source and
request limits fail closed; no truncated context can produce a partial approval.
The manifest records evidence availability and the investigator's assessment; it
does not prove the model's semantic attention or that every possible defect was found.
The grading phase independently checks material-source completeness against the
trusted contract and the entire claimed source/dependency inventory. An explicit
inspection requirement cannot be waived merely because the change is test-only
or its dependency is unchanged. CI delegates this atomic check to Jev with the
existing uncertainty route; local review uses the authenticated harness. Only a
fully established complete condition can retain a satisfied gate. Missing or
uncertain evidence downgrades it to unresolved, and a grade can never upgrade an
inspector's existing unresolved or violated gate. Product formulas stay unchanged.

Fixed and dismissed findings retain their dispositions, reasons and revision
history across unrelated pushes. Titles, line offsets and rename paths do not
independently create a new defect identity. An investigator must reuse the prior
identifier for the same causal obligation. Reopening requires an explicit reason
and current-source evidence different from the closure evidence. Merely repeating
a claim or changing its title cannot reverse a previously accepted repair. A real
regression to the original defective bytes can reopen the existing finding.
Evidence hashes preserve literal case and whitespace. Distinct causal defects
remain separate even when they share a path and requirement.
Conflicting interpretations remain unresolved until the cited evidence supports
a resolution; they cannot silently authorize an undo. History limits stop review
instead of dropping old decisions. Detailed transitions remain in the expandable
audit, keeping the initial report concise.

## Code-owner merge authority

When CODEOWNERS exists on the protected base, protocol v2 automatic merge requires the PR's GitHub author to be a verified
code owner for every changed path, including both paths of a rename. Clouseau
reads the first CODEOWNERS file in GitHub's precedence order from the exact
protected base revision, applies the last matching rule, and checks current
repository write access and team membership. The documented `docs/*` pattern
matches immediate files only; use `/docs/` for all descendants. Ambiguous
terminal prefix patterns such as `/private*` require manual ownership verification
instead of granting authority through an earlier broad rule. Changes to CODEOWNERS
are protected review controls. Uncovered paths, unsupported patterns, email-only
identities or unavailable membership evidence never grant automatic merge.

When `merge_mode` is omitted and all three supported CODEOWNERS locations return
confirmed absence on the protected base, the optional ownership gate is inactive.
An explicit `"merge_mode": "automatic"` instead requires configured CODEOWNERS:
absence never authorizes automatic merge. This strict choice applies both to
native protected merges and the private-plan path below. Other review, coverage,
test and branch-protection gates remain mandatory. Permission or API errors are
not absence; an existing empty or malformed file still blocks. This does not
infer code ownership from general write access. A proposed CODEOWNERS file
cannot supply its own protected-base authority.

A PR from another author can receive a passing AI review and bot approval, but
Clouseau disables an existing auto-merge request and never enables a new one.
The required gate remains blocked until current-head human code-owner approvals
cover all paths. Dismissed, stale and bot reviews do not satisfy that requirement.
After the owner approval, the trusted metadata gate can be reassessed; passing it
still leaves automatic merge disabled and requires a manual merge. Review and
merge authority are independent. Native tests, coverage and protection remain
mandatory. Legacy v1 consumers must upgrade to v2 to receive this restriction.

An accepted protocol-v2 configuration can set `"merge_mode": "manual"` when all
merges must remain with a code owner. This mode requires repository auto-merge
to be disabled, disables any surviving PR auto-merge request and never dispatches
deployment. Owner-authored PRs can receive automated approval after the same
verification and acceptance checks, but are never automatically merged. External
contributors still need fresh human code-owner approval for every affected path when CODEOWNERS is configured,
and a manual merge. Proposed configuration cannot select its own merge authority.

The controller enforces available protection in manual mode. It permits the
absence of host enforcement only after GitHub returns the specific HTTP 403
request to upgrade the private-repository plan, the repository is verified
private, and the branch is verified unprotected. It does not interpret arbitrary
403/404 errors or missing rules as that limitation. Settings and protection are
read again before approval; enabling auto-merge or revoking ownership stops the
write. Public repositories and private repositories with available protection
must satisfy the full protection contract. The report distinguishes independently
passed review and tests from unavailable host enforcement. On an unsupported
private plan, GitHub cannot prevent a trusted maintainer from ignoring a failed
check. Manual mode continues to require manual merge.


### Incomplete reviews are always visible

Every `review_incomplete` assessment carries a fixed `cause` (for example
`provider_key_missing`, `provider_key_invalid`, `provider_rejected`,
`provider_payment_required` (HTTP 402), `provider_unavailable`, `local_receipt_required`,
`evidence_incomplete`; every class is listed in [notices and their causes](notices.md)). The `receipt_protected_controls` notice states the exact
command a maintainer posts, `/approve-intent <full head SHA>`. Notices never name
an artifact; the diagnostic is in the assessment job log. A local receipt that does not verify is never a cause by itself: it is
ignored with a notice that names the receipt's own cause class and numbered steps, and CI reviews the change itself (see
[local review](local-review.md#a-receipt-that-does-not-verify-is-ignored)). The `assess` step raises a warning annotation, and the
`gate` creates (or updates in place) one `<!-- clouseau-review-incomplete -->`
comment with the cause class, the specific reason and numbered next steps. Raw error text, provider
responses and credentials are never forwarded: only fixed causes, HTTP status
digits and variable names appear. Provider credentials are validated for shape
(`DEEPSEEK_API_KEY`, `TYPESAFE_API_KEY`: no whitespace or line break, printable
ASCII, not wrapped in quotation marks, at most 512 characters) before any
request, by `check-provider` and by every review transport. A malformed value is
refused, never trimmed or repaired; re-save the secret as the bare key.

### Controller-enforced owner merge on an unavailable private plan

An accepted protocol-v2 `"merge_mode": "automatic"` explicitly selects strict
code-owner-only automation. On protected repositories it preserves the normal
native protected auto-merge path. On a private repository whose branch is
positively unprotected and whose rules endpoint returns the exact documented
HTTP 403 upgrade-plan error, Clouseau can instead finalize owner work through
its acceptance controller. Repository native `allow_auto_merge` must remain
`false`; no native merge request is armed. Arbitrary authorization errors,
missing rules, public repositories and available-but-disabled protection fail.
This exception never bypasses or weakens available protection.

The write occurs inside the validated acceptance gate, after deterministic
record and score validation, all configured verification steps (including full
tests and exact line/branch coverage), purpose authorization where required,
current ownership of every old/new path and a freshly observed current-head
GitHub Actions bot approval. Immediately before the atomic write it revalidates
the recorded purpose and authorization, finding ledger, exact technical receipt
and any local receipt signature, expiry, revocation, engine and immutable source
bindings through the existing validators. These checks make no provider calls. Missing, dismissed or stale approval, outstanding
human change requests, missing ownership and unavailable membership fail closed.
External/non-owner contributions can receive bot approval but still need
current-head human code-owner approval and manual merge. A proposed ownership
file or merge policy never authorizes its own change.

This route supports distinct source/base branches in the **same repository**,
with the exact accepted base already an ancestor of the reviewed head. It uses
GitHub's [atomic `updateRefs` transaction](https://docs.github.com/en/graphql/reference/git#updaterefs):
a base before/after compare-and-swap and a source-ref no-op compare-and-swap,
both with `force: false`. A changed source or base rejects the whole transaction;
there is no weaker REST merge fallback. The resulting history fast-forwards to
the exact reviewed commit rather than generating a squash commit. Fork sources,
missing refs and a stale base require repair/review or manual merge.

GitHub records this as an [indirect PR merge](https://docs.github.com/en/pull-requests/reference/pull-request-merges#indirect-merges).
The controller verifies the merged PR and resulting base both identify the exact
reviewed head. Native `merged_at`, `merged_by` and merge event audit are observed
separately from the controller's acceptance evidence. A nondefault reference
qualification proved paired no-op source CAS, atomic rejection and the native
merged audit; it does not establish an application's hosted acceptance proof.
If the write succeeded but the audit is not observable yet, stop and inspect;
do not retry blindly or report an unobserved success.

This is **controller-enforced delivery**, not native protected delivery. GitHub
cannot prevent another trusted writer from manually ignoring failed checks on
that plan. Writes using `GITHUB_TOKEN` may suppress follow-up push workflows;
keep the supported separate `finalize` deployment handoff where configured.
An ancestry merge is not deployment, live health or documentation publication
proof, and a deployment contract remains separately authorized. Standalone
`finalize` cannot authorize an unmerged private candidate: only the validated
acceptance gate can perform this transaction. When the gate succeeded without
merging (a code owner must merge, or settings are insufficient), `finalize`
finds nothing to finalize and returns without merging, dispatching or failing.

### The base moved after approval

An assessment, any signed local receipt and the exact-head bot approval are
bound to the head **and** the base they were produced against. When another PR
merges first, the accepted base is stale. Clouseau never merges on that stale
evidence and never weakens the exact-head requirement, including for protected
controls. Instead, when only the base differs (same open PR, same assessed head),
the `gate` (and the controller-enforced owner merge, at each re-check up to the
atomic write) fails with `Needs branch update` and posts one idempotent
`<!-- clouseau-needs-branch-update:<head>:<base> -->` comment naming the old and
new base. Re-running the failed job cannot succeed because its assessment is
bound to the old base.

The next step is to update the PR branch ("Update branch", `gh pr update-branch`
or a merge commit) with the author's own credentials. That push starts normal
verification, a fresh independent review (and, where required, a fresh local
review receipt for the new head) and then the merge. Clouseau does not update
the branch itself: a push authenticated with the workflow `GITHUB_TOKEN` does not
start the verification workflow, so the new head would have no tests, coverage
or review evidence. A changed head is a new revision and is never reported as a
base move.

## Rust tests inside the production file

Rust unit tests sit in the file they test, in a `#[cfg(test)] mod tests { ... }` with `#[test]`, `#[tokio::test]`
(any `path::test`), `#[rstest]` or `#[test_case]` functions, so no separate test imports the file. The supplied-test
check for a changed `.rs` file therefore also accepts either of:

- a changed line (added, edited or removed, in a new or existing file) inside an in-file test module that holds a test
  function. Braces, attributes and `#[cfg(test)]` inside comments, strings and character literals are ignored, a module
  with unbalanced braces or no test function does not count, and `#[cfg(test)] mod tests;` (tests in another file) does
  not count;
- a supplied Rust integration test under `<package>/tests/` with a `use <crate>::<module path>` statement (`crate` or
  any name except `std`, `core` and `alloc`) for the file's module path under `<package>/src` (`src/a/mod.rs` is `a`;
  `lib.rs`, `main.rs`, `mod.rs` at the root and files outside `src/` have no module path).

Production lines changed in a file whose in-file test module is untouched stay held, as does a file with no tests: the
engine holds sources and patches, not executed lines, so it cannot show those tests reach the change. That the tests
run, and that the changed lines are covered, is the repository's coverage gate (`changed_lines`, lcov) and not this
check. The crate name in a `use` is not resolved against `Cargo.toml`. Other languages are unchanged.
