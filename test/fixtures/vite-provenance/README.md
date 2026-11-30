# Ariston PR193 provenance fixture

`ariston-pr193.json` contains complete, unchanged UTF-8 source fetched via the GitHub contents API
from `gaulatti/ariston` at immutable head `b1346d788c0eb3c22f30a15d13966fd9a5e7a7e8`, the exact
consumer named in [Clouseau #262](https://github.com/gaulatti/clouseau/issues/262). Each entry records
its original repository path and SHA-256 of the content. The regression validates those hashes and
a 60,000-byte per-source bound; the qualifier also checks each source against its original Git blob SHA.
The fixture includes the complete 970-entry head tree, is about 285 KB, requires no external credentials,
and is parsed as data; none of its application or test code executes in the qualification.

Included: actual Vite and compiled-fragment tests; App, StoryWorkspace, ConceptShell, story model;
browser and opaque review entries; HTML entries/template; isolated Vite config and review build
script. The consumer's immutable `frontend/package-lock.json` pins `node_modules/vite` to 7.3.1
(the full dependency lock is not needed in this bounded source fixture).

The build/test pair is negative evidence for compiled provenance: it does not provide a trusted
current-run build/source/artifact/test binding. Keeping those exact sources prevents a literal Vite
component load from accidentally covering the separate compiled or browser entry. See
[the qualification contract](../../../docs/vite-test-provenance.md).
