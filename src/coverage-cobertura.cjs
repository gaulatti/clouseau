'use strict';
// A bounded Coverlet Cobertura subset, read as data. Only class-level lines count;
// method-level copies are parsed but never counted a second time.
const fs = require('node:fs');
const path = require('node:path');
const {fail, realPath, isInside, emptyCounts} = require('./coverage-util.cjs');
const {candidates} = require('./coverage-istanbul.cjs');
const {scopeFor} = require('./coverage-scope.cjs');

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_BRANCHES = 1000000;
const CHILDREN = {coverage: ['sources', 'packages'], sources: ['source'], source: [], packages: ['package'],
  package: ['classes'], classes: ['class'], class: ['methods', 'lines'], methods: ['method'], method: ['lines'],
  lines: ['line'], line: ['conditions'], conditions: ['condition'], condition: []};
const REPEATED = new Set(['source', 'package', 'class', 'method', 'line', 'condition']);
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
const decode = value => value.replace(/&(?:amp|lt|gt|quot|apos);|&/g, token =>
  token === '&' ? fail('Unsupported Cobertura XML entity') : ENTITIES[token.slice(1, -1)]);
const integer = value => typeof value === 'string' && /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) ?
  Number(value) : fail('Cobertura numbers must be nonnegative safe integers');

function attributes(text) {
  const found = Object.create(null);
  const pattern = /\s+([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  let position = 0;
  while (position < text.length) {
    pattern.lastIndex = position;
    const match = pattern.exec(text);
    if (!match) {
      if (/^\s*$/.test(text.slice(position))) break;
      fail('Malformed Cobertura XML attribute');
    }
    if (Object.hasOwn(found, match[1])) fail('Duplicate Cobertura XML attribute');
    found[match[1]] = decode(match[2] === undefined ? match[3] : match[2]);
    position = pattern.lastIndex;
  }
  return found;
}

function parse(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BYTES) fail('Expected Cobertura XML text of at most 16 MiB');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) fail('Cobertura DOCTYPE and ENTITY declarations are forbidden');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(text)) fail('Invalid Cobertura XML character');
  text = text.replace(/^\uFEFF?<\?xml version="1\.0"(?: encoding="[uU][tT][fF]-8")?\s*\?>/, '');
  const stack = [];
  let root;
  let position = 0;
  const tokens = /<!--[\s\S]*?-->|<[^>]*>|[^<]+/y;
  while (position < text.length) {
    tokens.lastIndex = position;
    const token = tokens.exec(text)?.[0];
    if (!token) fail('Malformed Cobertura XML');
    position = tokens.lastIndex;
    const parent = stack[stack.length - 1];
    if (token.startsWith('<!--')) {
      if (!token.endsWith('-->') || token.slice(4, -3).includes('--')) fail('Malformed Cobertura XML comment');
    } else if (!token.startsWith('<')) {
      if (token.includes(']]>')) fail('Malformed Cobertura XML text');
      if (parent?.name === 'source') parent.text += decode(token);
      else if (token.trim()) fail('Unexpected Cobertura XML text');
    } else if (token.startsWith('</')) {
      const end = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>$/.exec(token);
      if (!end || !parent || end[1] !== parent.name) fail('Unbalanced Cobertura XML tags');
      stack.pop();
    } else {
      const start = /^<([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*?)(\/?)>$/.exec(token);
      if (!start || !Object.hasOwn(CHILDREN, start[1])) fail('Unsupported Cobertura XML tag');
      const name = start[1];
      if (parent ? !CHILDREN[parent.name].includes(name) ||
          !REPEATED.has(name) && parent.children.some(child => child.name === name) : root || name !== 'coverage') {
        fail('Invalid Cobertura XML structure');
      }
      const node = {name, attrs: attributes(start[2]), children: [], text: ''};
      if (parent) parent.children.push(node);
      else root = node;
      if (!start[3]) stack.push(node);
    }
  }
  if (stack.length || !root) fail('Incomplete Cobertura XML');
  return root;
}

function child(node, name) {
  const found = node.children.find(item => item.name === name);
  if (!found) fail(`Missing Cobertura ${name}`);
  return found;
}

