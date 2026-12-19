# Native verification traces

Run the existing verification commands from the repository root:

```sh
bash scripts/verify-coverage
bash scripts/verify-archive
```

Both commands run their selected Node tests once. The native `spec` reporter writes
every case, diagnostic and test stdout/stderr message to a
separate file from that same execution. The wrapper prints its actual native
outcome and retained artifact identities on completion, forwarding raw child
stdout/stderr unchanged. Node 22 supports paired
[reporters and destinations](https://nodejs.org/download/release/v22.22.0/docs/api/test.html#multiple-reporters).
The reporter format is native Node output; the reporting helper does not parse
it, invent test counts or rerun tests to obtain another report.

Each run creates a new private directory beneath the already ignored
`.clouseau-work/verification-runs/`:

```text
coverage-UNIQUE/                 # or archive-UNIQUE/
  started.json                  # run identity, exact native argv and start time
  native.spec.log               # complete native per-case report
  native.stdout                 # exact child command stdout bytes
  native.stderr                 # exact child command stderr bytes
  manifest.json                 # outcome, paths, byte counts and SHA-256 hashes
```

Per-test stdout/stderr messages are in the complete spec trace; `native.stdout`
and `native.stderr` are the raw streams of the Node command running the
reporters. They are retained without truncation. The console names the full
trace and its actual SHA-256, plus the manifest and its SHA-256. The manifest
records Node version, executable, argv, working directory, native PID, timing,
exit code or signal, forwarded interrupts, and any native spawn error. It also
records the actual helper-module path and digest, including its archived copy. A failed spawn records no
invented native exit status. Missing required trace output fails reporting.

New runs use different directories and never replace the artifact referenced by
an earlier run. Keep the referenced directory with the associated review or CI
evidence. The files remain ordinary operator-owned artifacts; verify their
recorded hashes when copying or inspecting them. They are not a signing or
attestation mechanism.

On a nonzero native exit or interruption, the helper streams the complete
available spec trace to the console as well as retaining it. Native stderr is
also forwarded unchanged. SIGINT, SIGTERM, SIGHUP and SIGQUIT are forwarded to the native
process; its actual exit code or terminating signal remains the command outcome.
A process killed before it can finish may have only its started record and
available trace bytes. No test timeout or process-output limit is raised.

The archive command creates its trace destination in the original checkout
before entering the temporary Git-free archive. Traces therefore survive both
successful and failed archive teardown. The temporary archive is still removed.

Coverage and the archive verifier select mocked unit tests matching
`src/*.test.cjs`; the workflow test package selects mocked unit tests matching
`.github/tests/*.test.mjs`. Filesystem integration specs use `*.int.spec.*` and
stay outside those CI unit-test commands. Their repository code remains
available for explicit local integration testing. The coverage source scope,
exact 100% line and branch requirement and `.clouseau-work/node.lcov`
destination are unchanged. Workflow gates, local recipe, CI permissions and
providers are unchanged.
The Cobertura, Go-outcomes, LCOV, coverage-gate, empty Istanbul map, exact-revert,
and review-semantics unit suites use an in-memory filesystem dependency double
with literal fixture data. Go-outcomes retains all ten native-report behavioral
cases in its mocked suite, including the gate and plan consumers. Native Go
execution remains in the integration suite. They exercise parsing,
inventory, changed-line and declared coverage, and compatibility decisions without
creating host files. The real filesystem and process cases remain in their
integration specs, including the separate provider-process case; `checkProvider`
remains covered by `src/provider.test.cjs`. CI needs Node for these unit commands;
Python coverage.py is only needed for the retained native-report integration specs.
The local CLI unit suite checks identity enrollment using mocked key generation
and filesystem writes, including private permissions and public-only results.
Local review unit tests use an in-memory policy file and mock both qualification
fixture execution and the engine digest. Their original filesystem and process
checks remain in `src/local-cli.int.spec.cjs` and `src/local-review.int.spec.cjs`.
Receipt reuse claims, receipt patches, chunked records, and policy binding also
install these dependency doubles before loading the shared review fixture in each
unit-test process. Their original filesystem/process checks remain in the matching
`*.int.spec.cjs` files, outside every CI unit selector.

The test run uses only the native spec reporter. Each test process writes its raw
V8 coverage report to `.clouseau-work/v8-coverage` (`NODE_V8_COVERAGE`), and
`scripts/v8-coverage-gate.cjs` merges those reports with `src/v8-coverage.cjs`
and writes the LCOV file. Node's own `--experimental-test-coverage` merge is not
used: it folds the reports in the order the filesystem lists them, V8 omits a
block range whose count equals its parent's, and the fold therefore reports a
different (sometimes falsely incomplete, sometimes falsely complete) result for
different directory orders. The repository merge adds per-character execution
counts, which does not depend on order, and its tests prove every arrival order
of the same reports gives the same result.

Adding a third dot reporter produces a real Node22 listener warning, so live
dots are deliberately avoided without suppressing warnings or changing limits.
Compact successful reporting does not change the tests executed or any gate.

## Hosted retention and cleanup

The existing CI verification job uploads the complete per-run directory as
`native-verification-RUN_ID-RUN_ATTEMPT`, even after a verification failure. Its
event predicate is the same as the code checks, so metadata-only runs do not
upload artifacts. A failure before Node starts may leave no Node trace;
the uploader reports that honestly without replacing the original failure.

After the hosted runner is discarded, download that run/attempt-specific artifact
and use each relative `coverage-UNIQUE` or `archive-UNIQUE` directory to locate
the original trace. Verify all manifest hashes. Keep a verified downloaded copy
with the review evidence before hosted retention expires. The archived test step
uses the same archive script and archived helper as local verification.

Do not remove a local checkout's referenced trace directory during cleanup until
the complete started/manifest/raw/spec files are archived and hash-verified.
Record the original path and stable archive/artifact location together; a hash
without the retained full bytes is insufficient evidence.

## What a failed CI step prints

Inside GitHub Actions a real verification run writes, on standard error, each
command's index and argv when it starts and its exit status and duration when it
ends. When the step exits nonzero, the last line is `clouseau: failed:` followed
by the failing command and its status, the coverage condition, or the signal that
interrupted the run. These lines are not part of the evidence and change nothing
about what passes.
