'use strict';
// Preload for focused unit regressions. A unit may replace these functions with mocks,
// but any unmocked mutation or process launch fails, including errors caught by production code.
const fs = require('node:fs');
const cp = require('node:child_process');
const violations = [];
for (const [object, names] of [[fs, ['mkdtempSync', 'mkdtemp', 'writeFileSync', 'writeFile', 'mkdirSync', 'rmSync', 'unlinkSync', 'renameSync', 'openSync', 'createWriteStream']],
  [cp, ['spawnSync', 'spawn', 'execSync', 'exec', 'execFileSync', 'execFile', 'fork']]]) {
  for (const name of names) object[name] = () => {
    violations.push(name);
    throw new Error(`Unit I/O boundary: ${name}`);
  };
}
process.on('exit', () => {
  if (violations.length) {
    process.stderr.write(`Unmocked unit I/O: ${violations.join(', ')}\n`);
    process.exitCode = 1;
  }
});
