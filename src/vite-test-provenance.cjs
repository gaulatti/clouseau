'use strict';

// Dormant qualification only: no production collector calls this module. The caller must supply each
// test's working directory from the protected recipe and a full immutable head tree, never from
// contributor metadata. Source bytes must match the tree's Git blob identity.
// Inspect source as data; do not start Vite, evaluate configuration, or load application code.
const path = require('node:path').posix;
const {createHash} = require('node:crypto');
const parser = require('../vendor/babel-parser/index.cjs');
const JS = /\.[cm]?[jt]sx?$/;
const safe = value => typeof value === 'string' && value.length > 0 && value.length < 500 &&
  !/[\\\0%?#:]/.test(value) && !value.startsWith('/') &&
  value.split('/').every(part => part && !['.', '..', '.git', 'node_modules'].includes(part));
const directory = value => value === '.' || safe(value);
const within = (root, target) => root === '.' ? safe(target) : target === root || target.startsWith(`${root}/`);
const literal = node => node?.type === 'StringLiteral' && !node.extra.raw.includes('\\') ? node.value : null;
const nameOf = node => node.type === 'Identifier' ? node.name : literal(node);

function object(node) {
  if (node?.type !== 'ObjectExpression') return null;
  const result = new Map();
  for (const property of node.properties) {
    if (property.type !== 'ObjectProperty' || property.computed || property.shorthand) return null;
    const key = nameOf(property.key);
    if (!key || result.has(key)) return null;
    result.set(key, property.value);
  }
  return result;
}

function staticValue(node) {
  if (['BooleanLiteral', 'NumericLiteral', 'NullLiteral'].includes(node.type)) return true;
  if (node.type === 'StringLiteral') return literal(node) !== null;
  if (node.type === 'ArrayExpression') return node.elements.every(item => item && staticValue(item));
  const properties = object(node);
  return properties !== null && [...properties.values()].every(staticValue);
}

function parse(source) {
  try {
    return parser.parse(source.content, {sourceType: 'module', plugins:
      /\.(?:[cm]?ts|tsx)$/.test(source.path) ? ['typescript', ...(/\.tsx$/.test(source.path) ? ['jsx'] : [])] : ['jsx']}).program;
  } catch {return null;}
}

// Walk actual syntax nodes, not comments, string contents or Babel's metadata.
function* nodes(node, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  yield {node, parent};
  for (const [key, value] of Object.entries(node)) {
    if (['loc', 'extra', 'comments', 'tokens', 'leadingComments', 'trailingComments', 'innerComments'].includes(key)) continue;
    if (Array.isArray(value)) {
      for (const child of value) yield* nodes(child, node);
    } else if (value && typeof value === 'object') yield* nodes(value, node);
  }
}

function imported(program, module, importedName) {
  return program.body.filter(node => node.type === 'ImportDeclaration' && node.importKind !== 'type' && node.source.value === module)
    .flatMap(node => node.specifiers.filter(item => item.type === 'ImportSpecifier' && item.importKind !== 'type' &&
      nameOf(item.imported) === importedName).map(item => item.local));
}

// A binding is supported only when every occurrence is one of the exact syntax nodes we proved.
// This deliberately rejects shadowing, aliases, method replacement and escaped server references.
const bound = (program, identifier, allowed) => [...nodes(program)].every(({node, parent}) =>
  node.type !== 'Identifier' || node.name !== identifier.name || allowed.has(node) ||
  (parent?.type === 'ObjectProperty' && parent.key === node && !parent.computed && !parent.shorthand) ||
  (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed));

function configuration(node, cwd) {
  const config = object(node);
  if (!config || ![...config.values()].every(staticValue) || config.get('configFile')?.value !== false || config.get('configFile').type !== 'BooleanLiteral' ||
    [...config.keys()].some(key => !['configFile', 'root', 'server', 'appType', 'esbuild', 'optimizeDeps', 'envDir'].includes(key))) return null;
  // Roots are literal paths relative to the known recipe CWD. No process.env, resolve(), config file,
  // plugin, spread or inferred path is evaluated. A missing root has Vite's documented CWD meaning.
  const rootValue = config.has('root') ? literal(config.get('root')) : '.';
  if (rootValue === null || rootValue.startsWith('/') || /[\\\0%?#:]/.test(rootValue) || rootValue.split('/').includes('..')) return null;
  const root = path.normalize(path.join(cwd, rootValue));
  if (!directory(root)) return null;
  // resolve.alias and plugins may change module identity. They require observed bindings and are
  // deliberately unsupported; never apply the active linker's historical path-tail alias heuristic.
  return {root};
}

function viteLoads(program, cwd) {
  // A test that explicitly changes CWD invalidates the protected recipe's directory binding.
  // No application execution is attempted to discover a replacement root.
  if ([...nodes(program)].some(({node}) => ['MemberExpression', 'OptionalMemberExpression'].includes(node.type) &&
    (node.property.name === 'chdir' || node.property.value === 'chdir')) ||
    imported(program, 'node:process', 'chdir').length || imported(program, 'process', 'chdir').length) return [];
  const factories = imported(program, 'vite', 'createServer');
  if (factories.length !== 1) return [];
  const factory = factories[0];
  const factoryUses = new Set([factory]);
  // import {createServer} uses separate imported/local Identifier nodes with the same name.
  for (const {node} of nodes(program)) if (node.type === 'ImportSpecifier' && node.local === factory) factoryUses.add(node.imported);
  const loads = [];
  for (const statement of program.body) {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue;
    for (const declaration of statement.declarations) {
      const call = declaration.init?.type === 'AwaitExpression' ? declaration.init.argument : null;
      if (declaration.id.type !== 'Identifier' || call?.type !== 'CallExpression' ||
        call.callee.type !== 'Identifier' || call.callee.name !== factory.name || call.arguments.length !== 1) continue;
      factoryUses.add(call.callee);
      const config = configuration(call.arguments[0], cwd);
      if (!config) continue;
      const server = declaration.id;
      const serverUses = new Set([server]);
      const candidate = [];
      for (const {node, parent} of nodes(program)) {
        if (node.type !== 'MemberExpression' || node.computed || node.object.type !== 'Identifier' || node.object.name !== server.name ||
          parent?.type !== 'CallExpression' || parent.callee !== node) continue;
        if (node.property.name === 'close') serverUses.add(node.object);
        if (node.property.name !== 'ssrLoadModule') continue;
        // Only awaited top-level module loads: nested/dead callbacks and unobserved dynamic calls
        // cannot establish a new edge. The real Ariston tests use this form, including multiline calls.
        const top = program.body.some(item => item.type === 'VariableDeclaration' && item.declarations.some(value =>
          value.init?.type === 'AwaitExpression' && value.init.argument === parent));
        if (!top || parent.arguments.length !== 1 || literal(parent.arguments[0]) === null) continue;
        serverUses.add(node.object);
        candidate.push({specifier: literal(parent.arguments[0]), ...config});
      }
      if (bound(program, server, serverUses)) loads.push(...candidate);
    }
  }
  return bound(program, factory, factoryUses) ? loads : [];
}

function runtimeImports(program) {
  return program.body.filter(node => ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) &&
    node.source && node.importKind !== 'type' && node.exportKind !== 'type' &&
    (!node.specifiers?.length || node.specifiers.some(item => item.importKind !== 'type' && item.exportKind !== 'type')))
    .map(node => literal(node.source)).filter(value => value !== null);
}

function targetOf(from, specifier, root, sources, inventory) {
  // /@fs, /@id and other Vite virtual URLs never name a project-root file, even if the repository
  // deliberately contains a same-spelled path. Do not turn an external/virtual load into proof.
  if (/[\\\0%?#:]/.test(specifier) || specifier.startsWith('//') || specifier.startsWith('/@')) return null;
  let target;
  if (specifier.startsWith('/')) {
    if (specifier.split('/').includes('..')) return null;
    target = path.join(root, specifier.slice(1));
  }
  else if (specifier.startsWith('.')) target = path.join(path.dirname(from), specifier);
  else return null; // No implicit @/, ~/, src/ aliases or package-name guesses.
  target = path.normalize(target);
  if (!safe(target) || !within(root, target)) return null;
  if (path.extname(target) && !JS.test(target)) return null;
  // An explicit suffix is never exchanged for a different JS module format. Only the documented
  // .js-for-TypeScript form is qualified; .mjs/.cjs-to-TypeScript routes remain unsupported.
  const candidates = new Set(JS.test(target) ? [target, ...(target.endsWith('.js') ?
    [`${target.slice(0, -3)}.ts`, `${target.slice(0, -3)}.tsx`] : [])] :
    [target, ...['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx'].flatMap(extension => [`${target}${extension}`, `${target}/index${extension}`])]);
  const found = [...candidates].filter(candidate => inventory.has(candidate));
  // Do not choose a plausible source when the supplied evidence cannot disambiguate resolution.
  return found.length === 1 && sources.has(found[0]) ? found[0] : null;
}

// Exact file edges, recomputed from full immutable text. Never encode these as ordinary import
// specifiers: the legacy resolver deliberately accepts ambiguous stems and path-tail aliases.
// No snapshot field, manifest, bundle or signed-receipt claim activates this dormant qualification.
function viteTestLinks(snapshot, provenance, isTestPath) {
  const edges = new Map();
  // The context is supplied separately by the trusted collector: a complete tree fetched at this
  // exact head and execution directories from the protected recipe. Contributor manifests cannot
  // substitute for it. A truncated inventory cannot disambiguate extension/index resolution.
  if (!/^[a-f0-9]{40}$/.test(snapshot.head_sha) || provenance?.head_sha !== snapshot.head_sha || provenance.tree?.truncated !== false || !Array.isArray(provenance.tree.tree)) return edges;
  const tree = new Map();
  for (const entry of provenance.tree.tree) {
    if (!safe(entry.path) || tree.has(entry.path) || !/^[a-f0-9]{40}$/.test(entry.sha)) return edges;
    tree.set(entry.path, entry);
  }
  const sources = new Map();
  const duplicates = new Set();
  const omitted = new Set((snapshot.omitted_sources || []).map(item => item.path));
  // Even a missing candidate can make resolution ambiguous; absence of its text is not proof that
  // Vite chose the one candidate whose text happened to fit the source budget.
  const inventory = new Set([...tree].filter(([, entry]) => entry.type === 'blob').map(([name]) => name));
  for (const [id, source] of Object.entries(snapshot.sources)) {
    if (source.ref !== snapshot.head_sha || source.kind !== 'source' || !safe(source.path) || !JS.test(source.path) ||
      typeof source.content !== 'string' || source.content.length > 300000 || omitted.has(source.path)) continue;
    const blob = tree.get(source.path);
    if (blob?.type !== 'blob' || !['100644', '100755'].includes(blob.mode)) continue;
    const bytes = Buffer.from(source.content);
    if (createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== blob.sha) continue;
    const changed = snapshot.files.find(file => file.path === source.path);
    if (changed && changed.head_source !== id) {duplicates.add(source.path); continue;}
    if (sources.has(source.path)) duplicates.add(source.path);
    sources.set(source.path, source);
  }
  for (const name of duplicates) sources.delete(name);
  const programs = new Map([...sources].map(([name, source]) => [name, parse(source)]));
  for (const testPath of sources.keys()) {
    const cwd = provenance.working_directories?.[testPath];
    if (!isTestPath(testPath) || !directory(cwd) || !within(cwd, testPath) || !programs.get(testPath)) continue;
    const reached = new Set();
    for (const load of viteLoads(programs.get(testPath), cwd)) {
      const first = targetOf(`${load.root}/__vite_entry__`, load.specifier, load.root, sources, inventory);
      const queue = first ? [first] : [];
      while (queue.length) {
        const from = queue.shift();
        if (reached.has(from) || !programs.get(from) || isTestPath(from)) continue;
        reached.add(from);
        for (const specifier of runtimeImports(programs.get(from))) {
          const target = targetOf(from, specifier, load.root, sources, inventory);
          if (target) queue.push(target);
        }
      }
    }
    for (const target of reached) {
      edges.set(target, [...(edges.get(target) || []), testPath]);
    }
  }
  return edges;
}

module.exports = {viteTestLinks};
