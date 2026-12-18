# Clouseau self-review

The repository's local recipe runs the existing exact native Node
coverage gate, a Git-free archive test, and the workflow security/contract
suite. Use Node 22, matching CI. The coverage.py, LCOV and Cobertura
filesystem integration fixtures live under `test/integration/`; they remain in
the repository and are not invoked by CI. Install `requirements-test.txt` only
when regenerating the coverage.py reports. Run the
global `clouseau review` command from a clean committed candidate. The accepted
base supplies the recipe and public signer enrollment; neither is trusted merely
because it appears on a proposed branch.

`scripts/verify-coverage` retains an LCOV report, merged deterministically from
the raw V8 reports of the native test run, at `.clouseau-work/node.lcov`. The existing 100% line and branch thresholds and
complete source loader remain in force. The recipe declares `"format": "lcov"`: the shared
coverage reader (`src/coverage-lcov.cjs`) measures distinct `DA` lines and `BRDA` branches against the
complete JS/TS source inventory, cross-checks the producer's `LF/LH/BRF/BRH` totals, and rejects
ignore directives, duplicate, foreign or missing files. A clean local review therefore records
`commands: passed` and measured exact coverage. No textual percentage is converted into
Istanbul or LLVM counters. LCOV is accepted for local assessment only; shared native CI
configuration still lists only the formats in the coverage plan. Coverage never authorizes
a technical approval or merge on its own: independent CI continues to enforce the existing
native exact-coverage command and all other named checks.

`scripts/verify-coverage` runs unit tests with mocked dependencies and does
not require Python or coverage.py.

The existing CI policy predates the local recipe. Generic first-install mode
must not treat that policy as absent. Enroll the proposed recipe and public key
through the existing owner-authorized controller installation procedure in
[change acceptance](change-acceptance.md), with a frozen owner-authored PR,
exact-head intent confirmation, independent verification and scored Clouseau
assessment. Preserve all existing rules and manual initial owner acceptance.
After that revision reaches protected main, a useful ordinary follow-up must
run the local examiner/challenger and demonstrate signed reuse in hosted CI
without model calls. Initial bootstrap alone does not complete that proof.

The registered public key identifies the native GitHub actor `gaulatti`. Private
signing material remains in the existing trusted local runner outside Git and
all review evidence. Normal bootstrap refresh and one frozen protected engine
revision remain mandatory.
