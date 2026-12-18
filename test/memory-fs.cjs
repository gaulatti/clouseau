'use strict';
const path = require('node:path');

let sequence = 0;

// In-memory dependency double. No fixture operation reaches the host filesystem.
function memoryFs() {
  const nodes = new Map();
  const descriptors = new Map();
  let descriptor = 0;
  let cwd = process.cwd();
  const key = name => path.resolve(cwd, String(name));
  const get = name => {
    const node = nodes.get(key(name));
    if (!node) throw Object.assign(new Error(`ENOENT mock file: ${name}`), {code: 'ENOENT'});
    return node;
  };
  const fs = {
    constants: {COPYFILE_EXCL: 1},
    cwd: () => cwd,
    chdir: name => {cwd = key(name);},
    openSync(name) {get(name); const fd = ++descriptor; descriptors.set(fd, {name, position: 0}); return fd;},
    closeSync(fd) {descriptors.delete(fd);},
    readSync(fd, buffer, offset, length, position) {
      const entry = descriptors.get(fd), node = get(entry.name);
      if (node.directory) throw Object.assign(new Error('EISDIR'), {code: 'EISDIR'});
      const start = position ?? entry.position;
      const count = node.content.copy(buffer, offset, start, start + length);
      if (position === null) entry.position += count;
      return count;
    },
    cpSync(source, destination) {
      const sourceKey = key(source), destinationKey = key(destination);
      for (const [name, node] of [...nodes]) {
        if (name === sourceKey || name.startsWith(sourceKey + path.sep)) {
          nodes.set(destinationKey + name.slice(sourceKey.length), {...node});
        }
      }
    },
    copyFileSync(source, destination) {fs.writeFileSync(destination, fs.readFileSync(source));},
    mkdirSync(name, options = {}) {
      name = key(name);
      if (options.recursive && path.dirname(name) !== name) fs.mkdirSync(path.dirname(name), options);
      if (!nodes.has(name)) nodes.set(name, {directory: true, mode: options.mode ?? 0o755});
    },
    mkdtempSync(prefix) {const name = `${prefix}${String(++sequence).padStart(6, '0')}`; fs.mkdirSync(name, {mode: 0o700}); return name;},
    writeFileSync(name, content, options = {}) {nodes.set(key(name), {content: Buffer.from(content), mode: nodes.get(key(name))?.mode ?? options.mode ?? 0o644});},
    readFileSync(name, encoding) {const data = get(name).content; return encoding ? data.toString(encoding) : Buffer.from(data);},
    existsSync: name => nodes.has(key(name)),
    realpathSync: key,
    statSync(name) {const node = get(name); return {...node, isDirectory: () => !!node.directory, isFile: () => !node.directory && !node.link, isSymbolicLink: () => !!node.link};},
    lstatSync(name) {return fs.statSync(name);},
    readdirSync(name, options = {}) {
      get(name);
      const names = [...nodes.keys()].filter(file => path.dirname(file) === key(name) && file !== key(name)).map(file => path.basename(file));
      return options.withFileTypes ? names.map(name_ => ({name: name_, ...fs.statSync(path.join(name, name_))})) : names;
    },
    rmSync(name) {for (const file of nodes.keys()) if (file === key(name) || file.startsWith(key(name) + path.sep)) nodes.delete(file);},
    chmodSync(name, mode) {get(name).mode = mode;},
    symlinkSync(target, name) {nodes.set(key(name), {link: target});},
    utimesSync(name, atime, mtime) {get(name).mtimeMs = Number(mtime);},
  };
  return fs;
}
function install(t, fs) {
  const builtin = process.getBuiltinModule('fs');
  for (const [name, method] of Object.entries(fs)) {
    if (name === 'constants') continue;
    t.mock.method(name === 'cwd' || name === 'chdir' ? process : builtin, name, method);
  }
  t.mock.method(Date, 'now', () => 1700000000000);
  t.mock.method(process.getBuiltinModule('os'), 'tmpdir', () => '/mock/tmp');
  t.mock.method(process.getBuiltinModule('os'), 'homedir', () => process.env.HOME || '/mock/home');
}
module.exports = {memoryFs, install};
