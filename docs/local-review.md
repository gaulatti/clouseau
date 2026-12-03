# Local review and CI receipt reuse

The canonical `skills/clouseau` skill runs Clouseau with a locally authenticated
coding harness. Installation refreshes protected public Clouseau main into one
shared user cache and registers the skill globally. Application repositories
contain their purpose and verification recipe, not copies of the review engine.

## Separate installations

Run `bash scripts/install-agent` from Clouseau, or use bastille's managed startup
bootstrap. The installer creates only a shared source cache, user-wide skill
links and the `clouseau` launcher. It creates no Actions files, provider secrets,
CI dependencies, signing credentials or branch rules. Explicit installer
`--prefix` and `--cache-root` paths support separate user profiles and isolated
installation checks without changing a home directory.

The launcher checks source freshness before every invocation. It loads an
immutable checkout for that run and preserves modified caches or unrelated
installed skills with an explicit error. An unavailable update does not silently
activate stale code. Codex and Claude Code use their existing authenticated
account stores; Clouseau makes no direct DeepSeek/Jev requests in local mode.

## Temporary directories

A run leaves no temporary directory behind. It creates `clouseau-harness-*` for a
harness call and `clouseau-wiki-index-*` for a wiki publish in the system temp
directory. It creates `clouseau-base-*`, the clean base-revision checkout used for the
`changed_lines` coverage baseline, in the work directory
`~/.local/share/clouseau/work` (inside the CLI's state directory, created with mode
0700 when missing). Each directory is removed when the step that made it ends, on
success or error, and again when the process exits or receives SIGINT, SIGTERM or
SIGHUP (exit status 128 plus the signal number). Anything that must survive a run, such
as a resumed agent exchange, lives under the state directory, never in a temporary
directory.

The base checkout lives under the home directory because the base revision's
verification runs the repository's own recipe there, and a recipe step may bind-mount
that checkout into a container with Docker Compose. Docker VMs on macOS, such as
Colima's `default` profile, share only the home directory by default. The system temp
directory (`/var/folders/...` on macOS) is not shared, so a container started against a
checkout there would see empty mounts. No extra Colima mount is needed.

At startup the launcher also removes directories that an earlier process left behind
because it was killed outright, in both the system temp directory and the work
directory: names of exactly the form `clouseau-v8-*`, `clouseau-v8-empty-*`,
`clouseau-base-*` or `clouseau-harness-*` (prefix plus the six random characters) that
are real directories (symlinks are never followed) and were last modified more than 24
hours ago. Errors are ignored. The `clouseau-v8-*` names were left by the engine's own
coverage tests, which now remove their fixtures. A `git worktree` entry whose checkout
was removed this way is pruned by `git worktree prune`.

## Local-only repository configuration

Commit `.clouseau-local.json` on the accepted base. It is independent of GitHub
Actions and contains no provider settings:

```json
{
  "version": 1,
  "base_branch": "main",
  "readme": "README.md",
  "repository_policy": "AGENTS.md",
  "verification": [["npm", "run", "test:coverage"], ["npm", "run", "typecheck"]],
  "coverage": {
    "format": "istanbul",
    "report": "coverage/coverage-final.json",
    "source_directory": "src"
  }
}
```

