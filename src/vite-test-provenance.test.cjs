'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {viteTestLinks: linkViteTests} = require('./vite-test-provenance.cjs');
const {approvalHold, coveringTests, isTestPath} = require('./acceptance.cjs');
const viteTestLinks = (snapshot, provenance) => linkViteTests(snapshot, provenance, isTestPath);
const {withDiscovery} = require('./receipt-hold.cjs');
const fixture = require('../test/fixtures/vite-provenance/ariston-pr193.json');
const HEAD = 'a'.repeat(40);
const proofs = new WeakMap();
function remember(snapshot, working_directories = {'frontend/tests/ui.test.mjs': 'frontend'}) {
  const tree = {truncated: false, tree: Object.values(snapshot.sources).map(source => {
    const bytes = Buffer.from(source.content);
    return {path: source.path, type: 'blob', mode: '100644',
      sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')};
  })};
  proofs.set(snapshot, {head_sha: snapshot.head_sha, tree, working_directories});
  return snapshot;
}
const options = snapshot => ({viteProvenance: proofs.get(snapshot)});
const gates = {gates: [{name: 'test_integrity', state: 'satisfied'}, {name: 'review_completeness', state: 'satisfied'}]};
const conceptTest = 'frontend/tests/pipeline-concept.test.mjs';
const entry = 'frontend/concepts/pipeline/';
const changed = ['App', 'ConceptShell', 'StoryWorkspace', 'main', 'workspace-review'].map(name => `${entry}${name}.tsx`);
const patch = '@@ -1 +1 @@\n-old()\n+new()';
function ariston() {
  const sources = Object.fromEntries(fixture.sources.map(source => [source.path,
    {path: source.path, content: source.content, ref: fixture.head_sha, kind: 'source', authority: 'untrusted'}]));
  const snapshot = {head_sha: fixture.head_sha, sources, files: changed.map(name => ({path: name, head_source: name, status: 'modified', patch}))};
  proofs.set(snapshot, {head_sha: fixture.head_sha, tree: fixture.head_tree, working_directories: {[conceptTest]: 'frontend'}});
  return snapshot;
}
const load = (target = '/src/App.tsx', config = 'configFile: false') => `import {createServer} from 'vite';
const server = await createServer({${config}});
const app = await server.ssrLoadModule('${target}');`;
function small(content = load(), extra = {}) {
  const data = {'frontend/tests/ui.test.mjs': content, 'frontend/src/App.tsx': "import {Shell} from './Shell.js';\nexport const App = Shell;",
    'frontend/src/Shell.ts': 'export const Shell = 1;', ...extra};
  const sources = Object.fromEntries(Object.entries(data).map(([name, text]) => [name,
    {path: name, content: text, ref: HEAD, kind: 'source', authority: 'untrusted'}]));
  return remember({head_sha: HEAD, sources, files: ['frontend/src/App.tsx', 'frontend/src/Shell.ts'].map(name =>
    ({path: name, head_source: name, status: 'modified', patch}))});
}
const links = snapshot => coveringTests(snapshot, options(snapshot));
const held = snapshot => approvalHold(gates, snapshot, options(snapshot));
const noApp = snapshot => assert.deepEqual(links(snapshot)['frontend/src/App.tsx'], []);

test('immutable Ariston PR193 reproduces all five active holds; dormant literal qualification reaches only the three components', () => {
  assert.equal(fixture.head_sha, 'b1346d788c0eb3c22f30a15d13966fd9a5e7a7e8');
  assert.equal(fixture.vite_version, '7.3.1');
  for (const source of fixture.sources) {
    assert.equal(createHash('sha256').update(source.content).digest('hex'), source.sha256, source.path);
    assert(Buffer.byteLength(source.content) < 60000);
  }
  const snapshot = ariston(), before = JSON.stringify(snapshot);
  assert.equal(approvalHold(gates, snapshot), `no supplied test imports changed production code: ${changed.join(', ')}`);
  assert.deepEqual(Object.values(coveringTests(snapshot)), changed.map(() => []));
  const qualification = options(snapshot);
  const covering = coveringTests(snapshot, qualification);
  for (const name of changed.slice(0, 3)) assert.deepEqual(covering[name], [conceptTest]);
  for (const name of changed.slice(3)) assert.deepEqual(covering[name], [], 'component linkage never travels backwards into an entry');
  assert.equal(approvalHold(gates, snapshot, qualification), `no supplied test imports changed production code: ${changed.slice(3).join(', ')}`);
  assert.equal(JSON.stringify(snapshot), before, 'qualification leaves original immutable evidence untouched');
});

test('ordinary module imports, CWD-relative explicit roots, multiline loads and transitive cycles preserve per-file links', () => {
  const snapshot = small();
  assert.equal(held(snapshot), null);
  assert.deepEqual(links(snapshot), {'frontend/src/App.tsx': ['frontend/tests/ui.test.mjs'], 'frontend/src/Shell.ts': ['frontend/tests/ui.test.mjs']});
  snapshot.sources['frontend/src/Shell.ts'].content = "import './App';\nexport const Shell = 1;";
  remember(snapshot);
  assert.equal(held(snapshot), null);
  assert.equal(held(small(load('/App.tsx', "configFile: false, root: 'src'"))), null);
  assert.equal(held(small(load('./src/App.tsx').replace("('" , "(\n  '"))), null);
  assert.equal(held(small(load().replace("{createServer}", "{createServer as makeVite}").replace('await createServer(', 'await makeVite('))), null);
  const already = small(); already.test_imports = [{path: 'frontend/tests/ui.test.mjs', specifiers: ['../src/Shell.ts']}];
  assert.equal(held(already), null, 'existing discovery is preserved');
  assert.equal(held(small(load('/src/App.tsx', "'configFile': false"))), null);
  assert.equal(held(small(load('/src/App.tsx', "configFile: false, server: {port: 1234, middlewareMode: true}, optimizeDeps: {include: ['react']}, envDir: false, esbuild: {jsx: 'automatic', define: null}"))), null);
  assert.equal(held(small(load() + '\nglobalThis.server;')), null, 'an unrelated property key is not a shadowed variable');
  const root = small(load('/frontend/src/App.tsx'));
  assert.equal(approvalHold(gates, root, {viteProvenance: {...proofs.get(root), working_directories: {'frontend/tests/ui.test.mjs': '.'}}}), null);
});

test('comments, arbitrary strings, fake factories, dynamic paths, nested/dead calls and shadowed or mutated server bindings prove nothing', () => {
  const cases = [
    '// ' + load().replaceAll('\n', '\n// '),
    `const text = ${JSON.stringify(load())};`,
    load().replace("from 'vite'", "from './fake-vite'"),
    load().replace('import {createServer}', 'import type {createServer}'),
    load().replace('import {createServer}', 'import {type createServer}'),
    load().replace("'/src/App.tsx'", 'target'),
    load().replace("'/src/App.tsx'", "`/src/${name}.tsx`"),
    load().replace("'/src/App.tsx'", "'/src/' + 'App.tsx'"),
    load().replace('const app = await', 'async function unused() { const app = await') + '}',
    load().replace('const app = await', 'if (false) { const app = await') + '}',
    load().replace('const server', 'let server'),
    load() + '\nserver.ssrLoadModule = () => ({});',
    load() + '\nconst other = server;',
    load() + '\nfunction fake(server) { return server; }',
    load() + '\nfunction fake(createServer) { return createServer; }',
    load().replace('server.ssrLoadModule', "server['ssrLoadModule']"),
    load().replace('ssrLoadModule(\'/src/App.tsx\')', 'ssrLoadModule(\'/src/App.tsx\', options)'),
    load().replace('await createServer', 'createServer'),
    load().replace('createServer({configFile: false})', 'createServer()'),
    load() + '\n// unterminated syntax\nconst =',
    load() + '\nconst anotherFactory = createServer;',
    load() + '\nglobalThis[server];',
    "process.chdir('/tmp');\n" + load(),
    "process?.chdir('/tmp');\n" + load(),
    "process['ch\\x64ir']('/tmp');\n" + load(),
    "import {chdir} from 'node:process';\n" + load(),
    "import {chdir as changeDirectory} from 'process';\n" + load(),
    load().replace('createServer({configFile: false})', 'createServer(options)'),
    load().replace("import {createServer} from 'vite';", "import {createServer} from 'vite'; import {createServer as other} from 'vite';"),
    load().replace("'/src/App.tsx'", "'/src/\\x41pp.tsx'"),
  ];
  for (const content of cases) noApp(small(content));
});

test('unknown configuration, aliases, escaped roots, URL/query paths and ambiguous identities are not guessed', () => {
  for (const config of ['configFile: true', "configFile: 'vite.config.ts'", 'root: "src"',
    'configFile: false, ...extra', 'configFile: false, configFile: true', 'configFile: false, [key]: 1',
    'configFile: false, root', 'configFile: false, plugins: []', 'configFile: false, root: process.cwd()',
    "configFile: false, root: '/tmp/project'", "configFile: false, root: '../../elsewhere'",
    "configFile: false, root: '../other'", "configFile: false, root: '%2e%2e'",
    "configFile: false, root: '.git'", 'configFile: false, 0: true',
    'configFile: false, server: mutateRoot()', 'configFile: false, esbuild: {get jsx() {return "automatic"}}',
    'configFile: false, envDir: (process.chdir("/tmp"), false)', 'configFile: false, optimizeDeps: {include: [,...names]}',
    "configFile: false, resolve: {alias: {'@': '/frontend/src'}}", 'get configFile() {return false}']) noApp(small(load('/src/App.tsx', config)));
  for (const target of ['@/src/App.tsx', '~/src/App.tsx', 'src/App.tsx', '/@fs/tmp/App.tsx', '/src/App.tsx?raw',
    '/src/App.tsx#fragment', '/src/%41pp.tsx', '//src/App.tsx', '/../../frontend/src/App.tsx', '../src/App.tsx',
    '/../frontend/src/App.tsx',
    'https://host/src/App.tsx', '/src/App.tsx\\0']) noApp(small(load(target)));
  const ambiguous = small(load('/src/App'), {'frontend/src/App.ts': 'export const fake = 1;'});
  noApp(ambiguous);
  for (const suffix of ['.mjs', '.cjs']) {
    noApp(small(load(`/src/App${suffix}`)));
  }
  const wrongFormat = small(load('/src/App.js'), {'frontend/src/not-App.mjs': 'export const wrong = true;'});
  delete wrongFormat.sources['frontend/src/App.tsx'];
  wrongFormat.sources['frontend/src/not-App.mjs'].path = 'frontend/src/App.mjs';
  remember(wrongFormat);
  assert.equal(viteTestLinks(wrongFormat, proofs.get(wrongFormat)).size, 0, '.js does not load a .mjs file');
  const unknownSuffix = small(load('/src/App.data'), {'frontend/src/App.data.ts': 'export const fake = true;'});
  assert.equal(viteTestLinks(unknownSuffix, proofs.get(unknownSuffix)).size, 0, 'an unknown suffix does not infer TypeScript');
  for (const target of ['/@fs/tmp/App.tsx', '/@id/App.tsx', '/@vite/client.ts']) {
    const shadow = small(load(target), {[`frontend${target}`]: 'export const fabricated = true;'});
    shadow.files.push({path: `frontend${target}`, head_source: `frontend${target}`, status: 'added', patch});
    assert.equal(viteTestLinks(shadow, proofs.get(shadow)).size, 0, 'a repository shadow cannot qualify a reserved Vite URL');
    assert.deepEqual(links(shadow)[`frontend${target}`], []);
  }
  const missingCandidate = small(load('/src/App'));
  missingCandidate.files.push({path: 'frontend/src/App.ts', status: 'modified', patch});
  proofs.get(missingCandidate).tree.tree.push({path: 'frontend/src/App.ts', type: 'blob', mode: '100644', sha: 'b'.repeat(40)});
  noApp(missingCandidate);
  const exact = small(load(), {'frontend/src/App.ts': 'export const unrelated = true;'});
  exact.files.push({path: 'frontend/src/App.ts', head_source: 'frontend/src/App.ts', status: 'modified', patch});
  assert.deepEqual(links(exact)['frontend/src/App.ts'], [], 'exact .tsx linkage never covers a same-stem .ts file');
  const otherRoot = small(load('/src/App.tsx'), {'other/src/App.tsx': 'export const wrong = true;'});
  assert.deepEqual(links(otherRoot)['frontend/src/App.tsx'], ['frontend/tests/ui.test.mjs']);
  for (const cwd of [undefined, '/frontend', '../frontend', 'other', 'frontend/../frontend', 'frontend\\src']) {
    const snapshot = small();
    assert.deepEqual(coveringTests(snapshot, {viteProvenance: {...proofs.get(snapshot), working_directories: {'frontend/tests/ui.test.mjs': cwd}}})['frontend/src/App.tsx'], []);
  }
});

test('only complete current-head source participates; missing, duplicate, stale, mismatched and omitted files stay unlinked', () => {
  const app = 'frontend/src/App.tsx', testPath = 'frontend/tests/ui.test.mjs';
  for (const mutate of [
    s => {delete s.sources[app];}, s => {s.sources[app].ref = 'b'.repeat(40);},
    s => {s.sources[app].kind = 'contract';},
    s => {s.sources[app].content = 'x'.repeat(300001);}, s => {s.sources[app].content = 'const =';},
    s => {s.sources.duplicate = {...s.sources[app]};}, s => {s.files[0].head_source = 'missing';},
    s => {s.sources[app].path = 'other/App.tsx';}, s => {s.sources[app].path = '../frontend/src/App.tsx';},
    s => {s.omitted_sources = [{path: app, reason: 'over budget'}];}, s => {s.sources[testPath].ref = 'b'.repeat(40);},
    s => {s.omitted_sources = [{path: testPath, reason: 'missing'}];},
    s => {s.sources[`duplicate-test`] = {...s.sources[testPath]};},
  ]) {const snapshot = small(); mutate(snapshot); noApp(snapshot);}
  const missing = small(); delete missing.sources['frontend/src/Shell.ts'];
  assert.deepEqual(links(missing)['frontend/src/Shell.ts'], [], 'a named but unsupplied changed dependency is not proof');
  const typeOnly = small(undefined, {'frontend/src/App.tsx': "import type {Shell} from './Shell';\nexport type {Shell} from './Shell';\nexport const App = 1;"});
  assert.deepEqual(links(typeOnly)['frontend/src/Shell.ts'], [], 'type-only dependencies carry no runtime behavior evidence');
  const malformed = small(); malformed.sources[app].content = null;
  assert.deepEqual([...viteTestLinks(malformed, proofs.get(malformed))], [], 'malformed source is never parsed as proof');
});

test('static re-exports and directory entries link, while dynamic loads and embedded source strings do not execute', () => {
  const snapshot = small(undefined, {'frontend/src/App.tsx': "export * from './widgets';", 'frontend/src/widgets/index.ts': "export {Shell} from '../Shell';"});
  proofs.get(snapshot).tree.tree.push({path: 'frontend/src/widgets', type: 'tree', mode: '040000', sha: 'b'.repeat(40)});
  assert.equal(held(snapshot), null);
  const dynamic = small(undefined, {'frontend/src/App.tsx': "const text = `import './Shell';`;\nconst later = () => import('./Shell');\nexport const App = 1;"});
  assert.deepEqual(links(dynamic)['frontend/src/Shell.ts'], []);
  const previous = globalThis.__viteQualificationExecuted;
  const inert = small(undefined, {'frontend/src/App.tsx': 'globalThis.__viteQualificationExecuted = true;\nthrow new Error("never execute");'});
  assert.deepEqual(links(inert)['frontend/src/App.tsx'], ['frontend/tests/ui.test.mjs']);
  assert.equal(globalThis.__viteQualificationExecuted, previous);
});

test('trusted head inventory is required; stale bytes, forged identities, symlinks and truncated or ambiguous inventories fail closed', () => {
  const app = 'frontend/src/App.tsx';
  for (const mutate of [
    (s, p) => {p.head_sha = 'b'.repeat(40);},
    (s, p) => {s.head_sha = p.head_sha = 'not-immutable';},
    (s, p) => {p.tree.truncated = true;},
    (s, p) => {p.tree.tree = null;},
    (s, p) => {p.tree.tree.push({...p.tree.tree[0]});},
    (s, p) => {p.tree.tree[0].path = '../escape';},
    (s, p) => {p.tree.tree[0].sha = 'forged';},
    (s, p) => {p.tree.tree.find(item => item.path === app).mode = '120000';},
    (s, p) => {p.tree.tree.find(item => item.path === app).type = 'commit';},
    (s, p) => {p.tree.tree = p.tree.tree.filter(item => item.path !== app);},
    s => {s.sources[app].content = 'export const stale = true;';},
    (s, p) => {delete p.working_directories;},
  ]) {
    const snapshot = small(); mutate(snapshot, proofs.get(snapshot)); noApp(snapshot);
  }
  const snapshot = small();
  for (const proof of [undefined, null, {head_sha: HEAD}, {head_sha: HEAD, tree: {truncated: false}}]) {
    assert.equal(viteTestLinks(snapshot, proof).size, 0);
  }
  snapshot.viteProvenance = proofs.get(snapshot);
  assert.match(approvalHold(gates, snapshot), /no supplied test imports/, 'even an exact tree supplied in snapshot metadata cannot activate qualification');
  const parseError = small(undefined, {[app]: 'const ='});
  noApp(parseError);
});

test('browser and compiled opaque entries remain held despite build config, bundle strings, fabricated manifests or claimed freshness', () => {
  const snapshot = ariston();
  snapshot.compiled_provenance = {head_sha: snapshot.head_sha, fresh: true, entry: `${entry}workspace-review.tsx`,
    test: 'frontend/tests/pipeline-review-bundle.test.mjs', sha256: 'f'.repeat(64)};
  snapshot.test_source_provenance = {enabled: true, entries: changed, attestation: 'passed'};
  snapshot.sources.manifest = {path: `${entry}dist-review/manifest.json`, content: JSON.stringify(snapshot.compiled_provenance),
    ref: snapshot.head_sha, kind: 'source'};
  snapshot.sources.bundle = {path: `${entry}dist-review/workspace-review.js`, content: '// ' + changed.join('\n// '),
    ref: snapshot.head_sha, kind: 'source'};
  const qualification = options(snapshot);
  qualification.viteProvenance.working_directories['frontend/tests/pipeline-review-bundle.test.mjs'] = 'frontend';
  assert.equal(approvalHold(gates, snapshot, qualification), `no supplied test imports changed production code: ${changed.slice(3).join(', ')}`);
  assert.match(approvalHold(gates, snapshot), /App\.tsx/, 'snapshot fields cannot activate the dormant route');
  const orphan = small(undefined, {'frontend/src/orphan.ts': 'export const orphan = true;'});
  orphan.files.push({path: 'frontend/src/orphan.ts', head_source: 'frontend/src/orphan.ts', status: 'added', patch});
  assert.equal(held(orphan), 'no supplied test imports changed production code: frontend/src/orphan.ts');
});

test('dormant receipt and full-CI qualification recompute the same exact links; unresolved gates retain their meaning', () => {
  const snapshot = small();
  const stored = JSON.parse(JSON.stringify(snapshot));
  const qualification = JSON.parse(JSON.stringify(options(snapshot)));
  assert.equal(approvalHold(gates, stored, qualification), held(snapshot));
  assert.equal(held(snapshot), null);
  assert.match(approvalHold(gates, snapshot), /no supplied test imports/, 'ordinary receipt and full-CI callers remain dormant');
  assert.equal(approvalHold(gates, withDiscovery(stored, {test_imports: [], sources: {}}), qualification), null);
  assert.deepEqual([...viteTestLinks(snapshot, qualification.viteProvenance)], [...viteTestLinks(stored, qualification.viteProvenance)]);
  for (const gate of ['test_integrity', 'review_completeness']) {
    const report = structuredClone(gates); report.gates.find(item => item.name === gate).state = 'unresolved';
    snapshot.omitted_sources = [{path: 'frontend/required.ts', reason: 'missing'}];
    assert.equal(approvalHold(report, snapshot, qualification), `${gate.replace('_', ' ')} is unresolved`);
  }
});
