'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const zlib = require('node:zlib');
const {repository} = require('../test/local-git-fixture.cjs');
const fixture = require('../test/fixtures/screenshots.cjs');
const {git, collectLocal, gitContents} = require('./local-git.cjs');
const {imageSource, imageBytes, checkImages, MAX_BYTES, IMAGE_PATCH} = require('./screenshot-evidence.cjs');
const {verifySources} = require('./local-receipt.cjs');
const {hostedFiles} = require('../test/hosted-files.cjs');
const {localEvidence} = require('./local-review.cjs');
const {createExchange, AwaitingAgent} = require('./local-agent.cjs');
const source = (bytes = fixture.png(), filename = 'screen.png') => imageSource(filename, 'a'.repeat(40), bytes);
const snapshot = sources => ({screenshot_evidence: 1, sources: Object.fromEntries(sources.map((value, i) => [i, value]))});

test('clean Markdown+PNG candidate rejects unchanged default and carries frozen pixels through reviewer exchange and independent verification', () => repository(async f => {
  fs.writeFileSync(path.join(f.directory, 'screen.png'), fixture.png());
  fs.writeFileSync(path.join(f.directory, 'visual.md'), 'The screenshot has a red top half and blue bottom half.\n');
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'docs: add visual evidence']);
  const args = {...f, request: 'Document the visual example.', technical: {}};
  assert.throws(() => collectLocal(args), /^Error: Binary or oversized local evidence$/);
  assert.throws(() => collectLocal({...args, screenshots: 'yes'}), /opt-in/);
  const {snapshot: collected} = collectLocal({...args, screenshots: true});
  const id = `${collected.head_sha}:screen.png`; const image = collected.sources[id];
  assert.equal(image.image.blob_sha, git(f.directory, ['rev-parse', 'HEAD:screen.png']).trim());
  assert.deepEqual(imageBytes(image), fixture.png());
  assert.equal(collected.files.find(file => file.path === 'screen.png').patch, IMAGE_PATCH);
  const view = localEvidence(collected); assert.equal(view.sources[id].image, undefined);
  assert.match(view.sources[id].content, /Visual inspection: unknown/);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-image-exchange-'));
  try {
    const exchange = createExchange({directory, agent: 'codex', journal() {}});
    await assert.rejects(exchange.ask({role: 'examiner', phase: 'investigation', schema: {}, prompt: 'Inspect frozen evidence', images: [image]}), AwaitingAgent);
    const request = JSON.parse(fs.readFileSync(path.join(directory, 'request-0001.json')));
    assert.deepEqual(fs.readFileSync(request.image_files[0].file), fixture.png());
    assert.match(fs.readFileSync(request.prompt_file, 'utf8'), /cannot view them, report missing/);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
  const github = gitContents(f.directory);
  const files = hostedFiles(collected).map(file => file.filename === 'screen.png' ? {...file, patch: undefined} : file);
  const pr = {changed_files: files.length, base: {sha: collected.base_sha}, head: {sha: collected.head_sha, repo: {owner: {login: 'example'}, name: 'local-fixture'}}};
  const options = {github, repo: {owner: 'example', repo: 'local-fixture'}, pr, files, snapshot: collected, config: {readme: 'README.md', repository_policy: 'AGENTS.md'}};
  await verifySources(options);
  await verifySources({...options, config: {...options.config, local_review: {binding: 'diff'}}});
  for (const mutate of [s => {s.sources[id].image.data = fixture.jpeg().toString('base64');}, s => {s.sources[id].ref = s.base_sha;}, s => {s.sources[id].image.blob_sha = 'b'.repeat(40);}, s => {delete s.screenshot_evidence;}, s => {s.files.find(file => file.image).patch = 'invented visual claim';}]) {
    const changed = structuredClone(collected); mutate(changed);
    await assert.rejects(verifySources({...options, snapshot: changed}));
  }
  const serve = github.rest.repos.getContent;
  const changedPixels = imageSource('screen.png', collected.head_sha, fixture.png({raw: Buffer.alloc(16*49)})).image;
  for (const data of [
    {encoding: 'none'},
    {encoding: 'base64', content: fixture.jpeg().toString('base64'), size: 100, sha: 'c'.repeat(40)},
    {encoding: 'base64', content: changedPixels.data, size: changedPixels.bytes, sha: changedPixels.blob_sha},
    {encoding: 'base64', content: image.image.data, size: image.image.bytes, sha: 'c'.repeat(40)},
    {encoding: 'base64', content: image.image.data, size: MAX_BYTES+1, sha: image.image.blob_sha},
  ]) {
    github.rest.repos.getContent = async args => args.path === 'screen.png' ? {data} : serve(args);
    for (const config of [options.config, {...options.config, local_review: {binding: 'diff'}}]) {
      await assert.rejects(verifySources({...options, config}), /screenshot/);
    }
  }
  fs.writeFileSync(path.join(f.directory, 'screen.png'), Buffer.alloc(MAX_BYTES + 1));
  git(f.directory, ['add', '.']); git(f.directory, ['commit', '-qm', 'test: oversize image']);
  assert.throws(() => collectLocal({...args, screenshots: true}), /exceeds 131072/);
}));