`llvm` and `lcov` (production sources only; `DA` lines and `BRDA` branches) are also supported. A version 2 `lcov` part may add
`source_suffixes` (for example `[".swift"]`, see [changed-line coverage](changed-line-coverage.md#swift-rust-and-other-lcov-languages)) to cover
a non-JS/TS language. The shared parser requires complete, nonempty exact
line/branch counters. Commands run as argument arrays, without shell expansion.
The accepted base supplies the recipe; a change cannot weaken its own checks.
The source checkout must be committed and clean before review. Verification
artifacts should use the repository's established ignored output locations.

### Multiple native coverage artifacts

Version 2 keeps separate native reports for applications with multiple source
roots. Its `coverage` field is a nonempty array with at most 32 explicit parts:

```json
{
  "version": 2,
  "base_branch": "main",
  "readme": "README.md",
  "repository_policy": "AGENTS.md",
  "verification": [
    ["python3", "-m", "coverage", "run", "--branch", "--source", "backend", "-m", "unittest", "discover", "-s", "backend/tests"],
    ["python3", "-m", "coverage", "json", "-o", "coverage/backend.json"],
    ["npm", "--prefix", "frontend", "run", "test:coverage"]
  ],
  "coverage": [
    {"format": "coveragepy", "report": "coverage/backend.json", "source_directory": "backend"},
    {"format": "istanbul", "report": "frontend/coverage/coverage-final.json", "source_directory": "frontend/app"}
  ]
}
```

Only the six documented top-level fields are accepted in version 2: `version`,
`base_branch`, `readme`, `repository_policy`, `verification`, and `coverage`, plus the documented optional fields
(`OPTIONAL_LOCAL_KEYS` in `src/coverage-plan.cjs`): today [`review_reuse`](#reusing-answers-in-clouseau-review-opt-in),
`review_history` and [`timeout_seconds`](#verification-command-timeouts), which both versions accept. Every reader of the file checks against that one list: `readLocalConfig` (local review,
refresh and installation), `coverageParts` (strict in CI's attestation, lenient locally) and the coverage gate's own recipe
reader, which `plan`, `totals-plan`, `changed-plan` and `declared-plan` use on the base branch's file in consumer CI.
Misspelled or additional policy fields fail before local command execution and at the CI data entrypoint (the gate says
`Unknown version 2 coverage recipe field`). Each coverage part likewise accepts only its three
documented fields, plus the optional `package_directory` that only [declared coverage](declared-coverage.md#monorepos-one-declaration-per-part) reads and, for `lcov` and `cobertura` parts, the optional `source_suffixes` list. Version 1 keeps its existing compatibility behavior.

Adapt commands to the repository's real test suite. The runner passes argument
arrays directly, runs every command, and checks each untouched native report.
It does not generate a combined artifact or reinterpret counters. Native
measurement requires a complete application inventory and nonempty measured
lines. Local AI review records valid partial counts and unavailable, invalid or
unverified coverage honestly, then runs regardless of the percentage. It does
not label an old artifact as this run's verified coverage. CI's separate exact
coverage gate still requires 100% lines and branches for every part (unless the protected configuration opts in to [changed-line](changed-line-coverage.md) or [declared](declared-coverage.md) coverage; local status stays advisory exact either way). A genuinely
branchless part may have zero branches when another part supplies measured
branches; an entirely branchless plan fails that CI gate. One part cannot
compensate for another part's missing or uncovered data.

Report and source paths must be repository-relative. Resolved source roots must
exist and must not overlap, and report paths must be unique, including aliases.
Both recipe versions accept `source_directory: "."` for the complete repository
root, including executable root configuration and nested application sources.
A version 2 root part cannot appear alongside another part because their source
roots overlap. The canonical `.` spelling is allowed only for a source directory;
report and other paths keep their existing restrictions. A root recipe still
rejects missing native source measurements and uncovered counters.
Paths that escape the checkout fail. There is no arbitrary exclusion option.
Generated application code, executable configuration and entry points remain
in scope. Native JS/TS inventory excludes declaration-only `.d.ts` files,
`*.test.*`/`*.spec.*` files and the fixed `test`, `tests`, `__tests__`, `.git`,
`node_modules` and `vendor` directories. Native coverage.py uses its documented
Python test/dependency conventions. Those non-application entries may appear in
a native report but cannot contribute passing counters.

Version 2 supports native measurement through the complete-inventory `istanbul`,
`coveragepy`, `go`, `gooutcomes`, `lcov` and [`cobertura`](dotnet-coverage.md) adapters. Version 1's single-report interface, including LLVM,
remains supported. Unsupported native formats are reported as unavailable local
coverage; they do not suppress AI review or acquire invented counters. CI still
rejects unsupported formats. LLVM multi-root plans require a complete
compiled-source inventory capability and are not measured by version 2.
Go is measured only through the `go` adapter, whose lines are statements and
branches are basic blocks ([native Go coverage](go-coverage.md)).

The accepted base supplies the complete recipe in normal local review. Local
evidence records actual command outcomes, the digest of each command's complete stdout
and stderr and their tails (the last 128 characters of a command that succeeded, the last
4,096 of one that failed, with `stdout_bytes`/`stderr_bytes` stating the full length wherever a stream was cut), native counters when valid,
artifact digests and freshness, unavailable-coverage diagnostics, and the accepted
configuration digest. A nonzero command is not assumed to have failed only
because of coverage. One frozen engine checks every part throughout the review.

CI invokes the same shared verifier through `operation: coverage` with
`coverage-config`. That input accepts only a **version 2** recipe: a version 1
file fails with `Coverage gate failed: A multi-artifact coverage recipe requires
version 2`. A repository whose CI uses `coverage-config` therefore commits
`.clouseau-local.json` as version 2 with a one-element `coverage` array (the
version 1 example above is for local-only use or for the legacy
`coverage-report` + `source-directory` inputs). Supply the recipe from the exact accepted base, separately
from the candidate checkout. For example, in an unprivileged PR verification
job with no provider credentials:

```yaml
- uses: actions/checkout@v4
  with:
    ref: ${{ github.event.pull_request.head.sha }}
    fetch-depth: 0
- name: Read accepted coverage recipe
  env:
    BASE_SHA: ${{ github.event.pull_request.base.sha }}
  run: git show "$BASE_SHA:.clouseau-local.json" > "$RUNNER_TEMP/accepted-coverage.json"
# Run the repository's actual tests and native instrumentation here.
- uses: gaulatti/clouseau@FULL_REVIEWED_COMMIT_SHA
  with:
    operation: coverage
    coverage-config: ${{ runner.temp }}/accepted-coverage.json
```

The coverage action reads that JSON as data and never executes its verification
commands. Do not supply proposed PR policy as the accepted recipe. Configuration
selection belongs to trusted workflow wiring; source execution, credentialed
assessment and the write-capable controller remain separate. `coverage-config`
cannot be combined with legacy `coverage-report` or `source-directory` inputs.
The legacy single-report inputs are unchanged.

Store the requirement outside the checkout, then run:

```bash
clouseau review --directory /path/to/repository --base origin/main \
  --request-file /path/to/requirement.txt --harness codex
```

Verification subprocesses and the native coverage parser receive the same
credential-filtered environment as initial installation: inherited variable names
matching `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `CREDENTIAL` are removed.
Nonsecret runtime and tooling variables remain available. Repository verification
commands supply their own nonproduction fixture configuration. PEM private-key
output is rejected before it can enter AI evidence.

### Verification command timeouts

Each verification command may run for 300 seconds. A repository whose suite takes longer on a busy workstation declares
the time it needs in the protected recipe, as `timeout_seconds`: an object from the index of a command in `verification`
(counting from `"0"`) to a whole number of seconds from 1 to 3600:

```json
"timeout_seconds": {"0": 1800, "1": 900}
```

A command without an entry keeps 300 seconds, as do additional checks (`--additional-checks`): `timeout_seconds` indexes
only the recipe's own commands, and an additional check is recorded with `additional_check: true`. The file is read when
the review starts: a value above 3600, a value that is not a whole number, or an index that is not a verification command
refuses the review before any command runs. The declaration is part of the recipe the receipt binds.

A command that reaches its limit is stopped and recorded as timed out, in ordinary local review and in initial installation
alike (installation runs its recipe through the same runner). Where the engine carries the verification supervisor
(`src/verification-supervisor.cjs`), the runner starts every command under it, and the supervisor also ends everything the
command started; an engine without it stops the command itself with `SIGKILL` at the limit (not `SIGTERM`, which a command
can handle and keep running past its limit). Without the supervisor, processes the command itself started are not ended
and can outlive the review, as before.

The refusal names the command, the limit and the remedy: `<command> timed out after 300 s; raise timeout_seconds in the
recipe or run on a quieter machine`, or, for an additional check, `<command> timed out after 300 s; additional checks always
have 300 s and timeout_seconds does not apply to them: shorten or split the check, or run on a quieter machine`. A review
that signs nothing shows the same facts as the local notice `verification_timed_out`
([notices](notices.md#local-review-notices)), and a timed-out command gets no other notice from the output it printed
before it was stopped. A signing review (an enrolled identity) refuses with that sentence instead and shows no local notice.

### Agent-driven review inside an AI harness

The headless `--harness codex|claude` form launches a separate child process per
model session. It is for a person at a plain terminal. Inside Claude Code, Codex
or opencode the calling agent supplies those sessions itself:

```bash
clouseau review --directory /path/to/repository --base origin/main \
  --request-file /path/to/requirement.txt --agent opencode
```

`--agent` accepts `claude`, `codex` or `opencode` and excludes `--harness`.
The controller still owns real verification, immutable sources, citations, grading
formulas, the finding ledger and the decision. When it needs a model session it
writes `request-NNNN.json`, the full `prompt-NNNN.txt` and `schema-NNNN.json` under
the review cache's `agent/` directory (outside the checkout), prints
`status: awaiting_agent` and exits with code 3. The agent starts a fresh subagent
or session that sees only those files, has it write a JSON answer to the request's
`answer_file`, and registers it:

```bash
clouseau respond --agent-request REQUEST_FILE --answer ANSWER_FILE --session SESSION_ID
```

The `awaiting_agent` output already prints this command with a valid, unused session identifier in place of
`SESSION_ID`, and a `session_rule` field that states the rule: 8 to 128 characters, letters, digits and `. _ : -`
only, starting with a letter or digit, never reused for another request. Any identifier that satisfies the rule may
replace the suggested one.

`prompt-NNNN.txt` is the policy text followed by the evidence, laid out over many lines instead of one line of up to hundreds of
kilobytes. The layout is applied only when printing the parsed evidence compactly gives back the original bytes exactly (so no
number or string is altered); otherwise the file is the original prompt. The request digest, the reuse key and answer
validation always use the original prompt, never the file.

The schema file is compact JSON Schema that states each repeated subschema (chiefly the
proof-ID enumeration every citation site shares) once under `$defs` and points at it with
`"$ref": "#/$defs/NAME"`; it is the same constraint as the full inline schema, a few KB
instead of hundreds. `respond` validates the answer against the request schema (the
supported subset, with only those `$defs` references, fails closed on unknown keywords), refuses a session identifier already used for
another request in the exchange, and allows three attempts per request. An answer key the schema does not declare is not a
rejection: `respond` strips it before validation and names it (`ignored: {count, fields}`, at most 20 paths) in its output,
the registered response and the review journal (`observations.jsonl`). Only the stripped answer is validated, registered
and hashed (`response_digest`). A missing required field, a wrong type or a value outside an enum still rejects. A rejected answer's reason is passed to the next
attempt. When an examiner or challenger drops or rewords a concern from its own earlier draft, the reason names that finding.
For a restatement under the same identifier, it also names the first field that differs (cause or obligation) and quotes the
earlier text, so the next fresh session can retain it verbatim or resolve it with current-source counterevidence. Repeating
the identical `review` command then resumes: it reuses the one recorded
verification, requires the same frozen evidence digest, replays accepted answers
and stops at the next pending session. A request whose stored digest no longer
matches stops the review rather than guessing.

An in-flight agent review is pinned to the engine revision that started it. The
launcher still refreshes protected main before every call, but a continuation of the
same head, base and requirement re-executes the recorded revision from the local
cache (`~/.cache/clouseau/revisions/<sha>`; the installer never prunes revisions, and
a pin under `~/.local/share/clouseau/pins/` is the reference that names one) and
prints one line stating the pinned revision and the newer one, once per newer revision (the pin remembers that it said so; a
still newer revision is announced again). The pinned checkout
must be an unmodified worktree of the installer's own cached source whose engine
digest equals the one recorded when the pin was made; otherwise the command fails and
nothing from it runs. A receipt is issued under the pinned revision, so CI, which
ignores a receipt whose engine differs from protected main, reviews the PR itself.
A new review (different head or requirement) uses the newest revision. Pass
`--engine latest` to drop the pin and restart on the newest revision; the pin is also
released when the review completes. A failure of the pinned engine is reported with the engine's own error message (its last 2,000
characters), not a bare exit status. `respond` needs no pinning: it validates against
the schema stored with the request.

Usage records for these sessions carry `harness` (`claude`, `codex` or `opencode`),
`execution: agent_session`, the supplied session identifier and digests of the
request, answer and stored response file. Receipt validation accepts them alongside
headless records and still requires distinct sessions for the examiner and
challenger investigation and grading phases. The controller cannot itself prove
that a subagent was isolated from the implementer, so this independence rests on
the runner's trust boundary and on the enrolled engine revision: CI accepts a
receipt only from a Clouseau revision the protected configuration enrolls, which is
where an owner decides whether to trust agent-driven receipts. The signed handoff,
`independent_ci_required` and `merge_authority: false` are unchanged.

Outside an AI harness, use `--harness claude` to run Claude Code headlessly. The controller runs real verification,
records its actual outcomes, captures immutable base/head sources and accepted
purpose, and starts separate examiner and challenger sessions. Coverage below
100%, a failing coverage command, or unavailable, malformed or unsupported
coverage does not prevent those local AI sessions. Additional source requests are bounded. Fresh
semantic grading sessions supply descriptive factor levels; the same Clouseau
code owns citations, formulas, thresholds and final decisions. No investigator
gets the implementer's conversation or the other investigator's conclusions.

The controller identifies this as a pre-PR assessment in both investigation and
grading. It requires the accepted local recipe, safe complete immutable source
and meaningful evidence for the changed behavior. Coverage percentage or
unavailable coverage alone does not force a failing AI quality verdict; actual
behavioral defects, deceptive tests and missing material evidence still do. The
review never rewrites failed or unavailable verification into a test pass.

New and cached CLI results identify `decision_scope: review_reuse_only`,
`independent_ci_required: true` and `merge_authority: false`, with local
verification and coverage status separate from the AI decision. A local
`auto_approve` verdict means passing AI quality evidence eligible for signed
reuse, not technical approval. CI audit, workflow and container execution remains
independent; a local receipt does not claim those results or authorize GitHub
approval. CI must pass every mandatory technical gate before approval or merge.

A source-line reference can be normalized only to an existing immutable catalog
block containing that line. The controller preserves the observation and reads
the literal source bytes; this correction needs no additional model request.
Unknown sources, out-of-range lines and unsupplied blocks still stop review.

Reports and response journals stay outside source control. A completed identical
input is not automatically reviewed again. Fix blocking findings, commit the
changed implementation and reassess. A negative or incomplete review never
produces an approval receipt. This initial receipt path targets a new PR without
an unresolved existing GitHub review ledger; it rejects an existing incompatible
ledger rather than dropping its findings.

## Receipt-attested verification

A receipt signed by an enrolled identity attests the repository's whole declared verification. `clouseau review` runs every command of the
accepted base `.clouseau-local.json` (plus any `--additional-checks`) and, **before spending any AI review, refuses to sign** (non-zero exit,
no receipt, no marker) unless all of the following hold on the exact head:

- every command ran and exited 0 (a tool that is not installed, such as `cargo llvm-cov` or `coverage.py`, is a refusal that names the
  command and the missing tool, never a partial signature);
- native coverage was produced by this run;
- the coverage gate CI enforces passes: exact 100%, or for the protected `coverage.mode` of `changed_lines` the changed lines and branches are
  covered with no repository-wide regression (the base revision is measured locally in a temporary clean worktree, as CI measures it), or
  for `declared` the minimums declared at the base.

Declare every check you want skipped in CI (tests, coverage, fmt, lint, frontend, infrastructure) as a command of `.clouseau-local.json`.
Without an enrolled identity nothing is signed and the review remains advisory. The signed verification record then carries
`attestation: {version, recipe, commands, coverage_mode, gate: "passed"}`; receipts issued before this change carry none, stay valid for the
AI review, and attest no verification.

In CI, `operation: attested` (inputs `config`, `github-token`; output `attested`) answers `'true'` only when the pull request's receipt passes
every check the assessment applies (signature, enrolled key and author, expiry, exact head and base, engine, signed sources against live
GitHub; under the protected `binding: "diff"` the normalized diff and the live base's recipe instead of the head, base and sources, see
[binding a receipt to its diff](#binding-a-receipt-to-its-diff-opt-in)) AND attests the accepted base recipe. Anything else (no marker,
expired, wrong head without that binding, old receipt, an error) is `'false'`. Gate any
workflow on it in a small job, as `examples/consumer-ci.yml` does:

```yaml
if: needs.attested.outputs.attested != 'true'   # on each test step, or on a whole job in another workflow
```

The skip is advisory; the enforcement is in the engine. When the configured `verification.job` succeeds with required steps `skipped`,
the engine accepts them only after verifying the same receipt itself in the trusted workflow; without a valid attesting receipt a skipped
required step is the failure it always was. A receipt expires (`max_age_seconds`), so re-run the workflow after expiry and the checks run;
the failure then names the receipt class (`receipt_expired` with its expiry instant) and that step, or `clouseau refresh --pr N` to renew
the receipt ([notices](notices.md#skipped-verification-step-without-an-attesting-receipt)).
The job named in `verification.job` must still exist and succeed, so keep it as a job whose steps are skipped rather than removing it.

A check that no receipt may stand in for stays in the workflow without an `attested` condition, and the configuration does
not list it. It may sit in `verification.job` itself or in another job of the same workflow. The gate requires the whole
verification run to conclude `success`, not only the listed steps, so its failure blocks approval like a failure of a
required step, and it needs no configuration key. In Clouseau's own CI, `verify` holds both kinds of step. The four
receipt-covered steps listed in `.github/clouseau.json` take the `attested` condition. Under a condition that never reads it
are the coverage-contract self-tests, which test the engine's coverage gate rather than the change, and
`scripts/review-compatibility verify`, which checks the review-semantics declarations against the merged tree. The
declaration check must stay outside the receipt: under `binding: "diff"` a receipt compares declarations by what they
declare, not by their digests ([receipt compatibility](receipt-compatibility.md)).

## Evidence size

The review cache's `snapshot.json`, the `record` output and the signed `receipt.json` are
written as compact JSON, without indentation (about 15% of a typical receipt); they parse
identically and the published artifact was already compact.

Serialized local evidence is capped at 900,000 characters. To keep large changes inside the cap
without dropping anything a reviewer judges, the local collector stores a file added whole once:
its snapshot entry keeps the patch header and `patch_body: "head_source"`, the body being exactly
the head source with every line prefixed `+` (consumers restore the identical patch). The pinned
engine seed (roughly 380 KB) is collected only when a workflow change adds or changes a
`gaulatti/clouseau/scripts/resolve@main` (or an existing `@<sha>`) reference; an ordinary edit of a workflow that keeps its reference
carries no engine source, and a reviewer can still request any of it. The seed is optional context: seed files that would use the last 150,000
characters are listed in `omitted_sources` with a reason, and reviewers can still request them.
A source a reviewer requests that would take the evidence past the 900,000-character budget is omitted the same way, with
the hosted review's reason `would exceed the total evidence budget` (one rule for both, `admitWithinBudget` in
`src/acceptance-sources.cjs`); the rest of the request is still read and the review continues. The omission's own `omitted_sources`
entry is counted after that check, so a review whose evidence is already within one such entry (about a hundred
characters) of the budget fails closed with the budget error instead; a source already in the evidence is never removed to
make room. A reviewer that then records
the omitted source as missing evidence leaves review completeness unresolved, and CI refuses such a receipt
(`receipt_completeness`). A change near the budget whose reviewers need large context is therefore signed only once it is
split into smaller pull requests, or reviewed by a chunked scheme that supplies that context.
Changed files, their base and head sources and contracts are never omitted; a change that exceeds
the cap with only that evidence is reviewed in bounded units (see "Chunked local review") unless the protected configuration disabled chunked review, in which case it fails closed.

## Enrolling a trusted runner

Consumers with neither accepted recipe nor CI policy use the separate
[explicit initial trust installation](initial-installation.md). Its frozen
owner/admin commit-comment grant and installation-only evidence cannot replace
ordinary approval or authorize automatic merge.

`clouseau init-identity` creates an Ed25519 identity outside the repository with
private file permissions. Its output contains only the public enrollment entry
and local identity-file path. Identity creation is explicit and is never part of
agent installation. The existing authenticated GitHub account supplies the
identity's `github_actor`.

An owner must install the public enrollment entry in protected CI configuration:

```json
{
  "local_review": {
    "mode": "required",
    "central_source": {"repository": "gaulatti/clouseau", "ref": "refs/heads/main"},
    "max_age_seconds": 172800,
    "keys": [{
      "id": "PUBLIC_KEY_IDENTIFIER",
      "issuer": "ENROLLED_RUNNER_IDENTIFIER",
      "github_actor": "ENROLLED_GITHUB_LOGIN",
      "public_key": "ED25519_PUBLIC_PEM",
      "revoked": false
    }]
  }
}
```

This source authorization requires the [automatic CI resolver wiring](automatic-ci-upgrades.md)
and its frozen SHA/digest; configuration alone cannot select an engine. Legacy
fixed installations instead enroll `reviewer_digest` and omit `central_source`.
The modes are exclusive, and only the central-source integration avoids recurring
release enrollment PRs.

Receipt lifetime: `issueReceipt` defaults to 48 hours (172800 seconds), and the
trust validator rejects `max_age_seconds` above 172800. Each consumer sets its
own `max_age_seconds` in its protected `.github/clouseau.json`; the example
configuration uses 172800, and consumers that still say 3600 keep one-hour
receipts until raised separately. A receipt that expires after CI skipped the
tests on its strength fails the skipped step, naming `receipt_expired` (see above). The first
[initial-installation](initial-installation.md) authorization deliberately stays
at one hour, and installation receipts are capped by it. A receipt remains bound
to the exact head SHA (or, under the protected `binding: "diff"`, to its
normalized diff), signed review history and reviewer digest, so a changed head
(or diff) invalidates it regardless of age.

Only existing protected configuration can enroll or revoke a key. A contributor
cannot authorize their own key through the proposed PR. Keys are restricted to
their enrolled native GitHub PR author. Set `revoked` or remove a key to reject
its future receipts. `optional` mode permits the separately installed CI AI
reviewer for PRs without a receipt, and for any receipt that does not verify (it is
ignored, see below). `required` mode needs no CI AI provider credentials.

Malformed, unknown-version, duplicate or mixed receipt marker claims are ignored
before any artifact is fetched, with the `malformed` notice: in `optional` mode CI
reviews the change itself, in `required` mode the outcome is `local_receipt_required`.
Do not normalize an invalid stamp; replace it with a fresh receipt.

The initial trust boundary is an enrolled maintainer workstation, including its
operator and privileged processes. The identity is not remote or hardware
attestation. A private key held by that operating-system account cannot protect
against malicious processes with equivalent account access. Such a compromise
can forge the runner's claims. Signatures protect receipt integrity and identify
the enrolled issuer; they do not mathematically prove that an LLM executed or
that its conclusions are correct. Stronger hostile-runner protection requires
an independently isolated execution/signing service and is not claimed here.

## Signed handoff

An enrolled runner selects its matching installed identity automatically. Use
`--identity /path/to/identity.json` to select explicitly when needed. The runner
requires an unmodified public Clouseau engine and the enrolled signer. CI
authorizes the exact engine separately from the signature. Legacy CI without a
trusted frozen-source selection still requires its configured digest. It records the exact Clouseau commit and binds the executable engine,
skill, scripts and policy by a SHA-256 content digest. Legacy fixed-digest installations permit identical engine content across squash
identities. [Automatic CI upgrades](automatic-ci-upgrades.md) require both the
exact selected central commit and its computed digest; no cross-version
compatibility is inferred. It verifies
the same source and installation remain unchanged before
issuing a passing receipt. Signing material is never placed in model packets,
child-process environments, project source, reports or the published artifact.
Protected review-control changes still require the separate owner-authorized
installation path; a local receipt cannot grant that authority. A current-head owner confirmation
is independently recorded and revalidated by CI when a signed review accompanies
a review-control change.

The receipt signs a domain-separated SHA-256 payload with Ed25519. It includes
the complete review record, exact repository/head/base, Clouseau and policy/config
identities, issuer/key, issuance/expiry, and a 256-bit random nonce. Publish it
before opening the PR:

```bash
clouseau publish --directory /path/to/repository --receipt /path/to/receipt.json
```

This creates a separate artifact commit and unique `clouseau-review/<nonce>` tag;
it does not change the reviewed source commit or checkout. Include the returned
`clouseau-local-review:v1` marker in the initial ready PR body. The complete
artifact follows the repository's visibility and contains reviewed source and
the requirement text; those inputs must be appropriate for publication there.

### Local refuses to sign what CI's receipt hold would refuse

Before it signs, `clouseau review` applies to the record the same receipt hold CI
applies when it reads a receipt (`src/receipt-hold.cjs`, shared by both):

1. `approvalHold` for every review, on the snapshot plus the importer discovery CI
   runs. CI discovers through the GitHub API; local answers the same two calls
   (`git.getTree` at the base, file reads at the head) from the checkout with
   `git ls-tree -r -l` and `git show`, so an existing test at the base that imports a
   changed file is found locally exactly as CI finds it.
2. For a chunked review, the open-seams rule: an integration disposition whose state
   is not `checked` holds the receipt.

When either holds, no receipt is issued. The review record is still written, the
outcome is `review_incomplete` (also in the local history, so the same revision is
not reassessed before a repair), a `Local review held (<rule>): ...` line goes to
stderr, and the result carries `receipt_hold`:

| `rule` | CI notice it prevents | Also named |
| --- | --- | --- |
| `integrity` | `receipt_integrity` | `reason` only |
| `completeness` | `receipt_completeness` | `missing`: `{role, unit, path}` for each coverage source or dependency a report recorded as `missing` (`unit` for a chunked review only), and `{omitted: true, path, reason}` for each omitted source |
| `untested` | `receipt_untested` | `files`: the changed production files no supplied or discovered test imports |
| `open_seams` | (chunked records) | `seams`: `{role, seam, state, units, reason}` for each open seam, `units` being its two ends |

```json
{"decision": "review_incomplete", "receipt_hold": {"rule": "untested",
  "reason": "no supplied test imports changed production code: src/handler.js",
  "files": ["src/handler.js"]}, "receipt": null, ...}
```

A review nothing holds signs exactly as before: the same record, receipt and output,
with no `receipt_hold` field. A review without an enrolled identity signs nothing and
is reported as before.

## Refreshing a pull request after its base moved

Every merge to the base leaves the other open pull requests behind it: GitHub reports `branch update needed`, and each
assessment and approval is bound to the old base, as is each receipt unless the protected `binding: "diff"` binds it to its
diff instead ([binding a receipt to its diff](#binding-a-receipt-to-its-diff-opt-in)). `clouseau refresh` does the author's manual routine for one
pull request, in the pull request's own checkout:

```bash
clouseau refresh --pr N --agent claude                       # inside an AI harness
clouseau refresh --pr N --harness claude                     # headless
clouseau refresh --pr N --request-file req.txt --agent claude   # an explicit requirement
```

`--request-file` is optional. Without it the requirement is the one of the last accepted (`auto_approve`) review of this
repository and branch: every accepted review stores its requirement text byte for byte as `request.txt` beside its record under
`~/.local/share/clouseau/reviews/<cache id>/`, with a `requirement.json` that binds it, and one pointer per repository and
branch (`requirements/`) names the newest. The command refuses, and asks for `--request-file`, when nothing is recorded for the
branch, when the record is unusable (pointer and record name different repositories, branches, heads or cache ids; the text no
longer hashes to the recorded digest; a part is a link, empty or over 20,000 characters), when the recorded head is not an
ancestor of the pull request head, or is already in the base (the branch name was reused after another pull request merged), or when that review also used
`--additional-checks` (they are part of its input and are not stored; pass both again). It never guesses among candidates.
Optional: `--directory`, `--identity`, `--additional-checks`, `--engine latest`. In order, and never otherwise:

1. refuse (see below), then `git fetch origin <base>`; if the pull request already contains the base tip, the receipt in the
   pull request body decides: one that still verifies for this head ends the command with `up_to_date`, any other is
   [renewed](#renewing-a-receipt-that-no-longer-verifies) (steps 3 to 5 below, no merge and no push of the branch). Under the
   protected `binding: "diff"`, when the pull request does not contain the base tip and its receipt still covers its diff, the
   base is merged and the normalized diff recomputed; if it is unchanged the merge is pushed with no review and the command
   ends with `updated`. The receipt is judged against the base being merged, as CI will judge the pushed head, not against the
   base sha GitHub reports (which can lag the branch): a base that changed a repository contract (`readme`,
   `repository_policy`) voids it with the diff unchanged, so the merged head is reviewed instead (see [Binding a receipt to its diff](#binding-a-receipt-to-its-diff-opt-in)); otherwise the steps
   continue on that merge;
2. check with `git merge-tree` that the merge is clean, then **merge** the base (`git merge --no-ff`, message
   `Merge origin/<base> into <branch>`). There is no rebase and no force-push anywhere in the command;
3. run the ordinary local review of the head (`clouseau review`, including its verification) with the answers reused as
   described below, and sign the receipt. The claimed title of the change is the pull request's own title (GitHub's), not the
   subject of the merge commit, which is only `Merge origin/<base> into <branch>`; a pull request with no title is refused;
4. `clouseau publish` the receipt (this pushes only the artifact tag `clouseau-review/<nonce>`);
5. replace the `clouseau-local-review:v1` marker in the pull request body (appended when there is none);
6. `git push origin HEAD:<pull request branch>`, once, as the last step.

It refuses, with a message that names the cause and before pushing anything, when: the worktree has uncommitted or untracked
changes; HEAD is not the head GitHub reports for the pull request (when the local branch only has commits on top of that head, the message
says how many are unpushed and that you must `git push` first, then refresh again); the pull request is closed, comes from a fork, is not the
checked-out branch, or is not against the configured `base_branch`; the harness is unknown or its program is not installed;
the base conflicts with the branch (the checkout is left untouched and the conflicting paths are listed); a hook refuses the
merge (it is aborted). It never pushes when the review does not pass (`repair_required`, `review_incomplete`, ...), when a
passing review produced no signed receipt (no enrolled identity), when the checkout changed during the review, when the
pull request closed or got another head during the review, or when the push is rejected (the body is then restored). After
a review that does not pass, the merge commit stays in the local branch: repair, commit and refresh again, or run `git reset
--hard <old head>` to discard it. An agent-driven refresh that returns `awaiting_agent` is repeated with the identical
command; it recognises its own merge commit (the pull request head and a commit of the base as parents), does not merge or
fetch again, and continues on the base it began with. While Clouseau main advances, the continuation runs on the engine revision
that started the exchange ([pinning](#agent-driven-review-inside-an-ai-harness)): through the `clouseau` launcher the pinned engine
receives your own `refresh` command, resumes it and finishes it (review, publication, marker, push), and its result is what you
see. If the pinned engine fails, its error message is shown.

### Binding a receipt to its diff (opt-in)

By default a receipt is bound to the exact head and base commits it reviewed, so every merge to the base voids the receipt of
every other open pull request. With the protected `local_review.binding: "diff"` in `.github/clouseau.json` on the base branch,
a receipt is bound to the **change** instead: it covers a pull request when the SHA-256 of the pull request's normalized diff
equals the SHA-256 of the normalized diff in the signed record (`src/receipt-patch.cjs`). The receipt format does not change:
the signed record already carries every patch.

The normalized diff is, per changed file in path order, its path, its status and (for a rename) its previous path, and its
hunks with every hunk header reduced to `@@`, so line numbers and git's trailing section text do not count. Every other byte
of a hunk counts, context lines and whitespace included. GitHub joins two git hunks that are one unchanged line apart; that
run of exactly seven context lines between two changes is split back into its two hunks on both sides. A summarized lockfile
contributes its path and status, and its derived summary is recomputed from the live lockfile bytes and must equal the signed
one apart from the revision it names.

| | Binding absent | `binding: "diff"` |
| --- | --- | --- |
| a different head commit (GitHub's branch update, a merge of the base) | `receipt_revision_head` | covered while the diff is unchanged |
| a different base commit | `receipt_revision_base` | covered while the diff is unchanged |
| signed full-file sources compared with the live repository | compared | not compared: the signed record is what was reviewed; each source must still name a signed revision |
| the repository's contracts (`readme`, `repository_policy`, for example `.github/clouseau.md` and `README.md`) | compared at the signed base, which must be the live base | compared at the **live** base: a base move that changed either voids the receipt (`receipt_source`, naming the file) |
| lines added above a hunk on the base | `receipt_source` | covered |
| any change to an added, removed or context line, or to whitespace | `receipt_source` | `receipt_source`, naming the file |
| a file added, removed or re-statused, another rename | refused | refused, unchanged |
| a compatibility declaration (`compat/declarations/<sha256>.json`) declared again after a merge | refused (its bytes changed) | covered while every declaration keeps its verdict over the same files (path, mode, deleted or not); only the content digests it pins may differ |
| a file without a GitHub patch | refused, unless the live sources prove it shows no text | refused, even an empty file or an identical rename: the live sources are not read |
| signature, enrolled key, author, expiry, repository, protected configuration and policy digests, engine and review semantics, passing decision | bound | bound, unchanged |

A compatibility declaration ([receipt compatibility](receipt-compatibility.md)) pins the full content of the semantic files
it covers. When the base gains a merged pull request that changed one of those files, merging the base makes the
declaration stale, and declaring again replaces it with a new file under a new name. Under the binding that replacement does
not void the receipt: a file added under exactly `compat/declarations/<64 hex>.json` whose whole content is a well-formed
declaration is compared by what it declares, its verdict (`compatible` or `incompatible`) and the files it covers with their
mode and whether each is deleted, and it is left out of the normalized diff. A changed verdict, a file added to or removed
from a declaration, or a declaration gained or lost voids the receipt (`receipt_source`). Any other file under that directory
(another name, another status, a body that is not one whole declaration) is an ordinary changed file. The required `verify`
job still checks every declaration against the merged tree, so a declaration whose digests do not match the code fails
there. The pull request's changed-file count still includes the declarations.

**What still voids a diff-bound receipt after a base move.** A change on the base branch to the repository's contracts
(`readme` and `repository_policy`, compared at the live base) or to the declared recipe (`.clouseau-local.json`, which the
test waiver compares at the live base) voids every open diff-bound receipt, by design: the change was judged against them. A
summarized lockfile's summary is recomputed from the live base and head lockfile bytes, so a base move that changed a
lockfile the pull request also changes voids it when the recomputed summary differs.

The test waiver follows the same binding: `operation: attested` answers `'true'` for a receipt whose diff matches and whose
signed `.clouseau-local.json` equals the live base's, so the tests are **not** rerun after a base move or an update-branch
merge. This is deliberate and has a cost: a break caused only by the base move (a semantic conflict between the reviewed change
and the new base) is found after merge, by the next run on the base. **Accepted limit:** no CI step reruns the attested tests
of a diff-bound receipt for any base move, including one that changed a file the pull request imports or calls but does not
edit; only a change to the declared recipe (`.clouseau-local.json`) or to the pull request's own diff makes CI run them. The run-consistency checks that compare the live pull
request between the assessment and the gate are unchanged; they protect one CI run from a push that lands mid-run.

`clouseau refresh` uses the same decision: under the binding it judges the receipt (including the diff, from the files GitHub
lists) before merging anything. When it stands, refresh merges the base locally and recomputes the normalized diff: if it
equals the diff before the merge (the base moved elsewhere, or on lines of a changed file outside every hunk), refresh pushes
the merge (a plain push, never forced) with no review and no new receipt, and answers `updated`. That keeps the branch strictly
ahead of the base, which the controller-managed merge requires. Only when the merge changed the diff (the base moved a line
inside a hunk's context) does refresh review the merged head, as it does without the binding. On an up-to-date branch it answers `up_to_date` whenever CI would accept the receipt. Who
updates the branch is therefore the author: by `clouseau refresh`, by GitHub's "Update branch" (`gh pr update-branch`), or by a
plain merge and push; the workflow token cannot, because its push starts no verification. A merge commit that leaves the
diff unchanged keeps the receipt valid end to end, at the assessment and at the gate (`verifyRecord`, and `verifySources` at
the gate's write boundary), which `src/acceptance-controller-binding.test.cjs` proves through an assessment and gate approval
of the merged head with zero AI calls. A receipt that no longer covers the diff is refreshed or renewed as usual.

`updated` never pushes a head that fails a cheap deterministic invariant of the repository; it does not run the verification
recipe. In a repository with compatibility declarations (a `compat/manifest.json` and a `compat/declarations/` directory,
as in Clouseau's own; see [receipt compatibility](receipt-compatibility.md#declare-then-fold)), refresh checks the merged tree
with the same `inspect` as `scripts/review-compatibility verify` before the push. When the merge only changed a file the pull
request declared, so its declaration pins stale content, and the stale declarations cover exactly the pull request's own
changed semantic files with one decision, refresh replaces them with one declaration of that decision over the same files,
commits it as `chore(compat): re-pin the compatibility declaration after merging origin/<base>` and pushes both commits; the
result then carries `declaration: "re-pinned"`. Any other finding (a different path set, an undeclared change, mixed
decisions, or a base change to a declared file that is not folded yet) pushes nothing and names the cause; the merge commit
stays in the local branch. A repository without that tooling is refreshed exactly as before.

The owner's `/approve-intent` (and an approving review) names one exact head, under the binding too, unless the protected
`local_review.confirmation: "diff"` is set as well (it is valid only together with `binding: "diff"`). With it, a
confirmation of an earlier head (comment or approving review) also counts for the current head when that earlier commit was
this pull request's: an ancestor of the head, or, after a rebase, a commit that one of the pull request's force pushes
replaced or produced or an ancestor of one. The engine reads those force pushes itself from the pull request's timeline
(`HeadRefForcePushedEvent`), never from comment text; more than 100 force pushes, or a commit GitHub no longer has, does
not carry. In addition, its normalized diff (taken from its merge base with the live base) equals the pull request's
current diff, and its merge base carries the same `.github/clouseau.json` and purpose contract (`repository_policy`) as the
live base. A merge of the base or a rebase onto it that leaves the change unchanged therefore keeps the confirmation; any push
that changes the diff (a new commit, or a conflict resolution that alters the branch's own lines), and any base change to
the protected configuration or the contract, voids it. A base change that edits the lines around the branch's own change
changes the diff's context lines, so it voids the confirmation too; a change elsewhere in the same file only moves the
hunk offsets, which the normalized diff ignores. A patchless or truncated file list, an
unknown commit or another lineage never matches, and any other API failure surfaces. The comment itself stays exactly
`/approve-intent <sha>`. The recorded authorization names the head it was applied to and, when that differs, the
`confirmed_sha` it was given for. Without the setting, a confirmation names the exact head, as before. While a held signed review
has findings that require a human, the setting does not apply: the confirmation must name the exact head (see
[signing a review that requires a human](#signing-a-review-that-requires-a-human-opt-in)). Where the binding applies: `verifySignedRecord` (the head and base comparison),
`verifySources` (revisions, sources, contract and verification refs, the lockfile summary, and the diff through `verifyPatches`),
and through them `screenReceipt`, `screenSources`, `receiptAttests`, `rehydrate` and `verifyRecord` (the record's revisions), and
`receipt-standing.cjs` and `pr-refresh.cjs`. An installation receipt is never diff-bound.

When a confirmation of an earlier head carries under `confirmation: "diff"`:

| Change since the confirmed head | Confirmation |
| --- | --- |
| a merge of the base, or a rebase onto it, that leaves the pull request's diff unchanged | carries |
| a base change elsewhere in a changed file (only the hunk offsets move) | carries |
| a re-declaration of compatibility (`compat/declarations/`) after a base merge that keeps every verdict over the same files and only re-pins content hashes | carries, exactly as the receipt binding treats it (`splitDeclarations` in `src/receipt-patch.cjs`, the one rule both use) |
| a declaration whose verdict changed, a newly declared file, or a declaration added or removed | voids it |
| a new commit, or a conflict resolution that alters the branch's own lines | voids it |
| a base change to the lines around the branch's change, to `.github/clouseau.json` or to the purpose contract | voids it |
| a patchless or truncated file list, an unknown commit or another lineage | voids it |

Observed in this repository: gaulatti/clouseau#250 merged on its refreshed head b407c24 with the owner's only confirmation
naming the earlier head a32c894 (gate run 43339412416, 2026-11-13), and gaulatti/clouseau#253 merged on d627c7c with the
only confirmation naming fe6ca3a (gate run 43346604645). In both cases the refresh was a merge of the base that left the diff
unchanged, and no new comment was needed.

### Base moved: hold or update (opt-in)

When the base moves after a pull request was assessed and only the base differs (the live head is still the assessed head), the
gate stops. The protected `local_review.base_moved` in `.github/clouseau.json` on the base branch says what it does then. It is
valid only together with `binding: "diff"` (any other combination, or a value other than these two, fails configuration
validation, like `confirmation`):

| `base_moved` | The gate, after a base-only move |
| --- | --- |
| absent or `"hold"` (the default) | posts the `base_moved` needs-branch-update notice and fails, exactly as before; the owner updates the branch |
| `"update"` | for an approved revision (a decision of `auto_approve` or `owner_decision` and, where the gate requires a maintainer's confirmation: the owner decision itself, a protected path or a bot-authored pull request, that confirmation of this head), merges the base into the branch server-side (`updateBranch` with `expected_head_sha`), posts no notice, and ends the job with cause `base_update_requested` (`Branch updated server-side ...`): this revision is neither approved nor merged, and the new head's own run continues. Anything else (another decision, or a confirmation still outstanding) posts the notice and fails, as under `"hold"`: Clouseau never merges the base into a branch that is not yet approved |

The update needs the gate step's `update-token` input: a token whose push **starts workflows**, with contents: write on the
repository (a fine-grained PAT or an App token, like `repair-token`; the reference template passes the same
`CLOUSEAU_REPAIR_TOKEN` secret to both). When the base brings changes to `.github/workflows/`, GitHub also requires workflows
permission (workflows: write for a fine-grained token or App, the `workflow` scope for a classic token). Without it GitHub
refuses the update and the gate fails with that refusal, updating nothing. The workflow `GITHUB_TOKEN` cannot be used: a push made with it starts no workflow, so
the new head would have no verification. Without `update-token` the gate holds as under `"hold"`, and the notice says to set
the `update-token` input of the gate step. A head in a fork is never updated (the notice says so). When GitHub refuses with
HTTP 422 (a merge conflict with the base, or a head that moved) the gate falls back to the notice, which says so and asks the
owner to update by hand; any other refusal fails the job with GitHub's error. Under `"update"`, `reconcile-base` also updates
**every** stale same-repository pull request in one run instead of one at a time, because under the diff binding a base-only
update needs no fresh review; under `"hold"` it is unchanged. A repository that does not set `base_moved` is unaffected even
when the token is supplied.

**What runs on the updated head.** The new head's own `pull_request` run. Its `attested` job answers `'true'` while the
diff-bound receipt still attests (the diff is unchanged and the base's `.clouseau-local.json` is the signed one), so `verify`
skips every receipt-covered step; only steps outside the receipt's recipe still run (none in the reference template; this
repository's own engine self-tests, for example). Then the assessment reuses the receipt with zero CI AI calls: no reviewer is
asked, and under `confirmation: "diff"` the owner's confirmation carries. The receipt-covered commands are **not** re-run on
the base merged with the branch. This is the same outcome as `clouseau refresh` answering `updated` today, with the same
accepted limit (see the test waiver above): a break caused only by the base move is found after merge. When the merge changed
the diff, the receipt no longer covers it and the new head is verified and reviewed as any new head.

**Loop bound.** The update is requested only when the live head equals the assessed head and only the base moved, and
`expected_head_sha` makes GitHub refuse if the head moved meanwhile. A rerun of the old head's gate sees the new head, so it
is not a base-only move and requests nothing: the same (head, base) is updated at most once. The new head's assessment carries
the new base, so it requests another update only if the base moves again. Updating a branch never moves the base, so two pull
requests cannot update each other. `src/acceptance-controller-base-moved.test.cjs` and `src/base-reconcile-base-moved.test.cjs`
prove these at the gate (both base-move checks, including the private-merge boundary) and at reconciliation.

### Renewing a receipt that no longer verifies

When the base has not moved (or, under the diff binding, at any time), `refresh` does not answer `up_to_date` merely because nothing needs merging. It judges the
`clouseau-local-review:` marker in the pull request body for the unchanged head exactly as CI does: the same screening code
(`screenReceipt`, with the same signature, author, expiry, repository, head, base, protected configuration and policy, engine
and review-semantics checks) on the pull request as GitHub reports it now, the protected `.github/clouseau.json` of the fetched
base, and the engine that is running. The receipt is read through `gh api` from the immutable commit the marker names; nothing
in the marker or the receipt is trusted before it verifies. A repository whose protected configuration has no `local_review`
section has no receipts to judge and keeps the plain `up_to_date`.

- **The receipt verifies**: `up_to_date`, `pushed: false`; nothing is reviewed, published or edited.
- **It does not** (expired, issued against another base or head (without the diff binding) or for another diff, for another repository or author, signed by a key that is not
  enrolled, an engine that is not accepted, a malformed, unreadable or forged marker, more than one marker, or no marker): the
  command prints the cause on stderr (`Renewing the local review receipt of pull request N (cause: receipt_expired): it is expired
  or not yet valid (it expires <instant>)`; the classes are those of [receipt notices](notices.md)) and performs steps 3 to 5 for
  the current head: the ordinary local review with the stored-requirement default and the evidence-keyed reuse described below
  (an unchanged head is mostly answered from the remembered reviews), the receipt, its publication and the marker in the pull
  request body. It does **not** merge and does **not** push the branch, whose head is unchanged; the only push is the artifact
  tag of step 4. The result has `status: "renewed"`, `pushed: false`, `cause` and `reason`, the new `marker` and `artifact_commit`.
  An agent-driven renewal that returns `awaiting_agent` is repeated with the identical command like any other.

The same refusals apply as for a merge (dirty worktree, HEAD not the pull request head, missing harness, fork, wrong branch or
base, no requirement), a review that does not pass or is not signed publishes and edits nothing, and a failure to read the
receipt that is not the receipt's own (GitHub unreachable) stops the command instead of guessing. A receipt can never be
renewed without a new review: an expired receipt cached by `clouseau review` for the same input is retired (its stored
requirement stays) and the input is reviewed again. Publishing a receipt whose artifact tag is already on the remote with the
same files reuses that artifact (for example when only the marker was lost); a tag with other content is refused, and a tag is
never overwritten.

### What is reused

A review asks the harness one question at a time (each unit investigation, each integration pass, each grading round). A review
that ends `auto_approve` remembers every answer in `~/.local/share/clouseau/unit-reuse/`, under the digest of the question's
complete input. `refresh` (and `clouseau review` under the opt-in outcome keying below) lets a question take a remembered answer instead of asking again, when its input
is **byte-identical** to the remembered one except for the values that name the revision rather than describe it. The input
covers the policy and stage text, the schema, role and phase, every changed patch, every base and head source, every
source that was requested or linked, the change manifest and seams, the requirement, the prior findings, the verification
record, the configuration and policy digests, the commit ids of each file's recent history and the review semantics of the
engine (`review-semantics.cjs`). Any change to any of them is a different key and the question is asked. The excluded values,
replaced by placeholders on both sides of the comparison, are: the base and head commit ids, the snapshot and unit-view
digests, the claimed title of the change (a claim, never proof; a refresh uses the pull request's title) and, for a verification command that passed, its
output tails and output digests (its argv, exit code, coverage counters and configuration digest stay in the key; a failed
command is compared byte for byte). A reused answer is put through the same check as a fresh one against the new snapshot, and
is asked again when that check fails; the receipt is signed over the new head, base and evidence, and CI verifies it exactly
as before. In a chunked review the same holds per call (every unit, integration pass and grading round), but every unit also
sees the change manifest of the whole change (each changed path with its line counts and size), so a base movement that
changes any changed file asks every unit again, while one that touches none of them reuses all of them. The result reports
`reused_calls` and `harness_invocations` (calls actually made).

Limits to expect: a changed requirement text, policy, contract, verification command or engine semantics reuses nothing; a
verification that fails reuses nothing about its output; the store is not pruned and may be deleted at any time. See
[binding a receipt to its diff](#binding-a-receipt-to-its-diff-opt-in) for letting CI keep a receipt when the base moved.

### Reusing answers in `clouseau review` (opt-in)

By default only `refresh` reads the store, and the coverage counters of the verification record are part of every key. A
base that added code anywhere changes those counters, so a later review after merging it asks every question again even
when nothing the reviewers judge has changed.

Two equivalent switches opt a review in to **outcome keying**:
- `clouseau review --reuse outcome`, for one run;
- `"review_reuse": "outcome"` in `.clouseau-local.json`, read from the base like the rest of that file, for every review
  and refresh. It is a protected control.
`--reuse` and the field accept only `"outcome"`; anything else is refused. With either switch:

- `clouseau review` reads the store as `refresh` does.
- Exact coverage that is complete (every line and branch counter covered) is keyed as `complete`, not by its counts.
  Coverage that is not complete keeps its counters in the key, as does every byte of a failed command.
- Everything else in the key is unchanged. A base move that touches a changed file (its base text or its recent history),
  a new commit on the branch, a changed requirement, policy, contract, configuration or engine semantics, still asks
  again. Outcome keys name their keying, so an answer stored under one keying is never read under the other.
- Verification always runs again on the reviewed tree; only the reviewers' answers are reused, and each still passes the
  same check against the new snapshot.
- The signed receipt carries the claim `"review_reuse": {"mode": "outcome", "reused": N, "fresh": M}`: how many reviewer
  calls were taken from the store and how many were asked. A receipt without the claim was made without outcome keying.
  CI accepts only that exact shape.

What it gives up: the reviewers no longer see a change in the coverage counts as evidence while coverage stays complete.
The verdict they judge (all commands passed, coverage exact) is the same either way.

## Maintainer attestation of another author's pull request (opt-in)

By default the enrolled signing key's `github_actor` must equal the pull request
author exactly, so a pull request by Dependabot or an outside contributor can never
carry a receipt. A repository can opt in, in the protected base configuration only:

```json
"local_review": {"...": "...", "attest": {"authors": ["dependabot[bot]", "a-named-contributor"]}}
```

`authors` is either a nonempty list of distinct, exact logins (an app account keeps
its `[bot]` suffix; matching is exact and case-sensitive) or the explicit string
`"any"`. An empty list, a missing `authors`, any other value or any other field makes
the configuration invalid. Without `attest` nothing changes: behavior is byte-identical
and the author must equal the signer's login. The setting lives in the protected
configuration, so a pull request cannot enable it for itself, and it is part of the
configuration digest every receipt binds.

The maintainer checks out exactly the pull request head (`git fetch origin
pull/N/head && git checkout --detach FETCH_HEAD`, the same ref for forks) and runs
the ordinary review with the extra option `--pr N`:

```bash
clouseau review --directory . --base origin/main --request-file req.txt --agent claude --pr N
clouseau publish --directory . --receipt PATH_FROM_THE_REVIEW_OUTPUT
```

The CLI asks GitHub (`gh api`) for the pull request's author, open state, base branch
and head. It refuses unless attestation is enabled, the pull request is open against
the base branch, HEAD is exactly the pull request head and the author is allowed. A
pull request the signer authored needs no attestation and is signed as before. The
signer runs the repository's verification commands on code the author wrote;
review the change before running it on a workstation you care about.

The signed payload then carries `attestation: {author, number, signer}`. CI accepts
it only when all of these hold: the key is enrolled and active, the protected
configuration allows that pull request's author, the signed author equals the pull
request author, the signed signer equals the key's enrolled login, and the signed
number equals the pull request number. A receipt signed for one author or pull
request therefore cannot be replayed for another, and a verifier without `attest`
(including installation trust) rejects every attested receipt. Reasons use the fixed
class `attestation`. The pull request comment and job summary say
`Maintainer-attested`, name the signer and author, and the assessment's
`review_source` is `maintainer_attested`.

An attested receipt is exactly as strong as any other: it never authorizes a change
to protected review controls (`/approve-intent` is still required and unchanged),
tests and exact coverage still must pass, and a push to the pull request head makes
it stale. A bot that rewrites the pull request body or rebases (Dependabot does)
removes the marker or the matching head, so publish for the final head and place the
marker last.

## CI consumes evidence without repeating AI

An opted-in protected workflow loads configuration and Clouseau from trusted
source. It loads a referenced receipt as data, validates its
signature/issuer/author/time/revisions/policy, compares the complete signed source
inventory to GitHub's immutable PR sources (dependency lockfile summaries are
recomputed from the repository's lockfile bytes and must match exactly), and
recalculates the AI scores.
A valid local assessment can be authenticated and reused with zero CI AI calls
even while independent CI is pending or failed. That result remains
`pending_technical` or `blocked_technical`, with no approval-usable record digest
or approval/merge write. Unstamped PRs retain the CI provider route after
technical verification.

### Reviewed diff verification

CI also verifies the diff text the reviewers saw. It reuses the changed-file list
already fetched for the assessment (the pull request files endpoint, paginated;
no extra request per file) and compares each file's repository-supplied `patch`
with the signed `snapshot.files[].patch`. The local collector stores `git diff`
output, so the comparison reduces it to GitHub's form: the git extended header
(`diff --git`, mode, similarity, rename, `index`, `---`, `+++` lines) is removed
and the final newline dropped; every remaining byte of the hunks must equal what
GitHub reports. A header line that is not one of those git lines, or a rename
that is not the pull request's rename, is a mismatch. Whitespace-only differences
are mismatches. The file list and each file's status must match exactly: no extra
file, none missing.

Any disagreement means the receipt does not verify: it is ignored (class `source`)
and CI reviews the change itself, as described under
[a receipt that does not verify is ignored](#a-receipt-that-does-not-verify-is-ignored).
No file name or diff content is forwarded. GitHub supplies no `patch` for very large or binary changes. The
hosted collector already refuses those (`changed_files_incomplete`), and CI refuses
the same changes with that cause rather than verifying a receipt with a weaker rule.

GitHub also supplies no `patch` for a change that shows no text: an empty file added or removed (a Python
`__init__.py`), or a rename of identical content. Both collectors accept that, and only that, when the immutable
sources prove it (the head source of an added file is empty, the base source of a removed file is empty, or the
two sides of a rename are equal). A signed `git diff` of such a file is a header without a hunk and equals the absent
hosted patch. An empty source has no line to cite, so the review accounts for it without a citation, a finding is
anchored in the next changed file that has a line, and any other missing patch still fails closed. A receipt bound
by `binding: "diff"` never covers a file without a patch, because the live sources that would prove it empty are not read.

Only after actual CI tests and exact coverage pass may the controller emit an
approval assessment. It revalidates the receipt at the write gate and uses the
existing native approval, merge-authority and protection checks. Missing, stale,
revoked, altered, non-passing or unauthorized receipts cannot approve; one that
does not verify is ignored and CI performs every check itself.

Tests, exact 100% coverage and the applicable shared protection/owner-merge
rules remain mandatory before approval or merge. Review-control changes retain
their existing exact-revision owner installation requirements.
Post-deployment wiki generation and factual review remain separate operations.

Local caches include the exact installed central SHA, even when a newer commit
has identical engine bytes. Refreshing and reviewing again creates evidence for
that new SHA and preserves the old receipt. An exact matching cached receipt
still avoids another local review. Negative evidence and causal findings remain
retained; a different SHA with identical engine bytes cannot resample an unchanged
negative judgment.

When a resolver workflow changes, the runner supplies at most 32 observed shared
source/test dependencies, its actual bootstrap and the legacy action
boundary as additional untrusted context. Wiki source is included only when the
changed workflow invokes it.
Historical source requests use `.clouseau-ci/PATH@FULL_COMMIT_SHA`; they read
immutable public bytes without switching the frozen review engine or granting
contract authority. CI checks the same bytes before receipt reuse. The ordinary
serialized evidence size remains capped at 900,000 characters. Each local
investigation can read eight batches of
up to eight paths, then submit its report using the final batch. A ninth source
batch still stops the review; missing evidence cannot produce a passing report.
Failed investigations retain `snapshot.json`
and `observations.jsonl`; their error gives the evidence directory. These files
contain review evidence, never the signing identity.

Automatic central-source installations retain signer enrollment in protected base
configuration and authorize protected Clouseau main instead of a recurring
reviewer digest. A receipt produced by an older engine revision than the protected
main CI resolved is one more receipt that does not verify (class `engine`, below).
Refresh and review again to reuse the local review. The selected commit and digest are in
the run summary and engine artifact.

### Signing a review that requires a human (opt-in)

By default only a passing local review is signed. The protected `local_review.human_review` in `.github/clouseau.json` on
the base branch accepts exactly one value, `"signed"`; any other value (an empty string, `true`, `null`, another word) makes
the configuration invalid (`human_review must be "signed" when set`). Absent, nothing changes: only a passing review is
ever signed.

With `"signed"`, `clouseau review` also signs a review whose only blocker is graded findings, and CI enforces it instead of
repeating it:

| Local result | Signed outcome | CI |
| --- | --- | --- |
| tests or the coverage gate fail | nothing (no review is run) | nothing to reuse; the author fixes |
| test integrity violated (`blocked_integrity`) | nothing | nothing to reuse; the author fixes |
| another gate violated or unresolved (scope, security, compatibility, completeness), with or without findings | nothing | nothing to reuse; CI reviews the change itself |
| an earlier blocking finding neither retained nor resolved | nothing (the review is incomplete) | nothing to reuse; CI reviews the change itself |
| findings at or above the threshold, every gate of both reviews satisfied or inapplicable (`repair_required`) | the review, signed with its findings | `owner_decision`: held until a maintainer confirms the exact head (`/approve-intent <head sha>` or an approving review) |
| a change the fixed rules send to a human (protected review controls, sensitive paths) | the passing review | the same `owner_decision` hold, instead of today's `receipt_protected_controls` |
| clean | the passing review, as today | approve and merge as today |

`issueReceipt` enforces the same rule as `clouseau review`, so no other caller can sign more. A signed non-pass is never
acceptable as a pass: every verifier (`verifySignedRecord`, and through it `verifyReceipt` and `screenReceipt`) refuses it as
`not_passing` unless its caller explicitly asks for it. Four callers ask: `clouseau review`, checking the receipt it has just
signed, and, only under `"signed"`, `receipt-standing.cjs` for `clouseau refresh` and CI's assessment and gate, which turn it
into the hold. `operation: attested` never asks, so CI runs the tests; a claimed `auto_approve` for it is a decision
mismatch. `clouseau refresh` treats it as up to date and names the approval it waits for. `clouseau review` never reviews
the same revision again once it has a signed review that requires a human; it stops and says so, so an unchanged verdict
cannot be resampled. To sign again, the author commits (an empty commit is enough:
`git commit --allow-empty -m "chore: request a new review"`) and runs `clouseau review` and `clouseau publish` on the new
head, then puts the new marker in the pull request body and pushes. `clouseau refresh --pr N` does not do this for a held
review: it publishes and pushes only a review that ends in `auto_approve`, and for any other decision it pushes nothing and
says so. The new review must retain the earlier findings with their identity or resolve them with current-source evidence;
one that drops a finding is incomplete and signs nothing. It is a fresh investigation, so it may also report new findings.

**CI holds such a receipt for a maintainer.** The hold is the existing owner-decision path; there is no second approval
mechanism. The pull request shows the verdict and its findings from the signed record, and CI makes no AI call. A
maintainer's confirmation of the head may clear findings at or above the threshold; it never clears a failed test run, a
failed coverage gate, a test-integrity violation or any other violated or unresolved gate, which sign nothing and must be
fixed. While the signed review has findings that require a human, a confirmation counts only when it names the exact
current head, and nothing carries, whatever `local_review.confirmation` says: not after a merge of the base with the same
diff, and not after the empty commit that requests a new review. A hold without findings (protected controls or sensitive
paths with a passing review) follows the one rule of
[binding a receipt to its diff](#binding-a-receipt-to-its-diff-opt-in), in two modes:
- Without the protected `local_review.confirmation: "diff"`, a confirmation names one exact head, so the owner confirms the
  new head again.
- With it, a confirmation of an earlier head of this pull request carries to the new head when the normalized diff is the
  same and the base's configuration and purpose contract are unchanged. That holds after a merge of the base or a rebase;
  any change to the diff voids it.

When the receipt expires (`max_age_seconds`, at most 48 hours) before a maintainer approves, CI ignores it and reviews the
change itself. While the hold waits, the gate publishes the signed findings in the pull request's acceptance ledger. The run
that a maintainer's approval starts finds that ledger on the pull request; under this setting a ledger whose findings equal
exactly what the signed record publishes is that record's own output, so the assessment and the gate accept it and keep the
signed history in the record. The ledger is judged against the receipt's signed local history (`local_previous`, the
`prior_findings` the review ran against). Besides an existing but empty ledger (equal to the record's own signed `previous`),
the assessment and the gate's write boundary accept exactly three ledgers:
- **the signed local history itself**: the ledger the receipt was reviewed against. A later receipt whose own review adds a
  finding, re-finds one in another state or reopens a closed one is accepted, and the gate publishes the signed record
  reconciled with that history (`INPUT_HISTORY` in `src/acceptance-controller.cjs`);
- **the signed record reconciled with that history**: the receipt's own publication on an earlier run, or a ledger an earlier
  head's receipt published that a later receipt carries unchanged; the gate publishes the same ledger;
- **the legacy form**, the signed record reconciled with its own `previous` (`[]` for a local receipt), which every gate
  published before the local history was used. It keeps that form, so a pull request held across the upgrade is unaffected;
  a pull request without a ledger gets the form reconciled with the signed local history. The legacy form is accepted until
  no open pull request carries one (`LEGACY_LEDGER` in `src/acceptance-controller.cjs`).

A ledger with any other findings is still a change in history (`receipt_history_changed` at the assessment, "Acceptance
history changed" at the gate), and so is the private-merge re-check against the ledger the gate published. Two histories
are known to be refused today, because nothing signed links the pull request's ledger to the receipt's local history:
- **an unpublished intermediate review**: a review between two published receipts (a repair round) was never published, so
  the local history the next receipt signs includes its findings and is not the ledger;
- **a legacy-form ledger followed by a later receipt**: the later receipt's local history is the earlier review reconciled
  with its own local history, not the legacy-form ledger on the pull request.

A later change adds a signed history chain for both. Until then, the exit is to remove the local-review marker from the
pull request body so the CI reviewer reviews the change (under the protected `hosted_review: "manual"`, a maintainer comments
`/hosted-review <head>`), or a maintainer. A review of the same head with the same local history signs the same history, so
reviewing again does not clear that hold; a ledger from another source (the hosted review, a different runner) needs a
receipt reviewed against that ledger, or a maintainer.

### A receipt that does not verify is ignored

CI applies one rule to a local review receipt. A receipt that verifies in every
respect is trusted. Any receipt that does not verify is ignored: it is never
consulted again, CI runs the normal hosted review checks itself, and the pull
request shows one fixed notice. No receipt problem remains a hard failure
(`review_incomplete`). The safety argument: an ignored receipt cannot approve
anything, and CI then performs every check it would perform without a receipt
(independent tests, exact coverage, source, policy and the full hosted review), so
ignoring a receipt can never lower the bar.

The notice is `Local review receipt not used (cause: \`receipt_<class>\`): <sentence>.`
followed by what the run did instead and numbered steps. The class is one of a fixed
set, and the sentence names only values that are safe to show (a short commit id, the
engine revision, the base that moved, a changed file of the pull request, an expiry
time), never receipt contents or untrusted text. [Notices and their causes](notices.md)
lists every sentence and step:

| Class | Receipt problem |
| --- | --- |
| `malformed` | Marker, envelope, fields or JSON are malformed, unsupported, duplicated, or installation-only evidence |
| `unavailable` | The immutable artifact is missing, oversized, truncated or substituted |
| `signature` | Unknown, revoked or invalid signing key or signature |
| `author` | The signing identity is not enrolled for the PR author |
| `attestation` | An attested receipt the protected `local_review.attest` setting does not permit for this author and pull request |
| `expired` | Expired, not yet valid or an invalid challenge |
| `revision_repository` | Issued for a different repository |
| `revision_head` | Issued for a different head (both short ids are named) |
| `revision_base` | Issued against a base that has since moved (both short ids are named; step: `gh pr update-branch N`) |
| `changed` | The protected policy or configuration changed after issue (which one is named) |
| `source` | Signed sources, file inventory or diff differ from the pull request (including a changed lockfile summary) |
| `record` | The record, its digest, history, chunked structure or claimed decision is inconsistent or incomplete |
| `engine` | Produced by a different engine revision than the protected one (both short ids are named) |
| `not_passing` | The review it records did not pass |
| `settings` | The protected chunked review configuration is invalid, so the receipt cannot be checked |
| `untested`, `integrity`, `completeness` | Its evidence does not meet hosted approval's affirmative-evidence rule; the rule and, where it applies, the files are named |

Two more classes are only ever shown when no receipt can be used at all:
`absent` (the description carries no marker) and `unread` (a hosted fallback run
does not read receipts). Repositories in `required` mode have no hosted review to
fall back to. The notice then says `This repository requires a valid receipt, so
nothing is approved until you do the following.` and the outcome is
`local_receipt_required`; no provider call is made. On the receipt-only route
(`local_receipt_unusable`) the reason itself carries the cause sentence. While tests are pending or failing, an ignored receipt behaves exactly like
an unstamped change (the pending or blocked result carries the notice).

#### Manual hosted review (opt-in)

The protected top-level `hosted_review` in `.github/clouseau.json` on the base branch says whether the CI AI review of a pull
request with no usable receipt starts by itself:

| `hosted_review` | No usable receipt (absent, expired or otherwise unusable) |
| --- | --- |
| absent or `"automatic"` | today's behavior: the CI AI review runs (optional mode), or `local_receipt_required` (required mode) |
| `"manual"` | `review_incomplete`, cause `hosted_review_manual`, no provider call, until a maintainer requests the review |

The request reaches the engine only through the repository workflow: its `issue_comment` condition must start a run for
`/hosted-review ` comments, as `examples/consumer-ci.yml` does. The engine never sees a comment that starts no run, so it
cannot detect a workflow without that trigger; the hold notice therefore names the missing condition as its last step. A
consumer that sets `hosted_review: "manual"` adds the condition in the same change.

The request is a comment `/hosted-review <head sha>` on the pull request, validated as `/approve-intent` is: the exact current
head, a real user (not a bot), write permission or higher, and re-read by the engine itself from the pull request's comments.
How the run was started never matters, only such a comment. With a valid request the run proceeds as `"automatic"` would; a
request for an older head, from a reader or from a bot is ignored. A valid receipt is used whatever the setting, and a
repository in `required` mode keeps `local_receipt_required`. The receipt-only job still holds no provider secret: in manual
mode it returns `local_receipt_unusable` only when a valid request exists, so the reference workflow's hosted fallback below
starts exactly then, and the hosted job checks the request again. In the reference workflow (`examples/consumer-ci.yml`) a
`/hosted-review ` comment starts the reassessment the same way `/approve-intent ` does (the engine's `request-reassessment`
accepts an exact-head `/hosted-review` from a maintainer as it accepts `/approve-intent`); a consumer carrying an older copy adds
`|| startsWith(github.event.comment.body, '/hosted-review ')` to its `request-reassessment` job condition.

#### Hosted review after an unusable receipt (reference consumer workflow)

A workflow that routes a PR whose description carries a receipt marker to a
`verify-local` job holds no provider credential in that job: the secret must not
be exposed to a job that runs on a contributor-supplied receipt. When that job finds
an optional-mode receipt unusable (decision `review_incomplete`, cause
`local_receipt_unusable`) the same run continues in a separate `assess-hosted` job
that holds the provider secrets. It runs `assess` with `ignore-receipt: 'true'`, so
the receipt is never read there, and it receives only the PR number and the frozen
engine, never an assessment, notice or record from the receipt-only job. Its
assessment and review record replace the receipt-only job's in `approve-and-merge`,
`apply-repair` and `finalize-merge`, so exactly one acceptance record is consumed per
head. A valid receipt skips the job entirely and no provider call is made. A
repository in `required` mode reports `local_receipt_required` and has no fallback.
The "receipt not used" notice is not shown on the fallback path because the
hosted job deliberately does not know why the receipt was unusable; the receipt-only
job log still carries the warning annotation naming the cause. The owner no longer
needs to remove the marker to obtain the CI review.

Deliberately unchanged, because they are intent and infrastructure rather than
receipt verification: a verified receipt still cannot replace changed review
history or supply protected-control owner authorization (the controller holds,
and the notice now names which rule: cause `receipt_protected_controls` or
`receipt_history_changed`). The acceptance ledger the gate itself published from
the same receipt on an earlier run (one held for the owner's confirmation, or by a
base move) is not a change of history: a ledger whose findings equal exactly what
the signed record reconciles to with its signed local history is accepted by the
assessment and by the gate's write boundary. The ledger is judged against that
signed local history, so the three accepted ledgers are that signed local history
itself (a later receipt whose review adds or changes findings; the gate publishes the
reconciled ledger), the signed record reconciled with it (a ledger an earlier head's
receipt published and the later receipt carries), and a ledger in the legacy form
(reconciled with `[]`) that an earlier gate already published, which keeps its form;
any other ledger still voids the receipt, including, until a signed history chain is
added, a ledger after an unpublished intermediate review and a legacy-form ledger
followed by a later receipt (see the exit above: remove the marker so the CI reviewer
reviews, `/hosted-review <head>` under `hosted_review: "manual"`, or a maintainer);
a GitHub outage, rate limit or permission error while reading the receipt is
reported with its ordinary cause, not ignored; and the post-assessment gate
re-verifies the exact accepted record immediately before approval or merge and
refuses (it does not fall back) if that record no longer verifies, in which case
the next run assesses afresh.

### Protected files make a receipt unusable in CI

A change to any protected control path (the CI workflow, `.github/ci/`,
`.github/clouseau.json`, CODEOWNERS, `.clouseau-local.json`, the repository
policy file, `AGENTS.md`, and the configured `sensitive_paths`) needs the owner's
confirmation (`/approve-intent <head sha>` from the configured maintainer). It names the
exact head, unless the protected `local_review.confirmation: "diff"` lets a confirmation of an
earlier head of the same normalized diff, against an unchanged base configuration and contract,
stand for it (see above). A receipt can never grant it, so CI holds such a PR as `review_incomplete` with
cause `receipt_protected_controls` and a reason naming the protected controls
(under the protected `local_review.human_review: "signed"` the same PR is instead
held as `owner_decision` until that confirmation, see
[signing a review that requires a human](#signing-a-review-that-requires-a-human-opt-in)).
`clouseau review` and `clouseau publish` print the same condition as a
`warning:` on stderr and a `warnings` entry in their JSON result, naming only
the repository paths. This includes the mandatory agent-standard updater commit
(`chore(agents): sync managed rules ...`), which rewrites `AGENTS.md`: keep it
local and unpushed, or push it on its own PR with a maintainer confirmation,
rather than riding on an ordinary change.
A repository that enrolls `managed_agents` in its protected configuration is exempt for
that file when the update is verifiably only the central managed block; see
[managed-standard AGENTS.md updates](managed-agents.md).

Reviewers may request `.clouseau-ci/` paths to inspect their own frozen public
engine. The collector records that engine revision as untrusted source evidence
without requiring a consumer CI checkout. CI verifies the exact signed excerpt
against its accepted engine; engine source cannot become a repository contract.


The local reuse assessment does not grant protected-control owner confirmation.
That exact-head confirmation remains mandatory in CI before approval (under the protected `local_review.confirmation: "diff"`,
a confirmation of an earlier head of the same unchanged diff also counts; see the binding section). Its pending
execution alone cannot block the pre-PR reuse assessment when the implementation
preserves the gate. Actual unsupported scope or authority still blocks.

For explicit additional behavioral checks, pass `--additional-checks FILE`, where
FILE is an operator-supplied JSON array of at most eight argv arrays, for example
`[["npm", "test", "--prefix", ".github/tests"]]`. Keep this file outside the source
checkout. This only adds checks: additional commands run after the accepted-base
recipe and native measurement, even when coverage is partial or unavailable.
They must leave the observed coverage artifacts unchanged; rewriting an artifact
is an integrity failure, not a route to better counters. Every actual command
result and the additional plan are bound to the review and cache identity. This can record consumer workflow-test execution without
changing application scripts or triggering deployment. It requires no CI keys
and creates no CI installation. Independent hosted checks remain mandatory.

Local harness presentation preserves every source byte and prior observation.
It sends verbatim source with indexed proof coordinates and replaces a duplicate
draft quote only when the identical bytes remain in the referenced immutable
source. Differing or unavailable earlier literals remain explicit. No source,
concern, disposition or score is truncated to fit transport. Oversized Codex
input fails before invocation. Native stdout/stderr are decoded across UTF-8
stream boundaries, preserving characters split between process writes. Failed
harness exits retain the final 2,000 UTF-16 code units (never starting inside a surrogate pair, so a tail may be one unit shorter) of stdout and stderr, complete
stdout character/UTF-8 byte counts and digest, elapsed time, exit status/signal,
configured bounds and controller timeout/output-limit kill reasons in private
`failure.json` beside the snapshot and journal. The stdout tail is explicitly
partial diagnostic data, never a completed review or replacement source evidence.
Public errors show only the diagnostic digest and evidence path, never the
private output or environment. Existing invocation limits remain unchanged.

CI accepts complete receipt artifacts up to 3,000,000 UTF-8 bytes. This bounded
allowance accommodates complete source and converged independent reviews without
discarding draft evidence; the prior 2 MB allowance rejected a passing 2.1 MB
consumer record. Signature envelopes use the same byte limit.
When the [GitHub Contents API](https://docs.github.com/en/rest/repos/contents#get-repository-content)
omits inline content above 1 MB, CI reads the Git blob named by that immutable
artifact's metadata. It checks the exact blob identity, byte count and Git object
hash before the normal signature, source, policy and engine verification.
Unavailable, oversized or substituted content makes the receipt ignored (class
`unavailable`); this transport does not grant trust or change receipt compatibility.
A partitioned review record too large for one receipt is stored as a signed multi-part receipt
(`clouseau-review.part-NNNN` files beside the envelope, see `docs/chunked-record.md`); each file keeps this bound.
A missing or unreadable part, or a part that does not join to the signed root, is the same `unavailable` or `record` class.

## Chunked local review

`clouseau review` (and `respond`/`publish`, which continue and publish the same review) never refuses a change for its size.
It collects the change as before; when the complete evidence does not fit one 900,000-character snapshot (or a changed file is
over 300,000 bytes) it re-collects without a cap and takes the chunked path end to end: partition (`clouseau-partition/1`, or `/2` when configured), bounded unit views
(a file too large for one unit is split into segments), both roles on every unit through the unchanged reviewer, controller-computed
seams, one blind integration pass per role (none when there are no seams), merge, one grading round per role, one chunked record (`version 3`, multi-part
when it exceeds one receipt) and ONE signed receipt. A change that fits is reviewed and signed exactly as before (record `version 2`,
byte-identical). CI verifies a chunked receipt through the same single derivation, recomputing the partition, views and seams.

It is on by default. The protected `local_review.chunked` object (in `.github/clouseau.json` on the base branch, so CI reads the same
values) can only **tighten** it:

| field | meaning | bound |
|---|---|---|
| `enabled: false` | turn chunked review off; an oversized change fails as it did before | |
| `force: true` | chunk even a change that fits one snapshot | |
| `params: {C, S}` | unit ceiling and shared context | at most 450000 and 100000 |
| `concurrency` | harness sessions at once (an `--agent` review answers one at a time) | at most 2 |
| `unit_deadline_ms` | deadline of one session | at most 300000 |
| `integration_cap` | integration session input | at most 250000 |
| `integration_call_seams` | seams one integration session is given (more seams, more sessions) | at most 60 |
| `integration_max_seams` | seams the integration pass examines at all; the rest are recorded `missing` and hold approval | at most 400 |
| `partition` | the partition scheme a local review produces: `1` (`clouseau-partition/1`) or `2` (`clouseau-partition/2`, below) | `1` when absent |

No argument or environment variable changes them. A unit that misses the deadline stops the review with `unit_deadline` and the
ceiling to use; lower `params.C` in the protected configuration and review again. A crashed headless review resumes from its journal
(`<cache>/chunked/journal`) without sampling a finished call again. Rollback is unsetting `force` or setting `enabled: false`.

The hosted CI review has its own dark, opt-in counterpart for a pull request that has no usable receipt: see `docs/chunked-hosted.md` (`acceptance.chunked_hosted`).

### When a change is chunked

The 900,000-character budget counts the whole base and head text of every changed file, plus its patch, not the size of the
diff. A change that touches a few large files is therefore chunked however small its diff: this document alone is about
87,000 characters, so a one-line edit to it costs about 180,000 characters of the budget (base text, head text and patch,
as the planner prices it), and five such files fill it. Consumers with large source or documentation files hit chunking routinely, so what a unit can
see decides whether a chunked review can approve at all.

### What a unit sees: partition schemes

Both schemes group files into the same units (above, and "Review partition" below); they differ only in the `context_ids`
each unit is reviewed with. A unit can never request a source (a request refuses the whole review), so what is not in its
view it can only record as missing coverage, which leaves `review_completeness` unresolved; CI then holds approval
(`acceptance.cjs` `approvalHold`) and refuses to reuse the receipt.

* **`clouseau-partition/1`** (the default). A unit sees its own files' base and head sources, shared context (contracts,
  the verification record, the request, unchanged sources such as the engine, within S), the change manifest (every changed
  path and its owning unit), and the patches only (`foreign_hunks`) of changed files its own JavaScript files import. It sees
  no source of another unit's changed files, so a unit whose file is imported by, imports, or is tested by another unit's
  file records that file as missing. A change to `src/policy.cjs`, `src/local-cli.cjs` and `src/acceptance-controller.cjs`
  with their tests ends with every unit listing the others as missing.
* **`clouseau-partition/2`** (`"partition": 2`). Each unit additionally sees, as whole read-only sources in `context_ids`,
  the other end of every seam it is an end of (`src/seam-context.cjs`): the changed files it imports, that import it,
  whose removed path it still imports, and the subjects or tests across a unit boundary. Ends are added most relevant seam
  first (removed import, consumed export, test subject, plain import; `src/integration-plan.cjs`), each read at head (at
  base for a file the change removes), while the unit's view still fits 900,000 characters; an end that does not fit is
  skipped whole and smaller ones are still tried, never cut. Only changed files of the same snapshot are added, never an
  unchanged caller or test (those are not collected), so the shared context of other units does not move. The unit prompt
  then says that `evidence.unit.context_ids` are other units' files to read as context, accounted for by their own units.
  The context is a pure function of the snapshot and the protected parameters: no model chooses it and no session is added.
  A unit that still lacks evidence (an unchanged caller, an end too large to fit) records it as missing, as under `/1`.
  Each unit's input grows up to the same cap, so the hosted `max_input_tokens` estimate counts the context too.

Nothing activates on merge: without `partition` every review is `/1`, exactly as before (the same partition, views,
prompts and record). Turning `/2` on is a change to the protected base-branch configuration; rollback is removing it.

**When a repository needs `/2`.** Landing the scheme is a mechanics change with no effect on existing consumers. Opting a
repository in is a review-semantics change for that repository: its unit reviewers receive the other ends of their seams
among the changed files, so their findings and completeness can differ from a `/1` review of the same change. Receipts
signed under `/1` still verify (below). Turn `/2` on when the repository's changes are being chunked and CI refuses
their receipts for completeness (`receipt_completeness`: units recorded each other's files as missing). A repository whose
changes are never chunked, or whose chunked receipts CI accepts, gains nothing from it.

### Receipts under each scheme

The record names its scheme (`partition.scheme`), and the verifier recomputes the partition, the context of every unit, the
views and the seams under **that** scheme from the signed snapshot and the protected `{C, S}`, whatever scheme the protected
configuration currently makes local review produce. So:

* every `/1` receipt, including those issued before `/2` existed, is recomputed with empty context exactly as before and
  stays valid, before and after `partition: 2` is set (`src/seam-context.test.cjs` verifies a `/1` record produced by the
  earlier engine byte for byte);
* a `/2` receipt exists only once the setting is on, and is recomputed with the controller's seam context; a unit whose
  `context_ids` differ in any way from the recomputation (`context of unit … differs`) or a scheme the verifier does not
  know (`unknown or malformed partition scheme`) is refused, so the receipt is ignored and CI reviews;
* the scheme is bound into `plan_digest` and every `view_digest`, so the reuse of remembered unit answers (`unit-reuse`)
  misses once for every unit when the scheme changes.

## Review partition

`src/review-partition.cjs` implements schemes `clouseau-partition/1` and `/2` (identical grouping; `/2` units also get seam
context, see "What a unit sees" above), the first stage of reviewing a change
whose complete evidence exceeds the 900,000-character snapshot budget in bounded units. It is deterministic
and model-free; `clouseau review` uses it for a change that does not fit one snapshot.

Changed files are sorted by new path (UTF-8 bytes) and grouped into atoms: a file stays with its `.test`,
`.spec` and `.stories` siblings, a test in a separate tests tree (`test_x.py`, `x_test.py`, `x.spec.ts`) stays with the one changed source named `x` (no pairing when zero or several sources carry that name), and a rename is one entry keyed by its new path. A file costs
`ceil(1.03 * (base bytes + head bytes + patch characters))`, where the patch size is the stored one (a file added whole keeps only its patch header, its body lives once in the head source). Atoms are packed next-fit, in path order, into
units of at most `unit_ceiling` (C = 450,000); an atom above C becomes its own unit. The plan digest covers the
scheme, parameters, unit membership and costs, so it is the same for any input order. Every changed path is
owned by exactly one unit (checked by `checkOwnership`).

A change is never refused for its size, and never truncated. The plan refuses only what is not a size: an
`unpartitionable_path`, an `unpartitionable_binary` (binary changes still fail closed), a duplicate path, or an
inconsistent ownership. A file with a `derived_size` (a lockfile replaced by a summary CI can recompute) costs that summary
instead of its sources. Every entry also costs `file_overhead` (512 characters, its accounting entry and manifest row), so a
thousand tiny files fill units as a few large ones do.

The number of units is unbounded (the runner executes them in waves). A stem group (a file and its tests) costing more than
`budget - shared - reserve` (900,000 - 100,000 - 240,000 = 560,000) falls apart into its files; a file costing more than that
is split into **segments** of at most C (`src/file-segments.cjs`). Every unit view stays inside the 900,000 budget.

A segment owns a contiguous run of the file's patch rows, so every changed line belongs to exactly one segment, and one
unit per segment (two segments of one file never share a unit). Its view shows that segment's patch (with sub-hunk headers
that count exactly its rows) and, as ordinary sources, the windows of the base and head text the rows touch plus 12 lines of
margin (a file added whole is stored compactly, its body once, in the head window). Windows keep the file's line structure:
the first line of a window is line `segment.start_line` of the whole source. A single line larger than a fragment (a minified
bundle) is cut into consecutive pieces owned by consecutive segments. The merge lifts every citation of a window to the same
lines of the whole source, which holds because a quote is a piece of the lines it cites, so the merged report is validated by
the unchanged validators against the complete combined snapshot. A unit's spec names its segment as
`parts: {path: {index, count}}`; `checkOwnership` and the record verifier want every index of `0..count-1` exactly once.
Inconsistent evidence (a patch that names a line outside its source) is an integrity error (`segment_inconsistent`), never a guess.

The change manifest every unit receives lists every changed path while it fits 60,000 characters. Beyond that the deepest
directories are summarized first (`{dir, files, additions, deletions, size, units}`, `unit_count` when more than 16 units), then
shallower ones, down to one row for the whole change; the files a unit owns are listed in full in its own files. Optional shared
context beyond the shared cap (another unit's lockfile summary, an engine file) is dropped and listed in `shared_omitted`;
only the contracts, the verification record and the request are mandatory, and those must fit the shared cap. That limit is a
property of the repository's contract documents, not of the size of a change.

`src/change-table.cjs` reads the planner's table from the stored snapshot, costing text by its JSON-escaped length, and adds
the segment costs of a file too large for a unit, so the plan, CI's recomputation and the views agree.

Print a plan for a table of changed files (`{files: [{path, previous?, base_size, head_size, patch_chars,
derived_size?}]}`; `test/fixtures/alcantara-02618a9.json` is the measured table of alcantara commit 02618a9,
which gives 4 units at C = 450,000 with stored sizes, 5 when every added file also counts its full patch). A table has only
sizes, so a file too large for a unit is split into equal parts:

```
scripts/partition-plan test/fixtures/alcantara-02618a9.json [--ceiling 300000]
```

The parameters come from the protected `local_review.chunked` configuration (defaults C = 450,000, S = 100,000). The earlier `max_units` and `file_ceiling` parameters, and the protected `cap` and `max_units`, bound
nothing any more (the protected configuration still accepts `cap` and `max_units` and ignores them).

### Unbounded collection

`collectLocal({..., unbounded: true})` is the collector of a chunked review: a changed file, a patch or the combined
snapshot of any size is read whole (binary evidence still fails closed), and the optional engine seed is never omitted for
size. Without the option nothing changes: one snapshot of at most 900,000 characters. The combined snapshot is reviewed in
bounded views and stored as a multi-part receipt (`docs/chunked-record.md`).

### Alcantara-shaped measurement

`scripts/measure-chunked [TABLE.json] [--ceiling N] [--shared N]` builds a synthetic
change from a table (fictional filler content of exactly the measured sizes, a real derived lockfile summary, compact
added files), partitions it, builds every unit view, merges fake finding-free unit reports, builds the thin chunked
record, signs it with an ephemeral key and verifies it through the one derivation. It prints the unit count,
per-unit sizes (view, owned, shared, manifest, foreign hunks, estimated prompt), the record size against the single-receipt
limit and the signed receipt (one file, or a multi-part receipt) size, then runs the real unit runner against a fake harness and prints the
EXACT prompt characters of every unit and integration session. No AI, network or secret is used. For `02618a9`
it gives 4 units, a 1.55M combined snapshot, a 1.70M record (59.5% of the single-receipt limit) and a largest estimated prompt of about 570K characters.
`src/chunked-measure.test.cjs` asserts these bounds and that every size which used to be refused (170 files, more than 8 units,
a record over the signing limit, roughly 500 paths, a file over 300,000 bytes, a unit over the unit budget, a file of
millions of characters, a single line of a million) is partitioned, reviewed, merged, signed and verified.
