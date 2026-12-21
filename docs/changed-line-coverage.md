# Changed-line coverage (opt-in)

The default coverage gate is exact 100% line and branch coverage of the whole
application. A repository whose existing coverage is far below that can opt in to
a different gate instead of being blocked by it:

> Every line and branch the pull request **adds or modifies** must be covered,
> and the repository-wide **uncovered** line and branch counts must not exceed
> the base revision's.

Nothing changes for a repository that does not opt in: with the setting unset
(or `exact`) the gate, its output and the assessment and approval wording are
the same as before.

## Enabling it

The mode lives only in the protected repository configuration
(`.github/clouseau.json`), which is a control path: changing it needs the
exact-revision owner confirmation like any other policy change.

```json
{ "version": 2, "...": "...", "coverage": { "mode": "changed_lines" } }
```

`coverage.mode` is `"exact"` (the default), `"changed_lines"` or
[`"declared"`](declared-coverage.md); no other key is accepted. The verification step name stays
`Enforce 100% line and branch coverage`, because installed workflows already
use that name. Listing that step, or setting `coverage.mode`, is how a repository
declares a PR-stage coverage rule; with neither, Clouseau requires no coverage
at PR time (see the README).

## Workflow wiring

`operation: coverage` switches mode only when **both** the protected `config`
says `changed_lines` **and** the workflow passes `coverage-base-ref`. Anything
else runs the exact gate, which is the stricter direction.

| Input | Meaning |
| --- | --- |
| `config` | The protected configuration. Pass the **base** revision's file (for example `git show "$BASE_SHA:.github/clouseau.json"`), never the contributor's. |
| `coverage-base-ref` | Base revision to diff against, for example the PR base SHA. The checkout needs its history (`fetch-depth: 0`). |
| `coverage-baseline` | **Path to a file** of JSON totals measured on the base revision (`baseline.json` below): `{"lines":[total,covered],"branches":[total,covered]}`. Inline JSON is rejected as an unreadable baseline. |

Produce the baseline by running the same tests on the base checkout and then:

```sh
node "$CLOUSEAU_ROOT/bin/coverage-gate.cjs" totals REPORT SOURCE_DIRECTORY FORMAT > baseline.json
node "$CLOUSEAU_ROOT/bin/coverage-gate.cjs" totals-plan ACCEPTED_CONFIG [DIRECTORY] > baseline.json
```

`totals` measures without gating, so a repository below 100% can run it. The
baseline must come from the protected base revision, never from the pull request.

The gate itself is `changed-check REPORT SOURCE_DIRECTORY FORMAT BASE_REF BASELINE`
(single artifact) or `changed-plan ACCEPTED_CONFIG DIRECTORY BASE_REF BASELINE`
(version 2 recipe with several native parts). Both print
`changed lines: covered/total` and `changed branches: covered/total` and fail with
the first uncovered `file:line` entries.

## What counts as changed

The diff is `git diff --unified=0 BASE_REF...HEAD` (changes since the merge base,
no rename detection). A measured line is *changed* when it is added or modified.
A measured branch outcome is *changed* when its decision line is changed.
Deleted lines, files outside the measured source directory, and unmeasured
lines are ignored. A change with no measured lines or branches passes the
changed-line half; the repository-wide half still applies. Paths git would
quote (control characters, quotes) fail closed.

| Format | Line unit | Branch unit |
| --- | --- | --- |
| `istanbul`, `lcov` | statement or `DA` line | the decision's source line (`loc`, else legacy `line`, else first outcome); `lcov` has none when the report has no `BRDA` record |
| `coveragepy` | executed/missing line | decision exit, by its origin line |
| `go` | every line of a profile block | the block, covering its line range (Go records no finer unit) |
| `llvm` | not supported: the summary has no per-line data, so the mode fails closed |

Ignore directives, missing sources, duplicate or inconsistent reports are
rejected exactly as in the exact gate, because the same adapters measure first.

For [`cobertura`](dotnet-coverage.md), lines use distinct class-level line numbers and
branch outcomes use the same decision line (`from` and `to` both name that line).

## Swift, Rust and other lcov languages

An `lcov` part reads any language's lcov report once the recipe declares which
source files make up the application. The optional part field is
`source_suffixes`:

```json
{"format": "lcov", "report": "coverage/llvm.lcov", "source_directory": "celesti", "source_suffixes": [".swift"]}
```

* A non-empty list of one to eight distinct strings, each matching `^\.[a-z0-9]{1,8}$`
  (for example `".swift"`, `".rs"`); anything else, and the field on a format other than `lcov` or `cobertura`, is
  rejected before any report is read. Absent, the inventory is the JS/TS list, exactly as before; for
  `format: cobertura` absent means the `.cs` inventory.
