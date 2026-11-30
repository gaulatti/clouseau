# .NET coverage through Cobertura

Version 2 coverage parts opt into `"format": "cobertura"`. The adapter reads Coverlet's
Cobertura XML as data against a complete source inventory, defaulting to `.cs` files.
Version 1's accepted formats and every existing adapter retain their behavior.

For a test project using `coverlet.collector` with the VSTest runner:

```sh
dotnet test --collect:"XPlat Code Coverage"
```

The collector writes `TestResults/<run-id>/coverage.cobertura.xml`. Arrange for the
verification command to place the actual report at a stable, explicit recipe path;
Clouseau does not discover reports or combine runs. With `coverlet.msbuild` instead:

```sh
dotnet test /p:CollectCoverage=true /p:CoverletOutputFormat=cobertura /p:CoverletOutput=./coverage/
```

Use the producer version and test runner your repository pins. Consult Coverlet's
[VSTest](https://github.com/coverlet-coverage/coverlet/blob/master/Documentation/VSTestIntegration.md)
and [MSBuild](https://github.com/coverlet-coverage/coverlet/blob/master/Documentation/MSBuildIntegration.md)
instructions for runner compatibility and the actual output location. This adapter
introduces no dependency on `dotnet` in Clouseau itself.

Example part in the accepted-base version 2 `.clouseau-local.json` coverage array:

```json
{"format": "cobertura", "report": "coverage/coverage.cobertura.xml", "source_directory": "src"}
```

`source_suffixes` may explicitly replace the default, using the same one-to-eight
unique lowercase suffix rules as LCOV, for example `"source_suffixes": [".cs"]`.
Single-report commands accept `--source-suffixes=.cs`. Each part must have a separate
report and a source directory that does not overlap another part.

## Measurements and inventory

* Lines are distinct `(resolved file, positive line number)` class-level `<line>`
  entries, covered when `hits > 0`. Method-level copies are not counted again.
* Branch outcomes come from `condition-coverage="NN% (covered/total)"` on
  `branch="True"` lines. Percentages are advisory; the integer fraction supplies
  the measurement. Branchless lines contribute zero branches.
* Nested and partial classes naming the same file merge per line: maximum hits,
  maximum branch total and maximum covered count, never a sum. Aggregate counts
  cannot identify complementary partial outcomes; two partial entries do not
  establish full branch coverage. Reports whose producer totals count duplicate
  entries separately fail the totals check and require native investigation.
* Root `lines-valid`, `lines-covered`, `branches-valid` and `branches-covered` must
  agree exactly with the merged measured records. They never replace measurements.
* Every inventoried source file must appear, including an entirely untested file.
  A report cannot add a file outside the inventory, including test or generated
  output entries; scope the producer report to the same application sources.
* Existing custom-scope exclusions apply (`.git`, `node_modules`, `vendor`, `test`,
  `tests`, `__tests__`, and `Tests`). Cobertura additionally excludes `bin` and `obj`
  at any depth only when their immediate parent contains a regular `*.csproj` file.
  A plain directory called `bin` or `obj` remains application source. Existing
  LCOV inventories do not acquire these additional exclusions. Cargo `target`
  and SwiftPM `.build` retain their existing root-manifest rules.
* Existing coverage-ignore directive checks remain active, and Cobertura also rejects
  any source that mentions C# `ExcludeFromCodeCoverage` (including the `Attribute`
  suffix, namespace-qualified and `assembly:`/`method:` targeted forms), because
  Coverlet drops such code from the report. Symbolic source files,
  missing files and unexpected report paths fail closed. No report code executes.

Relative `<source>` values resolve from the application working directory. A class
`filename` resolves against each explicit source root (absolute filenames are also
supported), and must identify exactly one real in-inventory file inside
`source_directory`. Traversal in filenames and backslash paths are refused. Produce
reports on the checkout being verified, with native absolute or forward-slash
paths; SourceLink URLs and absent source-root declarations are unsupported.

The dependency-free reader accepts the Coverlet element hierarchy, UTF-8 XML 1.0
declarations, comments, quoted attributes and the five predefined XML entities.
It refuses DOCTYPE/ENTITY declarations, numeric or unknown entities, unsupported
tags, malformed/unbalanced structures and invalid measured integer counts. Input
is limited to 16 MiB UTF-8, 10,000 branch outcomes per line and 1,000,000 per report.
It reads the subset Coverlet writes, rather than arbitrary XML extensions.

Per-file measurements also support changed-line and declared per-file gating.
Exact mode still requires nonempty lines and branches and exactly 100% coverage;
a branchless part is permitted only when another part supplies measured branches.
No threshold, bound or existing format is relaxed.

## Qualification and LCOV limitation

The committed [fixtures](../test/fixtures/cobertura/README.md) are **schema-derived,
not produced by a native Coverlet run**. They follow the public
[Coverlet Cobertura reporter](https://github.com/coverlet-coverage/coverlet/blob/master/src/coverlet.core/Reporters/CoberturaReporter.cs).
The ASG-0010 host has no `dotnet`; native qualification against a real Coverlet
report remains with `gaulatti/pressbox#4`.

An LCOV report without `BRDA` records measures no .NET branches through the `lcov`
adapter. The assignment brief described Coverlet LCOV that way, but the current
upstream [LCOV reporter](https://github.com/coverlet-coverage/coverlet/blob/master/src/coverlet.core/Reporters/LcovReporter.cs)
does emit `BRDA`; a blanket claim that Coverlet never emits branches is inaccurate.
Qualification of Pressbox's pinned producer and actual report remains pending.
This change adds only the Cobertura path and neither changes LCOV behavior nor
infers unreported branch outcomes.
