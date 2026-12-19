'use strict';
// In-memory dependency double. No operation falls through to the host filesystem.
const path = require('node:path');
const Module = require('node:module');
function memoryFs() {
  const nodes = new Map([['/', {kind: 'directory', mode: 0o755}]]);
  let sequence = 0;
  const key = name => path.resolve(String(name));
  const missing = name => Object.assign(new Error(`ENOENT: ${name}`), {code: 'ENOENT'});
  const get = name => {const node = nodes.get(key(name)); if (!node) throw missing(name); return node;};
  const stat = node => ({mode: node.mode, size: Buffer.byteLength(node.text || ''),
    isDirectory: () => node.kind === 'directory', isFile: () => node.kind === 'file', isSymbolicLink: () => node.kind === 'link'});
  const fs = {
    mkdirSync(name, options = {}) {
      const absolute = key(name), parent = path.dirname(absolute);
      if (!nodes.has(parent)) {if (options.recursive) fs.mkdirSync(parent, options); else throw missing(parent);}
      nodes.set(absolute, {kind: 'directory', mode: 0o755});
    },
    mkdtempSync(prefix) {const name = `${prefix}${++sequence}`; fs.mkdirSync(name, {recursive: true}); return name;},
    writeFileSync(name, text) {get(path.dirname(key(name))); nodes.set(key(name), {kind: 'file', text: Buffer.from(text), mode: 0o644});},
    readFileSync(name, encoding) {const node = get(name); if (node.kind !== 'file') throw new Error('EISDIR'); return encoding ? node.text.toString(encoding) : Buffer.from(node.text);},
    appendFileSync(name, text) {fs.writeFileSync(name, Buffer.concat([fs.readFileSync(name), Buffer.from(text)]));},
    cpSync(from, to) {
      const entries = [...nodes].filter(([file]) => file === key(from) || file.startsWith(key(from) + '/'));
      for (const [file, node] of entries) {
        const target = key(to) + file.slice(key(from).length);
        if (node.kind === 'directory') fs.mkdirSync(target, {recursive: true});
        else fs.writeFileSync(target, node.text);
      }
    },
    openSync(name) {get(name); return name;},
    readSync(name, buffer, offset, length, position) {return fs.readFileSync(name).copy(buffer, offset, position, position + length);},
    closeSync() {},
    existsSync: name => nodes.has(key(name)),
    lstatSync(name, options = {}) {const node = nodes.get(key(name)); if (!node && options.throwIfNoEntry === false) return undefined; return stat(get(name));},
    statSync(name, options = {}) {let node = nodes.get(key(name)); if (!node && options.throwIfNoEntry === false) return undefined;
      if (!node) throw missing(name); if (node.kind === 'link') node = nodes.get(node.target);
      if (!node && options.throwIfNoEntry === false) return undefined; if (!node) throw missing(name); return stat(node);},
    realpathSync(name) {const node = get(name); return node.kind === 'link' ? key(node.target) : key(name);},
    readdirSync(name, options = {}) {get(name); return [...nodes].filter(([file]) => file !== key(name) && path.dirname(file) === key(name))
      .map(([file, node]) => options.withFileTypes ? {name: path.basename(file), ...stat(node)} : path.basename(file)).sort((a, b) => String(a.name || a).localeCompare(String(b.name || b), 'en'));},
    rmSync(name) {for (const file of nodes.keys()) if (file === key(name) || file.startsWith(key(name) + '/')) nodes.delete(file);},
    unlinkSync(name) {get(name); nodes.delete(key(name));},
    renameSync(from, to) {const node = get(from); nodes.set(key(to), node); nodes.delete(key(from));},
    chmodSync(name, mode) {get(name).mode = mode;},
    symlinkSync(target, name) {nodes.set(key(name), {kind: 'link', target: path.resolve(path.dirname(key(name)), target), mode: 0o777});},
  };
  return fs;
}
// Node loads code normally; only application dependency resolution is intercepted.
// Each test file runs in its own Node test process, so the cache is isolated.
const initialized = new WeakSet();
function loadWithFs(filename, fs) {
  if (!initialized.has(fs)) {
    // Coverage preloads production modules. Reload that graph so its cached
    // filesystem references cannot bypass the dependency double.
    const source = path.resolve(__dirname, '../../src') + path.sep;
    for (const cached of Object.keys(require.cache)) {
      if (cached.startsWith(source) && !/\.(test|spec)\.cjs$/.test(cached)) delete require.cache[cached];
    }
    // Keep the double installed for lazy requires during test execution too.
    const original = Module._load;
    Module._load = function(name, ...args) {return name === 'node:fs' || name === 'fs' ? fs : original.call(this, name, ...args);};
    require('node:test').after(() => {Module._load = original;});
    initialized.add(fs);
  }
  return require(filename);
}
module.exports = {memoryFs, loadWithFs};