* The single-report commands (`check`, `totals`, `changed-check`, `declared-check`) take the same list as
  `--source-suffixes=.swift,.rs`; the plan commands read it from the recipe and reject the flag.
* Strictness is unchanged: every file with a declared suffix under the source directory must appear in the
  report (`Missing application source coverage`), a report entry the inventory does not contain is
  `Unexpected or duplicate application coverage`, and ignore directives fail the gate. `SF:` paths may be
  absolute (as `llvm-cov` writes them) or workspace-relative.
* Exclusions: everything the JS/TS inventory skips (`.git`, `node_modules`, `vendor`, `test`, `tests`,
  `__tests__`) stays excluded. A declared-suffix part additionally excludes `Tests` at any depth (the SwiftPM
  and Xcode spelling), `target` directly under a source directory that contains `Cargo.toml`, and `.build`
  directly under one that contains `Package.swift` (the Cargo and SwiftPM build outputs). A module that is
  merely named `target` elsewhere, such as `src/target/`, is application source. Nothing else is skipped.
* Ignore directives: besides `c8`/`istanbul`/`v8 ignore`, a declared-suffix part fails on `LCOV_EXCL_*`,
  `GRCOV_EXCL_*`, `coverage(off)` and tarpaulin's `skip`/`tarpaulin_include`. The JS/TS default keeps its set.
* `LF`/`LH` are not compared for a declared-suffix part. `llvm-cov export -format=lcov` writes them from its own
  summary, which differs from its `DA` records (measured: `LF:35` against 31 `DA` records), so the `DA` records
  alone are measured. `BRF`/`BRH` are still compared with the `BRDA` records, and the default part still compares all four.

### Record tags the reader does not measure

The reader measures `DA`, `BRDA`, `LF`, `LH`, `BRF` and `BRH` (and skips `TN`, `FN`, `FNDA`, `FNF`, `FNH`). Any other
tag, such as the `VER:`, `FNL:` and `FNA:` records lcov 2.x writes, is ignored inside or outside a source record, and
every command that measures the report appends
`note: ... the lcov report has unrecognized record tags, which were ignored: FNA, FNL, VER` (at most ten tags). A
malformed measured record (`DA:1,x`), a measured record outside a source record and mismatched totals still fail.

### Branches when the report has no `BRDA`

`llvm-cov` lcov reports carry `BRF:0`/`BRH:0` and no `BRDA` record. For such a report branches are **not
measured**: they count `0/0` (never 100%), and every command that measures it appends
`note: ... the lcov report has no BRDA records, so branches are not measured and only lines are gated`
(for a plan, prefixed with the part number, format and source directory). In `changed_lines` mode the
changed-branch and branch-regression halves then have nothing to gate, so **only lines are gated** for that
part. A report that does have `BRDA` records is always measured on branches and carries no note. In exact
mode a plan whose parts all lack branches still fails (`No branches measured`); only a plan with measured branches elsewhere can include a branchless part.

## Regression rule

The repository-wide regression check compares **uncovered counts**, not coverage
percentages. For each metric, uncovered = total - covered, taken from the baseline
`[total, covered]` and from the pull request's measured totals:

* For lines and for branches separately, the pull request fails only when its
  uncovered count is greater than the base revision's.
* A lower coverage ratio with an unchanged uncovered count passes. Deleting
  covered code therefore does not fail the ratchet.
* Adding one uncovered line or one uncovered branch fails, even when the ratio
  rises.
* A decrease in one metric does not offset an increase in the other.
* A metric with a total of zero has no uncovered items and passes.

A failure prints both uncovered counts, for example
`branches: repository-wide coverage fell below the base revision (base uncovered 16, now uncovered 17)`.

This is an aggregate rule: a change can delete uncovered code and add uncovered
code in the same metric and still pass the ratchet. The changed-line half still
fails on each uncovered line or branch the pull request adds or modifies.

Changed-line gating is unchanged by this rule: the changed-line checks and their
messages are the same as before, and a changed-line failure is reported before the
ratchet failure for the same metric.

## Limits

* Local (`clouseau review`) verification still reports exact-100% status for the
  `.clouseau-local.json` recipe. It is advisory; CI is the authority.
* The assessment, gate and approval texts name the active requirement
  (`changed-line coverage` instead of `exact coverage`).
* Metrics: this repository is a CI engine and exposes no Prometheus backend;
  there is no metrics impact.
