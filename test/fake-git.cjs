'use strict';
// An in-memory stand-in for the few git commands that the coverage unit tests need, so that no unit test spawns a real
// git process. It models a linear history of snapshots of the working tree under `cwd`; it is installed over
// child_process.execFileSync for the duration of one test repository and refuses to spawn anything else.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const states = new Map();
const stateOf = cwd => {
  if (!states.has(cwd)) states.set(cwd, {index: new Map(), commits: [], branches: new Map()});
  return states.get(cwd);
};

function failure(message) {
  const error = new Error(message);
  error.stderr = message;
  return error;
}

// File name -> {link: target} | {text}, for the working tree below `root` (without .git).
function snapshot(root, relative = '', into = new Map()) {
  for (const entry of fs.readdirSync(path.join(root, relative), {withFileTypes: true})) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (name === '.git') continue;
    if (entry.isSymbolicLink()) into.set(name, {link: fs.readlinkSync(path.join(root, name))});
    else if (entry.isDirectory()) snapshot(root, name, into);
    else into.set(name, {text: fs.readFileSync(path.join(root, name), 'utf8')});
  }
  return into;
}

function resolve(state, ref) {
  const [, name, back] = /^(.+?)(?:~(\d+))?$/.exec(ref);
  let number;
  if (name === 'HEAD') number = state.commits.length - 1;
  else if (state.branches.has(name)) number = state.branches.get(name);
  else if (/^[0-9a-f]{40}$/.test(name)) number = parseInt(name.slice(0, 8), 16) - 1;
  else throw failure(`fatal: ambiguous argument '${ref}': unknown revision or path not in the working tree.`);
  number -= Number(back || 0);
  if (!(number >= 0 && number < state.commits.length)) throw failure(`fatal: bad revision '${ref}'`);
  return number;
}

const sha = number => (number + 1).toString(16).padStart(8, '0').padEnd(40, '0');

const linesOf = text => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

// Unified=0 hunks between two line arrays, from a longest-common-subsequence table.
function hunks(before, after) {
  const table = Array.from({length: before.length + 1}, () => new Array(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const result = [];
  let i = 0, j = 0, current = null;
  const close = () => {
    if (current) result.push(current);
    current = null;
  };
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      close(); i++; j++;
    } else {
      current ||= {oldStart: i, newStart: j, removed: [], added: []};
      if (j >= after.length || (i < before.length && table[i + 1][j] >= table[i][j + 1])) current.removed.push(before[i++]);
      else current.added.push(after[j++]);
    }
  }
  close();
  return result;
}

const range = (start, count) => (count === 1 ? `${start + 1}` : `${count ? start + 1 : start},${count}`);

function diff(from, to) {
  const out = [];
  for (const name of [...new Set([...from.keys(), ...to.keys()])].sort()) {
    const before = from.get(name), after = to.get(name);
    const oldText = before ? before.text ?? before.link : '', newText = after ? after.text ?? after.link : '';
    if (before && after && oldText === newText) continue;
    const tab = name.includes(' ') ? '\t' : '';
    out.push(`diff --git a/${name} b/${name}`, before ? `--- a/${name}${tab}` : '--- /dev/null', after ? `+++ b/${name}${tab}` : '+++ /dev/null');
    for (const hunk of hunks(linesOf(oldText), linesOf(newText))) {
      out.push(`@@ -${range(hunk.oldStart, hunk.removed.length)} +${range(hunk.newStart, hunk.added.length)} @@`,
        ...hunk.removed.map(line => `-${line}`), ...hunk.added.map(line => `+${line}`));
    }
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

function git(argv, cwd) {
  const state = stateOf(cwd);
  const args = argv.filter((item, index) => !(item === '-c' || argv[index - 1] === '-c'));
  const [command, ...rest] = args;
  const flags = rest.filter(item => item.startsWith('-'));
  switch (command) {
    case 'init': case 'config': return '';
    case 'add': state.index = snapshot(cwd); return '';
    case 'commit': {
      if (flags.some(flag => /^-[a-z]*a/.test(flag) && !flag.startsWith('--'))) {
        const now = snapshot(cwd);
        for (const name of [...state.index.keys()]) {
          if (now.has(name)) state.index.set(name, now.get(name)); else state.index.delete(name);
        }
      }
      state.commits.push(new Map(state.index));
      return '';
    }
    case 'branch': {
      const [name, from = 'HEAD'] = rest.filter(item => !item.startsWith('-'));
      state.branches.set(name, resolve(state, from));
      return '';
    }
    case 'rev-parse': return `${sha(resolve(state, rest.at(-1)))}\n`;
    case 'cat-file': {
      const spec = rest.at(-1), colon = spec.indexOf(':');
      const tree = state.commits[resolve(state, spec.slice(0, colon))];
      const names = spec.slice(colon + 1).split('/');
      for (let i = 1; i < names.length; i++) {
        if (tree.get(names.slice(0, i).join('/'))) throw failure('fatal: not a valid object name');
      }
      const entry = tree.get(names.join('/'));
      if (!entry) throw failure(`fatal: path '${names.join('/')}' does not exist`);
      return entry.text ?? entry.link;
    }
    case 'diff': {
      const [base, head] = rest.filter(item => item.includes('...'))[0].split('...');
      return diff(state.commits[resolve(state, base)], state.commits[resolve(state, head)]);
    }
    default: throw failure(`fake git: unsupported command ${command}`);
  }
}

// The execFileSync replacement: only `git` runs, and never as a process.
function execFileSync(file, argv, options = {}) {
  if (file !== 'git') throw failure(`fake git: refusing to spawn ${file}`);
  return git(argv, options.cwd);
}

const sh = (cwd, ...argv) => cp.execFileSync(argv[0], argv.slice(1), {cwd, encoding: 'utf8'});

// Installs the fake over child_process; the returned function restores what was there.
function install() {
  const original = cp.execFileSync;
  cp.execFileSync = execFileSync;
  return () => {cp.execFileSync = original;};
}

module.exports = {install, sh};
