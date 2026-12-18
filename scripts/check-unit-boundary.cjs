'use strict';

const path = require('node:path');
const {parse} = require('../vendor/babel-parser/index.cjs');

// Check unit entry points and their test helpers, not production module imports.
// Production code may declare IO dependencies; units must replace them at call sites.
function checkUnitBoundary(entries, {readFile, root}) {
  const seen = new Set(), violations = [];
  function visit(filename) {
    filename = path.resolve(filename);
    if (seen.has(filename)) return;
    seen.add(filename);
    const source = readFile(filename);
    const imports = [];
    function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'ImportDeclaration') imports.push(node.source.value);
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require' &&
          node.arguments[0]?.type === 'StringLiteral') imports.push(node.arguments[0].value);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') walk(value);
      }
    }
    walk(parse(source, {sourceType: 'unambiguous'}));
    for (const name of imports) {
      if (/^(?:node:)?(?:fs(?:\/promises)?|child_process|net|http|https)$/.test(name)) {
        violations.push(`${path.relative(root, filename)} imports ${name}; use an integration spec for real IO fixtures`);
      } else if (name.startsWith('.')) {
        const dependency = path.resolve(path.dirname(filename), name);
        if (dependency.startsWith(path.join(root, 'test') + path.sep) && /\.(?:cjs|mjs)$/.test(dependency)) visit(dependency);
      }
    }
  }
  entries.forEach(visit);
  return violations;
}

function main({fs, root, report}) {
  const entries = ['src', '.github/tests'].flatMap(directory => fs.readdirSync(path.join(root, directory))
    .filter(name => /\.test\.(?:cjs|mjs)$/.test(name)).map(name => path.join(root, directory, name)));
  const violations = checkUnitBoundary(entries, {root, readFile: filename => fs.readFileSync(filename, 'utf8')});
  if (violations.length) report(violations.join('\n'));
  return violations.length ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = main({fs: require('node:fs'), root: path.resolve(__dirname, '..'), report: console.error});
}

module.exports = {checkUnitBoundary, main};