function branchCounts(attrs) {
  if (!/^(?:true|false)$/i.test(attrs.branch ?? 'False')) fail('Invalid Cobertura branch flag');
  if (!/^true$/i.test(attrs.branch)) {
    if (attrs['condition-coverage'] !== undefined) fail('Cobertura condition coverage requires a branch');
    return [0, 0];
  }
  const match = /^(\d+(?:\.\d+)?)% \((\d+)\/(\d+)\)$/.exec(attrs['condition-coverage']);
  if (!match || Number(match[1]) > 100) fail('Invalid Cobertura condition-coverage');
  const covered = integer(match[2]);
  const total = integer(match[3]);
  if (!total || total > 10000 || covered > total) fail('Invalid Cobertura branch counts (maximum 10000 per line)');
  return [total, covered];
}

function sourceFile(filename, bases, sources, root, cwd) {
  if (typeof filename !== 'string' || !filename || filename.includes('\\') ||
      filename.split('/').includes('..')) fail('Invalid or traversing Cobertura filename');
  const matches = new Set(bases.map(base => realPath(path.resolve(base, filename), cwd))
    .filter(file => isInside(file, root) && sources.has(file)));
  if (matches.size !== 1) fail(`Unexpected, escaped or ambiguous Cobertura source: ${filename}`);
  return [...matches][0];
}

function counters(text, sourceDirectory, cwd, detail, options = {}) {
  const report = parse(text);
  const root = realPath(sourceDirectory, cwd);
  const scope = scopeFor(options.suffixes === undefined ? ['.cs'] : options.suffixes, root, {dotnet: true});
  const found = candidates(root, scope);
  if (found.some(({file, symbolic}) => symbolic || !isInside(realPath(file, cwd), root))) fail('Symbolic or escaped Cobertura application source');
  const sources = new Set(found.map(({file}) => realPath(file, cwd)));
  if (!sources.size) fail('No application Cobertura sources found');
  for (const file of sources) {
    if (scope.ignorePattern.test(fs.readFileSync(file, 'utf8'))) fail(`Coverage ignore directives are not allowed: ${file}`);
  }
  const bases = child(report, 'sources').children.map(item => realPath(item.text.trim(), cwd));
  if (!bases.length) fail('Cobertura requires explicit source roots');
  const files = new Map();
  for (const pkg of child(report, 'packages').children) {
    for (const cls of child(pkg, 'classes').children) {
      const file = sourceFile(cls.attrs.filename, bases, sources, root, cwd);
      if (!files.has(file)) files.set(file, new Map());
      const lines = files.get(file);
      for (const {attrs} of child(cls, 'lines').children) {
        const number = integer(attrs.number);
        if (!number) fail('Cobertura source lines must be positive');
        const hits = integer(attrs.hits);
        const [total, covered] = branchCounts(attrs);
        const previous = lines.get(number) ?? {hits: 0, total: 0, covered: 0};
        // Aggregates do not identify outcomes: conservatively union by maxima,
        // never sum duplicate classes or infer complementary partial outcomes.
        lines.set(number, {hits: Math.max(hits, previous.hits), total: Math.max(total, previous.total),
          covered: Math.max(covered, previous.covered)});
      }
    }
  }
  const missing = [...sources].filter(file => !files.has(file) || !files.get(file).size);
  if (missing.length) fail('Missing application source coverage: ' + missing.sort().join(', '));
  const counts = emptyCounts();
  for (const [file, lines] of files) {
    const branches = [];
    for (const [number, line] of lines) {
      counts.lines[0]++;
      counts.lines[1] += Number(line.hits > 0);
      counts.branches[0] += line.total;
      counts.branches[1] += line.covered;
      if (counts.branches[0] > MAX_BRANCHES) fail('Cobertura exceeds 1000000 measured branches');
      if (detail) {
        for (let index = 0; index < line.total; index++) branches.push({from: number, to: number, covered: index < line.covered});
      }
    }
    if (detail) detail.set(file, {lines: new Map([...lines].map(([number, line]) => [number, line.hits > 0])), branches});
  }
  for (const [metric, [total, covered]] of Object.entries(counts)) {
    if (integer(report.attrs[metric + '-valid']) !== total || integer(report.attrs[metric + '-covered']) !== covered) {
      fail('Cobertura root totals do not match its records');
    }
  }
  return counts;
}

function readReport(filename) {
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size > MAX_BYTES) fail('Expected a regular Cobertura report of at most 16 MiB');
  return fs.readFileSync(filename, 'utf8');
}

module.exports = {counters, readReport};
