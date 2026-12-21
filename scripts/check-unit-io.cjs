#!/usr/bin/env node
'use strict';

// Static check for the CI unit gate (src/*.test.cjs). Lists every unit-named test under src/ that requires a filesystem,
// child_process or network module, or calls fetch(). Exit 0 only when none does. It is a plain script, not a unit test: it
// reads the checkout itself, so it is not in the unit gate. Usage: node scripts/check-unit-io.cjs [ROOT]

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.argv[2] ?? path.join(__dirname, '..'));
const SOURCE = /require\(\s*['"](?:node:)?(?:fs|fs\/promises|child_process|net|http|https|dns|tls)['"]\s*\)|\bfetch\s*\(/;

const offenders = fs.readdirSync(path.join(root, 'src'))
  .filter(name => name.endsWith('.test.cjs'))
  .sort()
  .filter(name => SOURCE.test(fs.readFileSync(path.join(root, 'src', name), 'utf8')));

for (const name of offenders) process.stdout.write(`src/${name}\n`);
process.stdout.write(`${offenders.length} unit-named file(s) under src/ make filesystem, child_process or network calls\n`);
process.exitCode = offenders.length === 0 ? 0 : 1;
