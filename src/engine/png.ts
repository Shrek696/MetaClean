import {
  ascii,
  concat,
  deflate,
  dimensions,
  fail,
  fromAscii,
  inflate,
  inflateMetadata,
  MAX_CHUNKS,
  MAX_METADATA,
  view,
} from './binary';
import { sanitizeIcc } from './icc';
import type { ImageData } from './index';
import { Metadata, orientationTiff } from './metadata';

const signature = fromAscii('\x89PNG\r\n\x1a\n');
const profileName = 'ICC Profile';
const channels: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const depths: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const fixedChunks: Record<string, number> = { cHRM: 32, gAMA: 4, sRGB: 1, cICP: 4, mDCV: 24, cLLI: 8 };
const animation = new Set(['acTL', 'fcTL', 'fdAT']);
const table = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc(bytes: Uint8Array, from: number, to: number): number {
  let value = 0xffffffff;
  for (let i = from; i < to; i++) value = table[(value ^ bytes[i]) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type: string, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = concat([Uint8Array.of(0, 0, 0, 0), fromAscii(type), payload, Uint8Array.of(0, 0, 0, 0)]);
  const header = view(bytes);
  header.setUint32(0, payload.length);
  header.setUint32(bytes.length - 4, crc(bytes, 4, bytes.length - 4));
  return bytes;
}

function terminator(bytes: Uint8Array, from: number): number {
  const end = bytes.indexOf(0, from);
  if (end < 0) fail();
  return end;
}

async function textChunk(type: string, bytes: Uint8Array, metadata: Metadata): Promise<void> {
  const end = terminator(bytes, 0);
  if (end < 1 || end > 79) fail();
  const keyword = ascii(bytes, 0, end);
  let text = bytes.subarray(end + 1);
  if (type === 'zTXt') {
    if (text[0] !== 0) fail();
    text = await inflateMetadata(text.subarray(1));
  } else if (type === 'iTXt') {
    const [compressed, method] = text;
    if ((compressed !== 0 && compressed !== 1) || method !== 0) fail();
    const languageEnd = terminator(text, 2);
    const translationEnd = terminator(text, languageEnd + 1);
    text = text.subarray(translationEnd + 1);
    if (compressed) text = await inflateMetadata(text);
  }
  if (text.length > MAX_METADATA) fail();
  metadata.pngText(keyword, text, type === 'iTXt');
}

interface Pass {
  rowSize: number;
  rows: number;
}

async function checkScanlines(
  idat: readonly Uint8Array[],
  width: number,
  height: number,
  bitsPerPixel: number,
  interlaced: boolean,
): Promise<void> {
  const passes: Pass[] = [];
  const layout = interlaced
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  for (const [x, y, dx, dy] of layout) {
    if (x >= width || y >= height) continue;
    const columns = Math.ceil((width - x) / dx);
    passes.push({ rowSize: 1 + Math.ceil((columns * bitsPerPixel) / 8), rows: Math.ceil((height - y) / dy) });
  }

  const expected = passes.reduce((size, pass) => size + pass.rows * pass.rowSize, 0);
  let pass = 0;
  let row = 0;
  let bytesLeftInRow = 0;
  const actual = await inflate(idat, expected, (part) => {
    let cursor = 0;
    while (cursor < part.length) {
      if (bytesLeftInRow === 0) {
        const layout = passes[pass];
        if (!layout || part[cursor] > 4) fail();
        bytesLeftInRow = layout.rowSize;
        if (++row === layout.rows) {
          pass++;
          row = 0;
        }
      }
      const step = Math.min(bytesLeftInRow, part.length - cursor);
      cursor += step;
      bytesLeftInRow -= step;
    }
  });
  if (actual !== expected) fail();
}

function checkedColorChunk(
  type: string,
  payload: Uint8Array,
  colorType: number,
  depth: number,
  palette: number,
): boolean {
  if (fixedChunks[type] !== undefined) {
    if (payload.length !== fixedChunks[type]) fail();
    if ((type === 'sRGB' && payload[0] > 3) || (type === 'gAMA' && view(payload).getUint32(0) === 0)) fail();
    return true;
  }
  if (type === 'sBIT') {
    const count = colorType === 3 ? 3 : channels[colorType];
    const max = colorType === 3 ? 8 : depth;
    if (payload.length !== count || payload.some((bits) => bits === 0 || bits > max)) fail();
    return true;
  }
  if (type === 'tRNS') {
    const valid =
      colorType === 3
        ? payload.length >= 1 && payload.length <= palette
        : (colorType === 0 && payload.length === 2) || (colorType === 2 && payload.length === 6);
    if (!valid) fail();
    return true;
  }
  if (type === 'bKGD') {
    const valid =
      colorType === 3
        ? payload.length === 1 && payload[0] < palette
        : payload.length === (colorType === 0 || colorType === 4 ? 2 : 6);
    if (!valid) fail();
    return true;
  }
  return false;
}

export async function readPng(bytes: Uint8Array, metadata: Metadata, strip: boolean): Promise<ImageData> {
  const data = view(bytes);
  const header: Uint8Array[] = [signature];
  const pixels: Uint8Array[] = [];
  const idat: Uint8Array[] = [];
  const seen = new Set<string>();
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlaced = false;
  let palette = 0;
  let colorProfile = false;
  let afterIdat = false;
  let cursor = 8;

  for (let count = 0; cursor < bytes.length; count++) {
    if (count === MAX_CHUNKS || cursor + 12 > bytes.length) fail();
    const start = cursor;
    const size = data.getUint32(cursor);
    const type = ascii(bytes, cursor + 4, cursor + 8);
    if (!/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(type) || size > bytes.length - cursor - 12) fail();
    const payload = bytes.subarray(cursor + 8, cursor + 8 + size);
    cursor += size + 12;
    if (crc(bytes, start + 4, cursor - 4) !== data.getUint32(cursor - 4)) fail();
    if (count === 0 && type !== 'IHDR') fail();
    if (idat.length && type !== 'IDAT') afterIdat = true;
    if (animation.has(type)) fail('unsupported');

    let keep = false;
    if (type === 'IHDR') {
      if (count !== 0 || size !== 13) fail();
      const fields = view(payload);
      width = fields.getUint32(0);
      height = fields.getUint32(4);
      dimensions(width, height);
      depth = payload[8];
      colorType = payload[9];
      interlaced = payload[12] === 1;
      if (!depths[colorType]?.includes(depth) || payload[10] || payload[11] || payload[12] > 1) fail();
      keep = true;
    } else if (type === 'PLTE') {
      if (
        palette ||
        idat.length ||
        seen.has('tRNS') ||
        seen.has('bKGD') ||
        colorType === 0 ||
        colorType === 4 ||
        size === 0 ||
        size > 768 ||
        size % 3
      )
        fail();
      palette = size / 3;
      if (colorType === 3 && palette > 2 ** depth) fail();
      keep = true;
    } else if (type === 'IDAT') {
      if (afterIdat || (colorType === 3 && !palette)) fail();
      idat.push(payload);
      if (strip) pixels.push(bytes.subarray(start, cursor));
    } else if (type === 'IEND') {
      if (!idat.length || size) fail();
      seen.add(type);
      break;
    } else if (type === 'eXIf' || type === 'exIf') {
      metadata.exif(payload);
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      await textChunk(type, payload, metadata);
    } else if (type === 'tIME') {
      if (size !== 7) fail();
      const [month, day, hour, minute, second] = payload.subarray(2);
      if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) fail();
      const pair = (value: number) => value.toString().padStart(2, '0');
      const year = String(view(payload).getUint16(0)).padStart(4, '0');
      metadata.add('date', `${year}-${pair(month)}-${pair(day)}`);
      metadata.add('time', `${pair(hour)}:${pair(minute)}:${pair(second)}`);
    } else if (type === 'iCCP') {
      if (colorProfile || seen.has('sRGB') || palette || idat.length) fail();
      const nameEnd = terminator(payload, 0);
      if (nameEnd < 1 || nameEnd > 79 || payload[nameEnd + 1] !== 0) fail();
      const profile = sanitizeIcc(await inflateMetadata(payload.subarray(nameEnd + 2)), metadata);
      if (ascii(payload, 0, nameEnd) !== profileName) metadata.add('other');
      colorProfile = true;
      if (strip)
        header.push(chunk('iCCP', concat([fromAscii(profileName + '\0\0'), await deflate(profile)])));
    } else if (checkedColorChunk(type, payload, colorType, depth, palette)) {
      if (
        seen.has(type) ||
        idat.length ||
        (type === 'sRGB' && colorProfile) ||
        (palette &&
          (type === 'cHRM' || type === 'gAMA' || type === 'sRGB' || type === 'sBIT' || type === 'cICP'))
      )
        fail();
      keep = true;
    } else if (type[0] === type[0].toUpperCase()) {
      fail('unsupported');
    } else {
      metadata.opaque(payload);
    }
    if (keep && strip) header.push(bytes.subarray(start, cursor));
    seen.add(type);
  }
  if (!seen.has('IEND')) fail();
  if (cursor < bytes.length) metadata.opaque(bytes.subarray(cursor));
  await checkScanlines(idat, width, height, depth * channels[colorType], interlaced);

  if (strip && metadata.orientation !== 1) header.push(chunk('eXIf', orientationTiff(metadata.orientation)));
  const cleaned = strip ? concat([...header, ...pixels, chunk('IEND', new Uint8Array())]) : undefined;
  return { width, height, colorProfile, cleaned };
}
