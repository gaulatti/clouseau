'use strict';
// An in-memory stand-in for the few git commands the unit tests of the coverage modules need, so that those tests start no
// process and read no real repository. Commits are snapshots of the files in a (real, temporary) working directory; refs,
// the index and diffs live in memory. The real-git behavior these commands stand for is checked by the integration specs.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const stringify = value => String(value);
function fail(message, status = 128) {throw Object.assign(new Error(message), {status, stderr: message});}

function snapshot(root, directory = root, files = new Map()) {
  for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
    const filename = path.join(directory, entry.name), name = path.relative(root, filename).split(path.sep).join('/');
    if (name === '.git') continue;
    if (entry.isSymbolicLink()) files.set(name, {link: fs.readlinkSync(filename)});
    else if (entry.isDirectory()) snapshot(root, filename, files);
    else files.set(name, {text: fs.readFileSync(filename, 'utf8')});
  }
  return files;
}
const content = entry => entry.link ?? entry.text;

// Line diff by longest common subsequence, as hunks of the unified=0 format.
function hunks(oldLines, newLines) {
  const table = Array.from({length: oldLines.length + 1}, () => new Array(newLines.length + 1).fill(0));
  for (let i = oldLines.length - 1; i >= 0; i--) for (let j = newLines.length - 1; j >= 0; j--) {
    table[i][j] = oldLines[i] === newLines[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const out = [];
  let i = 0, j = 0, current = null;
  const flush = () => {if (current) out.push(current); current = null;};
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {flush(); i++; j++; continue;}
    current ??= {oldStart: i, newStart: j, removed: [], added: []};
    if (j < newLines.length && (i === oldLines.length || table[i][j + 1] > table[i + 1][j])) current.added.push(newLines[j++]);
    else current.removed.push(oldLines[i++]);
  }
  flush();
  return out;
}
const range = (start, count) => count === 1 ? String(start + 1) : `${count ? start + 1 : start},${count}`;
const split = text => text === '' ? [] : text.replace(/\n$/, '').split('\n');

function diff(from, to, prefix) {
  const names = [...new Set([...from.keys(), ...to.keys()])].filter(name => name.startsWith(prefix)).sort();
  const rows = [];
  for (const name of names) {
    const before = from.get(name), after = to.get(name);
    if (before && after && content(before) === content(after)) continue;
    const shown = name.slice(prefix.length) + (name.includes(' ') ? '\t' : '');
    rows.push(`diff --git a/${name} b/${name}`, before ? `--- a/${shown}` : '--- /dev/null', after ? `+++ b/${shown}` : '+++ /dev/null');
    for (const hunk of hunks(split(before ? content(before) : ''), split(after ? content(after) : ''))) {
      rows.push(`@@ -${range(hunk.oldStart, hunk.removed.length)} +${range(hunk.newStart, hunk.added.length)} @@`,
        ...hunk.removed.map(line => `-${line}`), ...hunk.added.map(line => `+${line}`));
    }
  }
  return rows.length ? rows.join('\n') + '\n' : '';
}

const repositories = new Map();
const find = cwd => {
  const key = [...repositories.keys()].filter(root => cwd === root || cwd.startsWith(root + path.sep)).sort((a, b) => b.length - a.length)[0];
  return key ? {root: key, repository: repositories.get(key)} : fail('fatal: not a git repository');
};
const id = number => number.toString(16).padStart(40, '0');

function resolve(repository, revision) {
  const head = repository.commits.length - 1;
  let match;
  if (/^[0-9a-f]{40}$/.test(revision)) {const found = repository.commits.findIndex(commit => commit.id === revision); if (found >= 0) return found;}
  else if (revision === 'HEAD') return head;
  else if ((match = /^HEAD~(\d+)$/.exec(revision)) && head - Number(match[1]) >= 0) return head - Number(match[1]);
  else if (Object.hasOwn(repository.refs, revision)) return repository.refs[revision];
  return fail(`fatal: bad revision '${revision}'`);
}

const blobId = entry => require('node:crypto').createHash('sha1').update(content(entry)).digest('hex');
const ignored = (root, name) => {
  const file = path.join(root, '.gitignore');
  const patterns = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  return name === '.gitignore' ? false : patterns.some(pattern => name === pattern || name.startsWith(pattern.replace(/\/$/, '') + '/'));
};
const visible = (root, files) => new Map([...files].filter(([name]) => !ignored(root, name)));
const same = (a, b) => (!a && !b) || (a && b && content(a) === content(b));

// `git diff --name-status -z --find-renames`: exact-content renames are R100, others are added or deleted.
function nameStatus(from, to) {
  const rows = [];
  const added = [...to.keys()].filter(name => !from.has(name)).sort(), deleted = [...from.keys()].filter(name => !to.has(name)).sort();
  const renamed = new Map();
  for (const name of added) {
    const match = deleted.find(old => !renamed.has(old) && content(from.get(old)) === content(to.get(name)));
    if (match) renamed.set(match, name);
  }
  const paired = new Set(renamed.values());
  for (const name of [...new Set([...from.keys(), ...to.keys()])].sort()) {
    if (renamed.has(name)) rows.push('R100', name, renamed.get(name));
    else if (paired.has(name)) continue;
    else if (!from.has(name)) rows.push('A', name);
    else if (!to.has(name)) rows.push('D', name);
    else if (!same(from.get(name), to.get(name))) rows.push('M', name);
  }
  return rows.length ? rows.join('\0') + '\0' : '';
}

function git(args, options = {}) {
  const rest = [...args];
  let cwd = path.resolve(options.cwd || process.cwd());
  for (;;) {
    if (rest[0] === '-c') rest.splice(0, 2);
    else if (rest[0] === '-C') {cwd = path.resolve(cwd, rest[1]); rest.splice(0, 2);} else break;
  }
  const command = rest.shift();
  if (command === 'init') {
    const at = rest.indexOf('-b');
    repositories.set(cwd, {commits: [], refs: {}, index: new Map(), remotes: {}, objects: {}, branch: at >= 0 ? rest[at + 1] : 'master'});
    // The metadata directory exists, as with real git; its contents are never part of a snapshot.
    fs.mkdirSync(path.join(cwd, '.git'), {recursive: true});
    return '';
  }
  const {root, repository} = find(cwd);
  const separator = rest.indexOf('--'), paths = separator >= 0 ? rest.slice(separator + 1) : [], words = separator >= 0 ? rest.slice(0, separator) : rest;
  const flags = words.filter(item => item.startsWith('-') && !item.startsWith('--unified')), operands = words.filter(item => !item.startsWith('-'));
  switch (command) {
    case 'config': return '';
    case 'add': {
      const now = visible(root, snapshot(root)), prefix = path.relative(root, cwd).split(path.sep).filter(Boolean).join('/');
      const paths = (flags.includes('-A') || !operands.length ? ['.'] : operands).map(item => path.posix.normalize([prefix, item].filter(Boolean).join('/'))).map(item => item === '.' ? '' : item);
      for (const name of new Set([...now.keys(), ...repository.index.keys()])) {
        if (!paths.some(item => item === '' || name === item || name.startsWith(item + '/'))) continue;
        if (now.has(name)) repository.index.set(name, now.get(name)); else repository.index.delete(name);
      }
      return '';
    }
    case 'update-index': {
      const [, spec] = rest.slice(rest.indexOf('--cacheinfo'));
      const [, sha, name] = spec.split(',');
      repository.index.set(name, {link: sha});
      return '';
    }
    case 'update-ref': repository.refs[operands[0].replace(/^refs\/(heads|remotes)\//, '')] = resolve(repository, operands[1]); return '';
    case 'remote': {
      const [action, name, url] = operands;
      if (action === 'add' || action === 'set-url') repository.remotes[name] = url;
      else if (action === 'get-url') return Object.hasOwn(repository.remotes, name) ? repository.remotes[name] + '\n' : fail(`error: No such remote '${name}'`);
      return '';
    }
    case 'mv': {
      const [from, to] = operands;
      fs.mkdirSync(path.dirname(path.join(cwd, to)), {recursive: true}); fs.renameSync(path.join(cwd, from), path.join(cwd, to));
      const key = path.relative(root, path.join(cwd, from)).split(path.sep).join('/'), target = path.relative(root, path.join(cwd, to)).split(path.sep).join('/');
      repository.index.set(target, repository.index.get(key)); repository.index.delete(key);
      return '';
    }
    case 'rm': {
      for (const item of operands) {
        fs.rmSync(path.join(cwd, item), {force: true});
        repository.index.delete(path.relative(root, path.join(cwd, item)).split(path.sep).join('/'));
      }
      return '';
    }
    case 'status': {
      const head = repository.commits.length ? repository.commits.at(-1).files : new Map(), now = visible(root, snapshot(root));
      const rows = [], untracked = new Set();
      for (const name of [...new Set([...head.keys(), ...repository.index.keys(), ...now.keys()])].sort()) {
        const indexed = repository.index.get(name), committed = head.get(name), present = now.get(name);
        if (!indexed && !committed) {
          const first = name.split('/')[0];
          const entry = name.includes('/') && ![...repository.index.keys(), ...head.keys()].some(known => known.startsWith(first + '/')) && !flags.includes('--untracked-files=all') ? first + '/' : name;
          if (!untracked.has(entry)) {untracked.add(entry); rows.push(`?? ${entry}`);}
          continue;
        }
        const x = !committed ? 'A' : !indexed ? 'D' : same(committed, indexed) ? ' ' : 'M';
        const y = !indexed ? ' ' : !present ? 'D' : same(indexed, present) ? ' ' : 'M';
        if (x !== ' ' || y !== ' ') rows.push(`${x}${y} ${name}`);
      }
      return rows.map(row => row + '\n').join('');
    }
    case 'log': return repository.commits.at(-1).message + '\n';
    case 'ls-tree': {
      // Real `git ls-tree` output: `<mode> <type> <object>[ <size>]\t<path>`, or the path alone with --name-only, each ended by
      // a newline (NUL with -z). -r lists every file of the revision; otherwise only the named paths at it.
      const revision = operands[0];
      const exact = /^[0-9a-f]{40}$/.test(revision) && repository.commits.find(commit => commit.id.slice(1) === revision.slice(1));
      const files = (exact || repository.commits[resolve(repository, revision.replace(/\^\{(commit|tree)\}$/, ''))]).files;
      const end = flags.includes('-z') ? '\0' : '\n';
      const row = (name, entry) => flags.includes('--name-only') ? name :
        `${entry.link ? '160000 commit' : '100644 blob'} ${blobId(entry)}${flags.includes('-l') ? ` ${String(Buffer.byteLength(content(entry))).padStart(7)}` : ''}\t${name}`;
      const wanted = paths.length ? paths : operands.slice(1);
      const names = flags.includes('-r') ? [...files.keys()].filter(name => !wanted.length || wanted.some(item => name === item || name.startsWith(item + '/'))).sort() :
        wanted.filter(name => files.has(name));
      return names.map(name => row(name, files.get(name)) + end).join('');
    }
    case 'show': {
      const [revision, ...file] = operands[0].split(':');
      const entry = repository.commits[resolve(repository, revision)].files.get(file.join(':'));
      if (!entry) fail(`fatal: path '${file.join(':')}' does not exist in '${revision}'`);
      return options.encoding ? content(entry) : Buffer.from(content(entry));
    }
    case 'commit': {
      if (flags.some(flag => /^-[a-z]*a/.test(flag))) {
        const now = snapshot(root);
        for (const name of [...repository.index.keys()]) if (now.has(name)) repository.index.set(name, now.get(name)); else repository.index.delete(name);
      }
      const at = rest.findIndex(item => /^-[a-z]*m$/.test(item));
      repository.commits.push({id: id(repository.commits.length + 1), files: new Map(repository.index), message: at >= 0 ? rest[at + 1] : ''});
      return '';
    }
    case 'branch': {
      const [name, revision = 'HEAD'] = operands;
      if (Object.hasOwn(repository.refs, name) && !flags.includes('-f')) fail(`fatal: a branch named '${name}' already exists`);
      repository.refs[name] = resolve(repository, revision);
      return '';
    }
    case 'rev-parse': {
      if (operands.at(-1)?.includes(':')) {
        const [revision, ...file] = operands.at(-1).split(':');
        const files = repository.commits[resolve(repository, revision)].files, name = file.join(':');
        const entry = files.get(name);
        if (entry) {const sha = blobId(entry); repository.objects[sha] = entry; return sha + '\n';}
        if ([...files.keys()].some(known => known.startsWith(name + '/'))) {repository.objects['d' + blobId({text: name}).slice(1)] = null; return 'd' + blobId({text: name}).slice(1) + '\n';}
        fail(`fatal: path '${name}' does not exist`, 1);
      }
      if (flags.includes('--abbrev-ref')) return repository.branch + '\n';
      const tree = operands.at(-1).endsWith('^{tree}');
      const found = repository.commits[resolve(repository, operands.at(-1).replace(/\^\{(commit|tree)\}$/, ''))].id;
      return (tree ? 'f' + found.slice(1) : found) + '\n';
    }
    case 'cat-file': {
      if (flags.includes('-t') || flags.includes('-s')) {
        const object = repository.objects[operands[0]];
        if (flags.includes('-t')) return (object === null ? 'tree' : 'blob') + '\n';
        return Buffer.byteLength(content(object)) + '\n';
      }
      const [revision, ...file] = operands[1].split(':');
      const entry = repository.commits[resolve(repository, revision)].files.get(file.join(':'));
      return entry ? content(entry) : fail(`fatal: path '${file.join(':')}' does not exist`);
    }
    case 'diff': {
      if (flags.includes('--name-status')) {
        const [base, head] = operands;
        return nameStatus(repository.commits[resolve(repository, base)].files, repository.commits[resolve(repository, head)].files);
      }
      if (operands.length === 2) {
        const before = repository.commits[resolve(repository, operands[0])].files, after = repository.commits[resolve(repository, operands[1])].files;
        return [...new Set([...before.keys(), ...after.keys()])].sort().filter(name => !paths.length || paths.some(item => name === item || name.startsWith(item + '/')))
          .filter(name => !same(before.get(name), after.get(name)))
          .map(name => unifiedDiff(before.has(name) ? content(before.get(name)) : null, after.has(name) ? content(after.get(name)) : null, name)).join('');
      }
      const [base, head] = operands[0].split('...');
      const from = resolve(repository, base), to = resolve(repository, head);
      const prefix = path.relative(root, cwd).split(path.sep).filter(Boolean).join('/');
      // History here is linear, so the merge base of two revisions is the earlier one.
      return diff(repository.commits[Math.min(from, to)].files, repository.commits[to].files, prefix ? prefix + '/' : '');
    }
    default: return fail(`fake git does not implement ${stringify(command)}`);
  }
}

// While `run` executes, child_process.execFileSync answers `git` from memory; anything else is a test error.
function withFakeGit(run) {
  const original = cp.execFileSync;
  cp.execFileSync = (program, args, options) => {
    if (program !== 'git') throw new Error(`unexpected process: ${program}`);
    return git(args, options);
  };
  const restore = () => {cp.execFileSync = original; repositories.clear();};
  let result;
  try {result = run();} catch (error) {restore(); throw error;}
  if (result && typeof result.then === 'function') return result.finally(restore);
  restore();
  return result;
}
const sh = (cwd, program, ...args) => {
  if (program !== 'git') throw new Error(`unexpected process: ${program}`);
  return git(args, {cwd});
};


// The text `git diff` prints for one file whose content changes from `base` to `head` (null: absent), with three lines of context.
function unifiedDiff(base, head, name = 'a.txt') {
  const parse = text => {
    if (text === null || text === '') return [];
    const rows = text.split('\n');
    const last = rows.pop();
    return [...rows.map(row => ({row, open: false})), ...(last === '' ? [] : [{row: last, open: true}])];
  };
  const key = line => line.row + (line.open ? '\0' : '');
  const a = parse(base), b = parse(head);
  if (base === head) return '';
  const table = Array.from({length: a.length + 1}, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i][j] = key(a[i]) === key(b[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const ops = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && key(a[i]) === key(b[j])) ops.push({kind: ' ', line: a[i++], old: i, now: ++j});
    else if (j < b.length && (i === a.length || table[i][j + 1] > table[i + 1][j])) ops.push({kind: '+', line: b[j++], old: i, now: j});
    else ops.push({kind: '-', line: a[i++], old: i, now: j});
  }
  const changes = ops.map((op, index) => op.kind === ' ' ? -1 : index).filter(index => index >= 0);
  const groups = [];
  for (const index of changes) {
    const group = groups.at(-1);
    if (group && index - group.end <= 7) group.end = index; else groups.push({start: index, end: index});
  }
  const rows = [`diff --git a/${name} b/${name}`];
  if (base === null) rows.push('new file mode 100644', 'index 0000000..1111111');
  else if (head === null) rows.push('deleted file mode 100644', 'index 1111111..0000000');
  else rows.push('index 1111111..2222222 100644');
  rows.push(base === null ? '--- /dev/null' : `--- a/${name}`, head === null ? '+++ /dev/null' : `+++ b/${name}`);
  for (const group of groups) {
    const slice = ops.slice(Math.max(0, group.start - 3), Math.min(ops.length, group.end + 4));
    const removed = slice.filter(op => op.kind !== '+').length, added = slice.filter(op => op.kind !== '-').length;
    const first = slice[0];
    const oldStart = removed ? slice.find(op => op.kind !== '+').old : first.old;
    const newStart = added ? slice.find(op => op.kind !== '-').now : first.now;
    const show = (start, count) => count === 1 ? String(start) : `${start},${count}`;
    rows.push(`@@ -${show(oldStart, removed)} +${show(newStart, added)} @@`);
    for (const op of slice) {
      rows.push(op.kind + op.line.row);
      if (op.line.open) rows.push('\\ No newline at end of file');
    }
  }
  return rows.join('\n') + '\n';
}

module.exports = {withFakeGit, sh, unifiedDiff};
