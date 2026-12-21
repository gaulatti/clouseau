'use strict';
// A closed in-memory filesystem dependency: missing paths fail, never fall through to disk.
const fs = require('node:fs');
const path = require('node:path');
module.exports = function memoryFs(t) {
  const nodes = new Map();
  let serial = 0;
  const key = p => path.resolve(String(p));
  const missing = p => Object.assign(new Error(`ENOENT: ${p}`), {code: 'ENOENT'});
  const get = p => {const n = nodes.get(key(p)); if (!n) throw missing(p); return n;};
  const dir = (p, options = {}) => {
    p = key(p);
    if (options.recursive && path.dirname(p) !== p) dir(path.dirname(p), options);
    if (!nodes.has(p)) nodes.set(p, {dir: true, mode: options.mode ?? 0o755});
  };
  const stat = p => {
    const n = get(p);
    return {mode: n.mode, size: n.data?.length ?? 0, mtimeMs: n.mtimeMs ?? 0,
      isDirectory: () => !!n.dir, isFile: () => !n.dir && !n.link, isSymbolicLink: () => !!n.link};
  };
  const methods = {
    mkdirSync: dir,
    mkdtempSync: prefix => {const p = `${prefix}${String(++serial).padStart(6, '0')}`; dir(p, {mode: 0o700}); return p;},
    writeFileSync: (p, data, options = {}) => nodes.set(key(p), {data: Buffer.from(String(data)), mode: options.mode ?? 0o644}),
    readFileSync: (p, encoding) => {let n = get(p); if (n.link) n = get(n.link); if (!n.data) throw missing(p); return encoding ? n.data.toString() : Buffer.from(n.data);},
    existsSync: p => nodes.has(key(p)),
    statSync: stat, lstatSync: stat,
    realpathSync: p => {const n = nodes.get(key(p)); return n?.link ?? key(p);},
    readdirSync: (p, options = {}) => {
      if (!get(p).dir) throw missing(p);
      return [...nodes.keys()].filter(n => n !== key(p) && path.dirname(n) === key(p)).map(n => options.withFileTypes ?
        {name: path.basename(n), isDirectory: () => !!nodes.get(n).dir, isFile: () => !nodes.get(n).dir} : path.basename(n));
    },
    rmSync: p => {for (const n of nodes.keys()) if (n === key(p) || n.startsWith(key(p) + path.sep)) nodes.delete(n);},
    symlinkSync: (target, p) => nodes.set(key(p), {link: key(target), mode: 0o777}),
  };
  for (const [name, implementation] of Object.entries(methods)) t.mock.method(fs, name, implementation);
  return nodes;
};
