# Chunked review unit runner

Status: live. `clouseau review` calls `src/chunked-review.cjs` through `src/chunked-wiring.cjs` whenever the change does not fit one snapshot (see `docs/local-review.md`, "Chunked local review").
`src/local-review.cjs` now exposes `investigate` and `gradeReview`, extracted unchanged from `localReview`
(an ordinary review asks the same prompts in the same order).

`chunkedReview({snapshot, plan, seams, ask, chunked, journal, scope})` runs every unit of a `clouseau-partition/1`
or `/2` plan (a `/2` unit is reviewed with its `context_ids`, and its prompt says what they are) through the unchanged examiner and challenger on that unit's `unitView`, then one blind integration pass per
role, `mergeUnitReports`, and one grading round per role over the merged findings. It returns
`{result, partition, seams, reviews}`: `result` and `partition` have the record v3 shape the chunked verifier
accepts (no merged report or scores stored); `reviews` carry the merged reports for `combine` and `reconcile`.

* Limits come only from the protected `local_review.chunked` object (`params`, `concurrency` default 2, maximum 8,
  `unit_deadline_ms` default 300000, `integration_cap` default 250000, `integration_call_seams` default 60,
  `integration_max_seams` default 400). Unknown fields are refused.
* Size never refuses a review: any number of units runs in waves of `concurrency` sessions, each session bounded by
  the deadline. A missed deadline refuses with `unit_deadline` and `retry_ceiling` (half of `C`) so the caller can
  re-plan smaller units; finished sessions replay from the journal.
* The journal remembers every finished call by (scope, role, phase, request digest). A resumed review never samples
  a finished call again, a negative result included; a response that fails its own check is not remembered.
* A unit is reviewed only on its own evidence: a source request from a unit refuses (`unit_source_request`).
* Integration: each seam gets one disposition (`checked`, `finding`, `missing`); anything but `checked` leaves
  `review_completeness` unresolved (an integration finding cannot yet be a scored finding). The cost of the pass
  follows the number of seams, not the size of the change (`src/integration-plan.cjs`, `src/seam-excerpts.cjs`):
  seams carry only the lines that make the edge; they are ranked (removed import, export consumer, lost test,
  plain import) and at most `integration_max_seams` go to the model, `integration_call_seams` per session and also
  under `integration_cap`; every seam beyond the limit is recorded in an `unreviewed` integration entry as `missing`,
  which holds approval exactly like an unexamined seam. With no seams (CI recomputes them, so it is a verifiable
  fact) no integration session is made and the record has empty integration entries; the verifier then does not
  require an integration execution. `mergeWithIntegration` is the pure merge a verifier hook recomputes.
* A file too large for one unit is split into segments by the planner (`docs/local-review.md`); the runner carries each
  unit's `parts` and gives `unitView` the segment limit derived from the protected `C` and `S`. A record above one
  receipt is signed in parts (`docs/chunked-record.md`), so neither is a refusal any more.
* Typed gaps for the integrator: `integration_input_too_large`, `seam_too_large` and `prompt_too_large`.
  Integrity refusals: `chunk_config_invalid`, `plan_invalid`, `seams_invalid`, `integration_invalid`, `partition_invalid`.
* Not supported while concurrent: the agent-session exchange numbers sessions by call order, so wiring must key
  agent sessions by `task.unit`, `task.role` and `task.phase`.

## Integration source proof and unit completeness

The integration prompt identifies frozen `snapshot.json` and its `sources` root. Local CLI prompts also name its absolute
location. Each seam carries bounded frozen-source windows for tool-free reviewers; a truncated window does not establish
that the rest of the file was read. Reviewers must use frozen bytes, never infer missing files from their working directory.

Integration dispositions may include `evidence` entries `{source, start, end, quote}`. Coordinates are one-based and quotes
must exactly match those lines in the frozen source. An answer marking every requested seam `missing` without any valid
citation is invalid and follows the existing retry/session-failure path. It does not become a finding. Controller-generated
overflow entries remain missing completeness evidence and are not reviewer answers.

A unit's missing dependency can become inspected only when that role's integration marked its matching cross-unit seam
`checked` and cited both endpoint sources. The unit must own one endpoint and the missing path must be the foreign endpoint with current-head source.
Unrelated missing paths, missing source inventory, unchecked seams, and independent unresolved gates still hold approval.
Original unit reports remain unchanged in the record; the receipt verifier derives the same clearance and proof from the
signed integration entries. Unit reviewers still cannot request sources outside their unit.
