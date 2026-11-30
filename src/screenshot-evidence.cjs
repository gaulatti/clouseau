'use strict';

// The only binary evidence route: bounded local agent sessions. All bytes remain
// in the signed snapshot; textual citations describe binding, never pixels.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {safePath} = require('./acceptance-sources.cjs');
const {digest} = require('./acceptance.cjs');
// jpeg-js 0.4.4 decoder, Apache-2.0; pinned in semantic source and tested.
const DECODER_SHA = 'a3f175fd6f62d142aad94d3bd90f3a30be4e076baf9b6a6fa31c8e84d9d4aa9f';
const MAX_BYTES = 131072;
const MAX_IMAGES = 8;
const MAX_TOTAL_BYTES = 524288;
const MAX_PIXELS = 4000000;
const IMAGE_PATCH = '[screenshot bytes bound by image sources]';
const imagePath = filename => /\.(png|jpe?g)$/i.test(filename);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const blob = bytes => crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const fail = reason => {throw new Error(`Unsupported screenshot evidence: ${reason}`);};
function dimensions(width, height) {
  if (!width || !height || width * height > MAX_PIXELS) fail('dimensions exceed 4000000 pixels or are empty');
  return {width, height};
}
function crc(bytes) {
  let result = 0xffffffff;
  for (const byte of bytes) {
    result ^= byte;
    for (let bit = 0; bit < 8; bit++) result = (result >>> 1) ^ ((result & 1) ? 0xedb88320 : 0);
  }
  return (result ^ 0xffffffff) >>> 0;
}
function png(bytes) {
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) fail('invalid PNG signature');
  let offset = 8; let size; let channels; let ended = false; let closed = false;
  const data = [];
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) fail('truncated PNG chunk');
    const length = bytes.readUInt32BE(offset); const end = offset + 12 + length;
    if (end > bytes.length) fail('truncated PNG payload');
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (crc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) fail('PNG checksum mismatch');
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) fail('missing PNG header');
      size = dimensions(bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12));
      channels = {0: 1, 2: 3, 4: 2, 6: 4}[bytes[offset + 17]];
      if (bytes[offset + 16] !== 8 || !channels || bytes[offset + 18] || bytes[offset + 19] || bytes[offset + 20]) {
        fail('PNG requires noninterlaced 8-bit grayscale, RGB or RGBA');
      }
    } else if (type === 'IDAT') {
      if (closed) fail('noncontiguous PNG image data');
      data.push(bytes.subarray(offset + 8, end - 4));
    } else if (type === 'IEND') {
      if (length || end !== bytes.length || !data.length) fail('invalid PNG end');
      ended = true;
    } else {
      if (['acTL', 'fcTL', 'fdAT'].includes(type)) fail('animated PNG is unsupported');
      if (type === 'PLTE' && (!length || length % 3 || length > 768 || channels < 3)) fail('invalid PNG palette');
      if (data.length) closed = true;
      if (!/^[a-z][A-Za-z][A-Z][A-Za-z]$/.test(type) && type !== 'PLTE') fail('unsupported PNG critical chunk');
    }
    offset = end;
  }
  if (!ended) fail('missing PNG end');
  const stride = size.width * channels + 1;
  let raw;
  const compressed = Buffer.concat(data);
  try {
    const decoded = zlib.inflateSync(compressed, {maxOutputLength: stride * size.height, info: true});
    if (decoded.engine.bytesWritten !== compressed.length) fail('trailing PNG compressed bytes');
    raw = decoded.buffer;
  }
  catch {fail('invalid PNG compressed pixels');}
  if (raw.length !== stride * size.height) fail('incomplete PNG pixels');
  for (let row = 0; row < size.height; row++) if (raw[row * stride] > 4) fail('invalid PNG scanline filter');
  return size;
}
// JPEG framing and strict bounded entropy decoding establish a decodable input.
// Only the independent reviewer can establish visual meaning.
function jpeg(bytes) {
  if (bytes.readUInt16BE(0) !== 0xffd8) fail('invalid JPEG signature');
  let offset = 2; let size; let scan = false;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) fail('invalid JPEG marker');
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (!size || !scan || offset !== bytes.length) fail('invalid JPEG end');
      try {require('../vendor/jpeg-js/decoder.cjs')(bytes, {tolerantDecoding: false, useTArray: true, maxResolutionInMP: 4, maxMemoryUsageInMB: 64});}
      catch {fail('invalid JPEG compressed pixels');}
      return size;
    }
    if (offset + 2 > bytes.length) fail('truncated JPEG segment');
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) fail('invalid JPEG segment length');
    if (marker === 0xc0 || marker === 0xc2) {
      if (size || length < 11 || bytes[offset + 2] !== 8 || ![1, 3].includes(bytes[offset + 7]) || length !== 8 + 3 * bytes[offset + 7]) fail('unsupported JPEG frame');
      size = dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    } else if (marker === 0xda) {
      if (!size || length < 8) fail('invalid JPEG scan');
      scan = true; offset += length;
      const start = offset;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) {offset++; continue;}
        if (bytes[offset + 1] === 0 || (bytes[offset + 1] >= 0xd0 && bytes[offset + 1] <= 0xd7)) {offset += 2; continue;}
        break;
      }
      if (offset === start) fail('empty JPEG scan');
      continue;
    } else if (![0xc4, 0xdb, 0xdd, 0xfe].includes(marker) && !(marker >= 0xe0 && marker <= 0xef)) fail('unsupported JPEG marker');
    offset += length;
  }
  fail('missing JPEG end');
}
function imageSource(filename, ref, bytes) {
  if (!safePath(filename) || !imagePath(filename)) fail('only safe PNG/JPEG paths are supported');
  if (bytes.length < 4 || bytes.length > MAX_BYTES) fail('image must contain 4 to 131072 bytes');
  const media = /\.png$/i.test(filename) ? 'image/png' : 'image/jpeg';
  const size = media === 'image/png' ? png(bytes) : jpeg(bytes);
  const image = {encoding: 'base64', data: bytes.toString('base64'), bytes: bytes.length,
    media_type: media, blob_sha: blob(bytes), sha256: hash(bytes), ...size};
  return {path: filename, ref, authority: 'untrusted', kind: 'image', image,
    content: `Frozen screenshot ${filename}\nGit blob ${image.blob_sha}\nSHA-256 ${image.sha256}\n${media}, ${bytes.length} bytes, ${size.width}x${size.height}\nVisual inspection: unknown until the reviewer views the attached bytes.`};
}
function imageBytes(source) {
  const bytes = Buffer.from(source.image.data, 'base64');
  if (digest(imageSource(source.path, source.ref, bytes)) !== digest(source)) fail('image bytes or manifest were tampered with');
  return bytes;
}
function checkImages(snapshot) {
  const images = Object.values(snapshot.sources).filter(source => source.kind === 'image');
  if (snapshot.screenshot_evidence !== undefined && snapshot.screenshot_evidence !== 1) fail('invalid opt-in version');
  if (images.length && snapshot.screenshot_evidence !== 1) fail('explicit opt-in is required');
  if (images.length > MAX_IMAGES) fail('at most 8 image sources, including base and head');
  let total = 0;
  for (const source of images) total += imageBytes(source).length;
  if (total > MAX_TOTAL_BYTES) fail('combined images exceed 524288 bytes');
}
module.exports = {DECODER_SHA, MAX_BYTES, MAX_IMAGES, MAX_TOTAL_BYTES, IMAGE_PATCH, imagePath, imageSource, imageBytes, checkImages};