test('image type, safe path, count, byte limits and immutable manifests fail closed', () => {
  for (const [bytes, filename] of [[fixture.png(), '../screen.png'], [fixture.png(), 'image.gif'], [Buffer.from([0,1,2,3]), 'screen.png'], [Buffer.alloc(1), 'screen.png'], [Buffer.alloc(MAX_BYTES + 1), 'screen.png'], [fixture.png(), 'image.jpg'], [fixture.jpeg(), 'image.png']]) assert.throws(() => source(bytes, filename), /Unsupported screenshot/);
  const image = source();
  assert.throws(() => checkImages({sources: {image}}), /opt-in/);
  assert.throws(() => checkImages({...snapshot([]), screenshot_evidence: true}), /version/);
  assert.throws(() => checkImages(snapshot(Array(9).fill(image))), /at most 8/);
  assert.doesNotThrow(() => checkImages(snapshot([])));
  const padded = source(fixture.png({chunks: [fixture.chunk('tEXt', Buffer.alloc(120000)), fixture.chunk('IDAT', zlib.deflateSync(Buffer.alloc(16 * 49))), fixture.chunk('IEND')]}));
  assert.throws(() => checkImages(snapshot(Array(5).fill(padded))), /combined/);
  assert.equal(source(fixture.jpeg(), 'screen.JPEG').image.media_type, 'image/jpeg');
  const changed = structuredClone(image); changed.image.data += '\n'; assert.throws(() => imageBytes(changed), /tampered/);
});

test('PNG framing, checksums, decompression and pixel layout reject malformed and unsupported images', () => {
  const {png, chunk, header, signature} = fixture;
  const cases = [signature, Buffer.concat([signature, Buffer.alloc(2)]), Buffer.concat([signature, Buffer.from('0000010049484452', 'hex')]), png().subarray(0, -1), Buffer.concat([png(), Buffer.alloc(1)]),
    Buffer.concat([signature, Buffer.from('000001004944415400000000','hex')]),
    Buffer.concat([signature, chunk('tEXt')]), png({head: header(0)}), png({head: header(1,0)}), png({head: header(4000001, 1)}),
    png({chunks: [chunk('IDAT', Buffer.from('broken')), chunk('IEND')]}), png({raw: Buffer.alloc(1)}), png({raw: Buffer.alloc(16 * 49 + 1)}),
    png({raw: Buffer.concat([Buffer.from([5]), Buffer.alloc(16 * 49 - 1)])}), png({chunks: [chunk('IEND')]}), png({chunks: [chunk('IDAT', zlib.deflateSync(Buffer.alloc(16 * 49)))]}),
    png({chunks: [chunk('acTL')]}), png({chunks: [chunk('text')]}), png({chunks: [chunk('PLTE', Buffer.alloc(1))]}), png({chunks: [chunk('PLTE')]}), png({chunks: [chunk('PLTE', Buffer.alloc(771))]}), png({head: header(16,16,0), chunks: [chunk('PLTE', Buffer.alloc(3))]}),
    png({chunks: [chunk('IDAT', Buffer.concat([zlib.deflateSync(Buffer.alloc(16*49)), Buffer.from([1])])), chunk('IEND')]}),
    png({chunks: [chunk('IHDR'), chunk('IEND')]}), png({chunks: [chunk('IDAT'), chunk('tEXt'), chunk('IDAT'), chunk('IEND')]})];
  const badType = png(); badType[12] |= 0x80; badType.writeUInt32BE(fixture.crc(badType.subarray(12,29)),29); cases.push(badType);
  const corrupt = png(); corrupt[32] ^= 1; cases.push(corrupt);
  for (const index of [8,9,10,11,12]) {const head = header(); head[index] = 9; cases.push(png({head}));}
  for (const bytes of cases) assert.throws(() => source(bytes), /Unsupported screenshot/);
  assert.equal(source(png({chunks: [chunk('PLTE',Buffer.alloc(3)), chunk('IDAT',zlib.deflateSync(Buffer.alloc(16*49))),chunk('IEND')]})).image.width,16);
  for (const color of [0, 2, 4, 6]) {
    const channels = {0:1,2:3,4:2,6:4}[color];
    assert.equal(source(png({head: header(16,16,color), raw: Buffer.alloc(16*(16*channels+1))})).image.width, 16);
  }
});

