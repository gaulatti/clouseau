'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {memoryFs, loadWithFs} = require('../test/helpers/memory-fs.cjs');
const fs = memoryFs();
const {initializeIdentity, options} = loadWithFs(require.resolve('./local-cli.cjs'), fs);
const {digest} = require('./acceptance.cjs');

test('CLI arguments reject missing, duplicate and unknown options', () => {
  assert.deepEqual(options(['review', '--directory', 'fixture']), {command: 'review', directory: 'fixture'});
  for (const argv of [['review', '--unknown', 'a'], ['review', '--directory'], ['review', 'directory', 'a'],
    ['review', '--directory', 'a', '--directory', 'b']]) assert.throws(() => options(argv), /Invalid/);
});

test('identity enrollment writes private state with exclusive owner-only permissions and returns only public material', t => {
  t.mock.method(require('node:os'), 'homedir', () => '/mock/home');
  const publicKey = 'mock-public-key';
  const privateKey = 'mock-private-key';
  const keygen = t.mock.method(require('node:crypto'), 'generateKeyPairSync', algorithm => {
    assert.equal(algorithm, 'ed25519');
    return {
      publicKey: {export: options => {assert.deepEqual(options, {type: 'spki', format: 'pem'}); return publicKey;}},
      privateKey: {export: options => {assert.deepEqual(options, {type: 'pkcs8', format: 'pem'}); return privateKey;}},
    };
  });
  const mkdir = t.mock.method(fs, 'mkdirSync');
  const write = t.mock.method(fs, 'writeFileSync');
  const id = digest(publicKey).slice(0, 24);
  for (const directory of ['/mock/enrollment', undefined]) {
    const location = directory || '/mock/home/.local/share/clouseau';
    const identity = initializeIdentity(directory, 'fixture-author');
    const publicIdentity = {id, issuer: `local-${id}`, github_actor: 'fixture-author', public_key: publicKey, revoked: false};
    const filename = path.join(location, `${id}.json`);
    assert.deepEqual(identity, {identity_file: filename, public_identity: publicIdentity});
    assert.equal(JSON.stringify(identity).includes(privateKey), false);
    assert.deepEqual(mkdir.mock.calls.at(-1).arguments, [location, {recursive: true, mode: 0o700}]);
    const [written, content, permissions] = write.mock.calls.at(-1).arguments;
    assert.equal(written, filename);
    assert.deepEqual(JSON.parse(content), {...publicIdentity, private_key: privateKey});
    assert.deepEqual(permissions, {mode: 0o600, flag: 'wx'});
    assert.equal(fs.readFileSync(filename, 'utf8'), content);
  }
  assert.equal(keygen.mock.callCount(), 2);
  for (const actor of [undefined, '', 'invalid/user', '-invalid', 'x'.repeat(40)]) {
    assert.throws(() => initializeIdentity('/mock/enrollment', actor), /actor/);
  }
  assert.equal(keygen.mock.callCount(), 2, 'invalid enrollment never generates keys');
  assert.equal(write.mock.callCount(), 2, 'invalid enrollment never writes state');
});
