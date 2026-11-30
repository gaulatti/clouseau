# Vite test-source provenance qualification (dormant)

Issue [#262](https://github.com/gaulatti/clouseau/issues/262) permits conservative Vite literal-module
resolution **and/or** fresh compiled-artifact provenance. This change qualifies the Vite literal route
only. It does not activate it, qualify compiled evidence, waive a hold, or clear Ariston #81 / PR193.

## Boundary and API

`coveringTests(snapshot, {viteProvenance})` and
`approvalHold(report, snapshot, {viteProvenance})` can explicitly exercise the dormant route.
`viteProvenance` contains `head_sha`, the complete nontruncated recursive GitHub tree response in
`tree`, and `working_directories` mapping each fully supplied test's repository path to its execution
directory (`.` for the repository root). A trusted collector must fetch the tree at that exact head
and derive directories from the protected verification recipe's actual execution context. It is an
engine call argument, **not** a snapshot field, contributor manifest, environment variable, policy/config
option or receipt claim. No production caller supplies it. `validateApproval`,
normal source discovery, local receipt checks and full CI retain their existing behavior.

The qualifier parses the already collected immutable head source using the bundled Babel parser. It
never starts Vite, executes application code, evaluates config files/plugins, or reads the filesystem
or network. It requires one named `createServer` import from `vite`, a top-level immutable server
binding initialized by `await createServer({...})`, explicit `configFile: false`, and an awaited
top-level declaration initialized by `server.ssrLoadModule('literal')`. Multiline arguments and a
renamed named import are supported. Comments, strings, template expressions, concatenation, unknown
factories, nested/dead calls, shadowed bindings, mutation and escaped server references do not qualify.
Configuration must be static literal data; getters, calls, spreads and side-effecting expressions are
rejected. Explicit CWD changes invalidate the protected directory binding and yield no new links.

The default Vite root is the caller-provided working directory; a literal relative `root` may select a
subdirectory. Root-relative URLs and relative source imports resolve within that root. Only complete,
parseable, uniquely identified, current-head JS/TS source can participate. Every source's UTF-8 bytes
must match its Git blob SHA in the separately supplied head tree;
symlinks and submodules cannot participate. Changed files must also match their collected
`head_source` identity. Omitted/missing sources cannot be intermediates or targets.
Extension/index resolution and `.js` imports of TS files require one unambiguous inventoried candidate,
against the complete head inventory, including candidates whose text is missing. There is no path-tail
matching. Qualified edges carry exact file paths rather than the legacy import resolver's extension-insensitive specifiers.

Transitive static runtime imports/re-exports are followed, with cycle detection. Type-only imports do
not establish runtime linkage. Bare package dependencies, implicit `@/`, `~/` and `src/` aliases,
`resolve` overrides, plugins, dynamic imports, all reserved `/@` URLs (including `/@fs/` and `/@id/`),
URL schemes, query/hash
suffixes, encoded paths, external roots and source outside the root are deliberately unsupported.
Unsupported syntax yields no new edge; it never grants a waiver or deletes an existing hold.
The historical ordinary-import route is unchanged.

Linkage identifies a test/source relationship, not successful execution or affirmative behavioral
coverage. Existing technical checks, source completeness, reviewer evidence, per-file approval holds,
unresolved integrity/completeness gates and signed-receipt validation still apply.

## Frozen consumer evidence and compiled boundary

The fixture under `test/fixtures/vite-provenance` preserves exact source from Ariston PR193 at
`b1346d788c0eb3c22f30a15d13966fd9a5e7a7e8`, including both actual tests, component/entry sources,
HTML entries, isolated Vite config and the inline build script. Its package lock pins Vite **7.3.1**.
The semantics were checked against the [Vite 7 API](https://v7.vite.dev/guide/api-javascript),
[root contract](https://v7.vite.dev/config/shared-options#root),
[SSR guide](https://v7.vite.dev/guide/ssr) and
[7.3.1 resolver source](https://github.com/vitejs/vite/blob/v7.3.1/packages/vite/src/node/plugins/resolve.ts).
These static forms are the compatibility limit, not support for arbitrary Vite versions or plugins.

The active route holds all five changed TSX files. Explicit dormant qualification links `App`,
`StoryWorkspace` and transitive `ConceptShell` to the real `pipeline-concept.test.mjs`. It does **not**
link the browser `main.tsx` or opaque `workspace-review.tsx` entries: component testing never travels
backwards along an import into a different entry.

The actual inline build script compiles `workspace-review.tsx`, replaces its logo reference, and writes
an HTML fragment. The actual compiled test reads that generated fragment and exercises its host theme,
storage failure and draft interactions. Source literals, build configuration, an HTML entry, a generated
bundle, a source map, a claimed fresh hash or an entry manifest alone do not prove which current-head
sources produced the artifact exercised by a passing test. This qualification accepts none of them.
No fresh build-to-test observation is present in the immutable source snapshot. Stale/mismatched,
forged and unrelated compiled claims therefore remain held.

## Separate activation and delivery

A named follow-up must wire the complete head tree, protected execution CWD and immutable test/source
collection through **both** receipt and full-CI discovery. Receipt compression currently retains import specifiers,
which cannot reconstruct Vite server syntax; those strings must not be treated as qualified proof.
Both paths must recompute identical exact links from the same source/context and preserve them through
record/assessment/gate verification before activation. There is intentionally no user-facing switch.

A compiled route additionally needs a trusted, fresh observation that binds the exact head/source set,
build entry/configuration, emitted artifact identity, post-build transformations, consumed bytes and
successful behavior test in the same verification run. A contributor-generated manifest cannot supply
that authority. Standalone browser and opaque inline entries require their own per-entry evidence.

Before declaring downstream unblocked, run the active protected route against the unchanged real
consumer source and evidence, with all native coverage, independent review and CI gates passing.
Until then downstream retains its branches and blocked status. No approval or merge is claimed here.

## Verification

`node --test src/vite-test-provenance.test.cjs` reproduces the five-file hold and checks conservative
positive/negative linkage, root/alias boundaries, exact source identity, transitive imports, orphan and
entry isolation, fabricated compiled proof, dormant defaults and unchanged integrity/completeness
holds. The qualification is deterministic after JSON serialization for local/CI use; production
receipt and full-CI activation is explicitly deferred.

This is a static review-engine change. It adds no backend, scraper endpoint, deployment, application
metrics, credentials, workflow, signature/enrollment or branch-protection change.