test('JPEG marker framing rejects truncated, unsupported, empty and inconsistent inputs', () => {
  const marker = (kind, body) => Buffer.concat([Buffer.from([255,kind,0,body.length+2]), body]);
  const frame = Buffer.from([8,0,1,0,1,1,1,17,0]);
  const scan = marker(0xda, Buffer.from([1,1,0,0,63,0]));
  const start = Buffer.from([255,216]); const end = Buffer.from([255,217]);
  const good = (...middle) => Buffer.concat([start, ...middle, end]);
  const sof = marker(0xc0, frame);
  const bad = [Buffer.from([255,216,0,1]), Buffer.from([255,216,255]), Buffer.from([255,216,255,224,0]), Buffer.from([255,216,255,224,0,1]), Buffer.from([255,216,255,224,0,20]),
    good(), good(sof), Buffer.concat([good(sof,scan,Buffer.from([1])),Buffer.alloc(1)]), good(marker(0xc1,frame)), good(sof,sof), good(marker(0xc0,Buffer.alloc(1))), good(scan), good(sof,marker(0xda,Buffer.alloc(1))), good(sof,scan), Buffer.concat([start,sof,scan,Buffer.from([1])])];
  for (const index of [0,5]) {const changed=Buffer.from(frame);changed[index]=9;bad.push(good(marker(0xc0,changed)));}
  for (const bytes of bad) assert.throws(() => source(bytes, 'image.jpg'), /Unsupported screenshot/);
  const valid = good(Buffer.from([255,255,224,0,2]),marker(0xc2,frame),scan,Buffer.from([1,255,0,2,255,208,3]));
  assert.throws(() => source(valid,'image.jpg'), /compressed pixels/);
  assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '../vendor/jpeg-js/decoder.cjs'))).digest('hex'), require('./screenshot-evidence.cjs').DECODER_SHA);
});

test('signed receipt preserves complete image bytes and rejects altered signed evidence', async () => {
  const f = await require('../test/local-review-fixture.cjs').fixture();
  const image = imageSource('screen.png', f.snapshot.head_sha, fixture.png());
  const id = `${image.ref}:${image.path}`;
  f.snapshot.sources[id] = image; f.snapshot.screenshot_evidence = 1;
  f.snapshot.paths.push(image.path); f.snapshot.files.push({path: image.path, status: 'added', head_source: id, image: true, patch: IMAGE_PATCH});
  require('./acceptance-sources.cjs').refresh(f.snapshot);
  const result = await require('./local-review.cjs').localReview({...f, ask: f.ask});
  const record = {...f.record, snapshot: f.snapshot, result};
  const {issueReceipt, verifyReceipt} = require('./local-receipt.cjs');
  const signed = issueReceipt({...f.issue, record});
  const verified = verifyReceipt(signed, f.expected);
  assert.deepEqual(imageBytes(verified.record.snapshot.sources[id]), fixture.png());
  const altered = structuredClone(signed);
  altered.payload.record.snapshot.sources[id].image.data = fixture.jpeg().toString('base64');
  assert.throws(() => verifyReceipt(altered, f.expected));
});

test('CLI requires an exact caller opt-in and an image-capable agent exchange', async () => {
  const {options, runReview} = require('./local-cli.cjs');
  assert.equal(options(['review','--screenshots','png-jpeg']).screenshots, 'png-jpeg');
  for (const args of [{screenshots: 'png-jpeg'}, {screenshots: 'yes', agent: 'codex'}]) {
    await assert.rejects(runReview({...args, 'request-file': '/unused'}), /requires --agent/);
  }
});

test('the reviewer exchange exports JPEG bytes as a viewable digest-named jpg', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clouseau-jpeg-exchange-'));
  try {
    const image = source(fixture.jpeg(), 'screen.jpeg');
    const exchange = createExchange({directory, agent:'codex', journal() {}});
    await assert.rejects(exchange.ask({role:'examiner',phase:'investigation',schema:{},prompt:'Inspect frozen JPEG',images:[image]}), AwaitingAgent);
    const request = JSON.parse(fs.readFileSync(path.join(directory,'request-0001.json')));
    assert.equal(request.image_files[0].file, path.join(directory,`image-${image.image.sha256}.jpg`));
    assert.deepEqual(fs.readFileSync(request.image_files[0].file),fixture.jpeg());
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});
