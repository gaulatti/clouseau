'use strict';
// Mocked unit tests for the compatibility maintainer tool (check, verify, declare, fold, bump) and the declaration rules it
// applies. Every filesystem call they make is served from an in-memory tree installed with node:test mock.method, so nothing
// touches the disk and no git runs. The filesystem- and git-backed counterpart is review-compatibility-cli.int.spec.cjs,
// which no CI unit-test command runs.
const {test, mock, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const semantics = require('./review-semantics.cjs');
const cli = require('./review-compatibility-cli.cjs');

afterEach(() => mock.restoreAll());

const ROOT = path.resolve('/virtual/checkout');
const H = char => char.repeat(64);
const PROTECTED = Object.freeze({GITHUB_REPOSITORY: 'gaulatti/clouseau', GITHUB_REF: 'refs/heads/main'});
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const edit = (relative, text) => fs.writeFileSync(path.join(ROOT, relative), text);
const enoent = (operation, file) => Object.assign(new Error(`ENOENT: no such file or directory, ${operation} '${file}'`), {code: 'ENOENT'});

// The in-memory tree. Keys of `files` are relative to ROOT; every directory above a file, and the review-semantics roots,
// exist as directories. Installs the fs answers the tool uses; later writes and removals change the same tree.
function install(files) {
  const nodes = new Map();
  const ensure = directory => {
    if (nodes.has(directory)) return;
    if (directory !== ROOT) ensure(path.dirname(directory));
    nodes.set(directory, {dir: true});
  };
  const put = (relative, node) => {
    const filename = path.join(ROOT, relative);
    ensure(path.dirname(filename));
    nodes.set(filename, node);
  };
  ensure(ROOT);
  for (const directory of ['src', 'policy', 'bin', 'skills', 'scripts']) put(directory, {dir: true});
  for (const [relative, text] of Object.entries(files)) put(relative, {text});
  mock.method(fs, 'existsSync', name => nodes.has(name));
  mock.method(fs, 'lstatSync', name => {
    const node = nodes.get(name);
    if (!node) throw enoent('lstat', name);
    return {isSymbolicLink: () => false, isDirectory: () => node.dir === true, isFile: () => node.dir !== true, mode: node.mode ?? 0o100644};
  });
  mock.method(fs, 'readdirSync', name => {
    if (nodes.get(name)?.dir !== true) throw enoent('scandir', name);
    return [...nodes.keys()].filter(key => path.dirname(key) === name).map(key => path.basename(key));
  });
  mock.method(fs, 'readFileSync', (name, encoding) => {
    const node = nodes.get(name);
    if (!node || node.dir) throw enoent('open', name);
    return encoding ? node.text : Buffer.from(node.text);
  });
  mock.method(fs, 'mkdirSync', name => ensure(name));
  mock.method(fs, 'writeFileSync', (name, text) => {
    ensure(path.dirname(name));
    nodes.set(name, {text});
  });
  mock.method(fs, 'rmSync', (name, options) => {
    if (!nodes.has(name)) {
      if (options?.force) return;
      throw enoent('rm', name);
    }
    nodes.delete(name);
  });
}

// A tree folded for exactly its semantic files, with one earlier compatible semantics (H('1')).
function folded(extra = {}) {
  install({'action.yml': 'name: Fictional fixture\n', 'src/a.cjs': 'module.exports = "a";\n', 'src/b.cjs': 'module.exports = "b";\n', ...extra});
  const list = semantics.entries(ROOT);
  fs.writeFileSync(path.join(ROOT, cli.MANIFEST), cli.renderManifest(list));
  fs.writeFileSync(path.join(ROOT, semantics.STATEMENT), semantics.render({version: 1, current: semantics.digestOf(list), compatible: [H('1')]}));
  return semantics.digestOf(list);
}

// Runs the tool on ROOT and returns its exit code and everything it printed.
function run(args, env = {}) {
  const lines = [];
  const code = cli.main(args, {root: ROOT, out: text => lines.push(text), env});
  return {code, text: lines.join('')};
}

const declarationName = (decision, changes) => `${cli.declarationId(decision, changes)}.json`;
const declarationsOnDisk = () => fs.readdirSync(path.join(ROOT, cli.DECLARATIONS));

test('check passes on a folded tree with nothing changed and prints the statement it is current for', () => {
  const current = folded();
  assert.deepEqual(run(['check']), {code: 0, text: `Compatibility statement is current for review semantics ${current}\n`});
});

test('check fails on an undeclared semantic change and names both ways to declare it', () => {
  folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  const result = run(['check']);
  assert.equal(result.code, 1);
  assert.match(result.text, /^Undeclared review-semantics change: src\/a\.cjs\. Run scripts\/review-compatibility declare --compatible /);
  assert.match(result.text, /declare --incompatible \(receipts issued earlier must be reviewed again\)\.\n$/);
});

test('declare records the change, after which verify accepts the pending change and check still refuses it', () => {
  folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  const declared = run(['declare', '--compatible']);
  assert.equal(declared.code, 0);
  assert.match(declared.text, /^Declared 1 file\(s\) compatible in compat\/declarations\/[a-f0-9]{64}\.json\n$/);
  assert.equal(declarationsOnDisk().length, 1);
  assert.deepEqual(run(['verify']).code, 0);
  assert.equal(run(['verify']).text, '1 semantic file(s) changed and declared; the protected fold has not recorded them yet\n');
  assert.equal(run(['check']).code, 1);
});

test('declare says there is nothing to declare when every change is already declared or there is none', () => {
  folded();
  assert.deepEqual(run(['declare', '--compatible']), {code: 0, text: 'Nothing to declare: every changed semantic file is already declared\n'});
  edit('src/a.cjs', 'module.exports = "changed";\n');
  run(['declare', '--compatible']);
  assert.deepEqual(run(['declare', '--compatible']), {code: 0, text: 'Nothing to declare: every changed semantic file is already declared\n'});
});

test('declare refuses to write while the tree has a problem, and check reports that same problem', () => {
  folded();
  edit('compat/manifest.json', 'not json');
  edit('src/a.cjs', 'module.exports = "changed";\n');
  assert.deepEqual(run(['declare', '--compatible']), {code: 1, text: 'Compatibility manifest is not JSON\n'});
  assert.deepEqual(run(['check']), {code: 1, text: 'Compatibility manifest is not JSON\n'});
  assert.equal(fs.existsSync(path.join(ROOT, cli.DECLARATIONS)), false);
});

test('check reports a manifest that does not describe the statement it is paired with', () => {
  folded();
  edit('compat/manifest.json', cli.renderManifest([['src/a.cjs', 0, H('f')]]));
  const result = run(['check']);
  assert.equal(result.code, 1);
  assert.match(result.text, /compat\/manifest\.json does not describe the semantics [a-f0-9]{64} that policy\/review-compatibility\.json names; only the protected fold \(or bump\) writes them together, so restore both from main\n/);
});

test('a manifest that is not exactly the documented shape is malformed, and check reports it as a problem', () => {
  const malformed = [
    '{"version":1}',
    '{"version":1,"entries":[["src/a.cjs",0,"not-a-digest"]]}',
    JSON.stringify({version: 1, entries: [['src/a.cjs', 0, H('a')], ['src/a.cjs', 0, H('a')]]}),
  ];
  for (const text of malformed) {
    mock.restoreAll();
    folded();
    edit('compat/manifest.json', text);
    assert.deepEqual(run(['check']), {code: 1, text: 'Compatibility manifest is malformed\n'}, text);
  }
});

test('a declaration file that is not a declaration, or is not named by its own content, is a problem', () => {
  folded();
  edit('compat/declarations/notes.txt', 'hello');
  edit(`compat/declarations/${H('b')}.json`, 'not json');
  edit(`compat/declarations/${H('c')}.json`, '{}');
  edit(`compat/declarations/${H('d')}.json`, cli.renderDeclaration('compatible', [{path: 'src/a.cjs', mode: 0, sha256: H('e')}]));
  const result = run(['check']);
  assert.equal(result.code, 1);
  assert.match(result.text, /compat\/declarations\/notes\.txt is not a declaration/);
  assert.match(result.text, new RegExp(`compat/declarations/${H('b')}\\.json is not JSON`));
  assert.match(result.text, new RegExp(`compat/declarations/${H('c')}\\.json is malformed`));
  assert.match(result.text, new RegExp(`compat/declarations/${H('d')}\\.json is not named by the digest of its own content`));
});

test('a declaration that pins content the tree no longer has is stale, and check asks for it to be declared again', () => {
  folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  run(['declare', '--compatible']);
  edit('src/a.cjs', 'module.exports = "changed again";\n');
  const result = run(['check']);
  assert.equal(result.code, 1);
  assert.match(result.text, /declares src\/a\.cjs with different content than this tree has; delete it and declare again/);
});

test('a declaration for a file that has since changed back is reported as having nothing to declare', () => {
  folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  run(['declare', '--compatible']);
  edit('src/a.cjs', 'module.exports = "a";\n');
  const result = run(['check']);
  assert.equal(result.code, 1);
  assert.match(result.text, /declares src\/a\.cjs, which has not changed since the last fold/);
});

test('a file declared by two declarations is a problem', () => {
  folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  run(['declare', '--compatible']);
  const changes = [{path: 'src/a.cjs', mode: 0, sha256: sha('module.exports = "changed";\n')}];
  edit(`compat/declarations/${declarationName('incompatible', changes)}`, cli.renderDeclaration('incompatible', changes));
  const result = run(['check']);
  assert.equal(result.code, 1);
  assert.match(result.text, /src\/a\.cjs is declared by both .* and [a-f0-9]{64}\.json/);
});

test('declaring a deleted file records it with mode 0 and no digest, and a fold consumes it as incompatible', () => {
  const current = folded();
  fs.rmSync(path.join(ROOT, 'src/b.cjs'));
  assert.equal(run(['declare', '--incompatible']).code, 0);
  const [name] = declarationsOnDisk();
  const declaration = JSON.parse(read(`compat/declarations/${name}`));
  assert.deepEqual(declaration.changes, [{path: 'src/b.cjs', mode: 0, sha256: null}]);
  assert.equal(declaration.decision, 'incompatible');
  const folding = run(['fold'], PROTECTED);
  assert.equal(folding.code, 0);
  assert.match(folding.text, /^Folded 1 semantic file\(s\) incompatible; review semantics [a-f0-9]{64}, 0 earlier semantics accepted\n$/);
  assert.deepEqual(declarationsOnDisk(), []);
  assert.deepEqual(JSON.parse(read(semantics.STATEMENT)).compatible, []);
  assert.notEqual(JSON.parse(read(semantics.STATEMENT)).current, current);
  assert.equal(run(['check'], PROTECTED).code, 0);
});

test('fold refuses every ref but protected main and folds nothing', () => {
  folded();
  assert.deepEqual(run(['fold'], {}), {code: 1, text: 'The fold runs only on protected gaulatti/clouseau refs/heads/main\n'});
  assert.deepEqual(run(['fold'], {GITHUB_REPOSITORY: 'gaulatti/clouseau', GITHUB_REF: 'refs/heads/feature'}),
    {code: 1, text: 'The fold runs only on protected gaulatti/clouseau refs/heads/main\n'});
});

test('fold with a problem folds nothing and says so', () => {
  folded();
  edit('compat/manifest.json', 'not json');
  assert.deepEqual(run(['fold'], PROTECTED), {code: 1, text: 'Compatibility manifest is not JSON\nNothing was folded\n'});
});

test('fold of a tree whose statement is current says so', () => {
  folded();
  assert.deepEqual(run(['fold'], PROTECTED), {code: 0, text: 'Nothing to fold: the statement is current\n'});
});

test('fold applies a compatible declaration: the statement keeps the earlier semantics and the declarations are consumed', () => {
  const before = folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  run(['declare', '--compatible']);
  const folding = run(['fold'], PROTECTED);
  assert.equal(folding.code, 0);
  assert.match(folding.text, /^Folded 1 semantic file\(s\) compatible; review semantics [a-f0-9]{64}, 2 earlier semantics accepted\n$/);
  const statement = JSON.parse(read(semantics.STATEMENT));
  assert.deepEqual(statement.compatible, [before, H('1')]);
  assert.notEqual(statement.current, before);
  assert.deepEqual(declarationsOnDisk(), []);
  assert.equal(run(['check']).code, 0);
});

test('bump with a problem refuses, and bump of an unchanged tree keeps its statement', () => {
  folded();
  assert.equal(run(['bump', '--compatible']).text, 'Review semantics unchanged (' + JSON.parse(read(semantics.STATEMENT)).current + ')\n');
  edit('compat/manifest.json', 'not json');
  assert.deepEqual(run(['bump', '--compatible']), {code: 1, text: 'Compatibility manifest is not JSON\n'});
});

test('bump of a changed tree records the new semantics, accepting or refusing the earlier ones', () => {
  folded();
  edit('src/a.cjs', 'module.exports = "changed";\n');
  const incompatible = run(['bump', '--incompatible']);
  assert.equal(incompatible.code, 0);
  assert.match(incompatible.text, /^Review semantics [a-f0-9]{64}; 0 earlier semantics accepted\n$/);
  assert.equal(run(['check']).code, 0);
});

test('an unknown or incomplete command prints the usage and exits 2', () => {
  folded();
  const usage = 'usage: review-compatibility check | verify | declare --compatible|--incompatible | fold | bump --compatible|--incompatible\n';
  for (const args of [[], ['declare'], ['declare', '--bogus'], ['declare', '--compatible', 'extra'], ['fold', 'extra'], ['check', 'extra'], ['bump']]) {
    assert.deepEqual(run(args), {code: 2, text: usage}, args.join(' '));
  }
});
