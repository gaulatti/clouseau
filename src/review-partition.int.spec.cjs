'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {SCHEME, DEFAULTS, PartitionRefusal, atomKey, pairName, pairKeys, parameters, cost, threshold, inflate, checkOwnership, partition, render, main} = require('./review-partition.cjs');

const file = (name, size = 1000, extra = {}) => ({path: name, base_size: 0, head_size: size, patch_chars: 0, ...extra});
const refusal = (code, run) => assert.throws(run, error => error instanceof PartitionRefusal && error.code === code && error.message.startsWith(`${code}: `));

// Small seeded generator so the property tests are reproducible.
function random(seed) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}
const shuffled = (items, next) => {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const pick = Math.floor(next() * (index + 1));
    [copy[index], copy[pick]] = [copy[pick], copy[index]];
  }
  return copy;
};
function randomTree(next) {
  const directories = ['a', 'a/b', 'src', 'src/x', 'zeta', 'docs', 'ünï'];
  const markers = ['', '', '.spec', '.test', '.stories'];
  const extensions = ['.ts', '.tsx', '.md', '.json', ''];
  const files = new Map();
  for (let count = Math.floor(next() * 60); count > 0; count--) {
    const name = `${directories[Math.floor(next() * directories.length)]}/f${Math.floor(next() * 12)}${markers[Math.floor(next() * 5)]}${extensions[Math.floor(next() * 5)]}`;
    files.set(name, {path: name, base_size: Math.floor(next() * 40000), head_size: Math.floor(next() * 40000),
      patch_chars: Math.floor(next() * 5000), ...(next() < 0.1 ? {previous: `old/${name}`} : {})});
  }
  return [...files.values()];
}

const table = JSON.parse(fs.readFileSync(path.join(__dirname, '../test/fixtures/alcantara-02618a9.json'), 'utf8'));
test('golden plans for the measured alcantara commit 02618a9: stored (compact) sizes give 4 units, full patches 5, at C=450K', () => {
  assert.equal(table.files.length, 85);
  assert.equal(table.files.reduce((sum, entry) => sum + entry.base_size + entry.head_size, 0), 2308455);
  // Stored size: a file added whole keeps only its patch header, the body lives once in head_source.
  const plan = partition(table.files);
  assert.deepEqual(plan.units.map(unit => [unit.id, unit.owned.length, unit.cost]),
    [['u0', 36, 447217], ['u1', 23, 443555], ['u2', 12, 449538], ['u3', 14, 192639]]);
  assert.equal(plan.plan_digest, 'ca864a11508a8edf338aa8ab9dfbf6ceec5ff2863c79ec837a8625293305f12e');
  assert.equal(plan.units.reduce((sum, unit) => sum + unit.owned.length, 0), 85);
  assert.ok(plan.units.every(unit => unit.cost <= DEFAULTS.unit_ceiling));
  assert.equal(checkOwnership(plan, table.files.map(entry => entry.path)), true);
  assert.equal(partition(shuffled(table.files, random(7))).plan_digest, plan.plan_digest);
  // Before compact storage every added file counted its full patch as well: the design's 5 units.
  const full = table.files.map(entry => ({...entry, patch_chars: entry.full_patch_chars ?? entry.patch_chars}));
  const old = partition(full);
  assert.deepEqual(old.units.map(unit => [unit.id, unit.owned.length, unit.cost]),
    [['u0', 28, 448747], ['u1', 14, 428356], ['u2', 15, 445158], ['u3', 8, 436455], ['u4', 20, 395638]]);
  assert.equal(old.plan_digest, '31fa553fed95a7765b37bb6cf1f0be93962814104c0646150988e4d4080ecf43');
  // Without the derived summary the 538K lockfile is a file over the bound; with C=300K the plan grows.
  const raw = table.files.map(({derived_size, ...entry}) => entry);
  const rawPlan = partition(raw);
  assert.ok(rawPlan.units.filter(unit => unit.parts?.['pnpm-lock.yaml']).length >= 2);
  assert.equal(checkOwnership(rawPlan, raw.map(entry => entry.path)), true);
  assert.equal(partition(table.files, {unit_ceiling: 300000}).units.length, 6);
  assert.ok(partition(table.files, {unit_ceiling: 150000}).units.length > 6);
});

test('the dry run prints the plan, the refusal, and rejects bad arguments', () => {
  const run = (argv, files) => {
    let text = '';
    const code = main(argv, {readFile: name => { assert.equal(name, 'table.json'); return JSON.stringify({files}); }, stdout: {write: chunk => { text += chunk; }}});
    return {code, text};
  };
  const ok = run(['table.json'], table.files);
  assert.equal(ok.code, 0);
  assert.ok(ok.text.startsWith(`${SCHEME} ca864a11`));
  assert.match(ok.text, /^4 units, 85 files, ceiling 450000$/m);
  assert.match(ok.text, /^u3 {2}cost 192639 {2}14 files$/m);
  assert.equal(run(['table.json', '--ceiling', '300000'], table.files).text.split('\n')[1], '6 units, 85 files, ceiling 300000');
  const refused = run(['table.json'], [{path: 'logo.png', base_size: 0, head_size: 10, patch_chars: 0, binary: true}]);
  assert.equal(refused.code, 2);
  assert.match(refused.text, /^refused unpartitionable_binary: binary change logo.png\n$/);
  assert.match(run(['table.json'], [{path: 'big.json', base_size: 0, head_size: 5000000, patch_chars: 100}]).text, /\(segment 1 of 12\)/);
  assert.throws(() => run(['table.json', '--bogus', '1'], []), /unknown option --bogus/);
  assert.throws(() => run([], []), /usage: partition-plan/);
  assert.throws(() => run(['table.json', '--ceiling', '0'], []), /invalid partition parameter/);
});
