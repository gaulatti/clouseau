'use strict';
// Scripted git answers for unit tests that run on the in-memory git of test/fake-git.cjs. `answering(answer, run)` lets
// `answer(args, options)` (args after `-C directory`) answer a git call while `run` executes, deferring to the fake when it
// returns undefined. `artifactRemote()` answers the plumbing `clouseau publish` runs (hash-object, mktree, ls-remote, fetch,
// commit-tree, push, and rev-parse of a published commit's tree) from memory, so publishing starts no process and pushes
// nowhere. The real-git behavior is checked by the *.int.spec.cjs integration specs.
async function answering(answer, run) {
  const cp = require('node:child_process');
  const fake = cp.execFileSync;
  cp.execFileSync = (program, args, settings) => {
    const answered = program === 'git' ? answer(args.slice(2), settings || {}) : undefined;
    return answered === undefined ? fake(program, args, settings) : answered;
  };
  try {return await run();} finally {cp.execFileSync = fake;}
}
function artifactRemote() {
  const blobs = new Map(); const trees = new Map(); const commits = new Map(); const tags = new Map();
  const id = value => require('../src/acceptance.cjs').digest(String(value)).slice(0, 40);
  const answer = (args, {input}) => {
    const [command, ...rest] = args.filter((item, index) => item !== '-c' && args[index - 1] !== '-c');
    const published = rest.length && commits.has(String(rest.at(-1)).replace(/\^\{tree\}$/, '')) ? String(rest.at(-1)).replace(/\^\{tree\}$/, '') : null;
    if (command === 'hash-object') {const sha = id(input); blobs.set(sha, input); return `${sha}\n`;}
    if (command === 'mktree') {
      const sha = id(input);
      trees.set(sha, Object.fromEntries(input.trim().split('\n').map(line => [line.split('\t')[1], blobs.get(line.split('\t')[0].split(' ')[2])])));
      return `${sha}\n`;
    }
    if (command === 'ls-remote') return tags.has(rest.at(-1)) ? `${tags.get(rest.at(-1))}\t${rest.at(-1)}\n` : '';
    if (command === 'fetch') return '';
    if (command === 'commit-tree') {const sha = id(rest[0] + input); commits.set(sha, rest[0]); return `${sha}\n`;}
    if (command === 'push') {const [commit, tag] = rest.at(-1).split(':'); tags.set(tag, commit); return '';}
    if (command === 'rev-parse' && published) return `${commits.get(published)}\n`;
    return undefined;
  };
  return {answer, file: (commit, name) => String(trees.get(commits.get(commit))[name]), names: commit => Object.keys(trees.get(commits.get(commit)))};
}

module.exports = {answering, artifactRemote};
