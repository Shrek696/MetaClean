import { ascii, concat, dimensions, fail, fromAscii, MAX_CHUNKS, view } from './binary';
import { sanitizeIcc } from './icc';
import type { ImageData } from './index';
import { Metadata, orientationTiff } from './metadata';

function u24(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function riffChunk(type: string, payload: Uint8Array): Uint8Array {
  const result = new Uint8Array(8 + payload.length + (payload.length & 1));
  result.set(fromAscii(type));
  view(result).setUint32(4, payload.length, true);
  result.set(payload, 8);
  return result;
}

function extended(flags: number, width: number, height: number): Uint8Array {
  const payload = new Uint8Array(10);
  payload[0] = flags;
  const data = view(payload);
  data.setUint32(4, width - 1, true);
  payload[7] = height - 1;
  payload[8] = (height - 1) >>> 8;
  payload[9] = (height - 1) >>> 16;
  return riffChunk('VP8X', payload);
}

export function readWebp(bytes: Uint8Array, metadata: Metadata, strip: boolean): ImageData {
  const data = view(bytes);
  const size = data.getUint32(4, true);
  const end = size + 8;
  if (size & 1 || size < 12 || end > bytes.length) fail();

  let canvas: { width: number; height: number } | undefined;
  let width = 0;
  let height = 0;
  let transparent = false;
  let profile: Uint8Array | undefined;
  let alpha: Uint8Array | undefined;
  let image: Uint8Array | undefined;
  let cursor = 12;

  for (let count = 0; cursor < end; count++) {
    if (count === MAX_CHUNKS || cursor + 8 > end) fail();
    const type = ascii(bytes, cursor, cursor + 4);
    if (!/^[\x20-\x7e]{4}$/.test(type)) fail();
    const length = data.getUint32(cursor + 4, true);
    const next = cursor + 8 + length + (length & 1);
    if (next > end || ((length & 1) !== 0 && bytes[next - 1] !== 0)) fail();
    const payload = bytes.subarray(cursor + 8, cursor + 8 + length);
    const fields = view(payload);

    switch (type) {
      case 'VP8X': {
        if (count || length !== 10 || payload[0] & 0xc1 || u24(payload, 1)) fail();
        if (payload[0] & 2) fail('unsupported');
        canvas = { width: u24(payload, 4) + 1, height: u24(payload, 7) + 1 };
        dimensions(canvas.width, canvas.height);
        break;
      }
      case 'ICCP':
        if (profile || alpha || image) fail();
        profile = sanitizeIcc(payload, metadata);
        break;
      case 'ALPH':
        if (image || alpha || length < 2) fail();
        if ((payload[0] & 0xc0) !== 0 || (payload[0] & 3) > 1 || ((payload[0] >>> 4) & 3) > 1) fail();
        alpha = payload;
        break;
      case 'VP8 ': {
        if (image || length <= 10) fail();
        const tag = u24(payload, 0);
        if (
          tag & 1 ||
          ((tag >>> 1) & 7) > 3 ||
          !(tag & 16) ||
          tag >>> 5 === 0 ||
          tag >>> 5 > length - 10 ||
          payload[3] !== 0x9d ||
          payload[4] !== 0x01 ||
          payload[5] !== 0x2a
        )
          fail();
        width = fields.getUint16(6, true) & 0x3fff;
        height = fields.getUint16(8, true) & 0x3fff;
        transparent = alpha !== undefined;
        image = bytes.subarray(cursor, next);
        break;
      }
      case 'VP8L': {
        if (image || alpha || length <= 5 || payload[0] !== 0x2f) fail();
        const features = fields.getUint32(1, true);
        if (features >>> 29) fail();
        width = (features & 0x3fff) + 1;
        height = ((features >>> 14) & 0x3fff) + 1;
        transparent = (features & 0x10000000) !== 0;
        image = bytes.subarray(cursor, next);
        break;
      }
      case 'ANIM':
      case 'ANMF':
        fail('unsupported');
      case 'EXIF':
        metadata.exif(payload);
        break;
      case 'XMP ':
        metadata.xmp(payload);
        break;
      default:
        metadata.opaque(payload);
        break;
    }
    cursor = next;
  }
  if (!image) fail();
  dimensions(width, height);
  if (canvas && (width !== canvas.width || height !== canvas.height)) fail();
  if (!canvas && (alpha || profile)) fail();
  if (alpha && (alpha[0] & 3) === 0 && alpha.length !== 1 + width * height) fail();
  if (end < bytes.length) metadata.opaque(bytes.subarray(end));

  let cleaned: Uint8Array | undefined;
  if (strip) {
    const orientation = metadata.orientation;
    const flags = (profile ? 0x20 : 0) | (transparent ? 0x10 : 0) | (orientation !== 1 ? 8 : 0);
    const header = fromAscii('RIFF\0\0\0\0WEBP');
    const chunks: Uint8Array[] = [header];
    if (flags) chunks.push(extended(flags, width, height));
    if (profile) chunks.push(riffChunk('ICCP', profile));
    if (alpha) chunks.push(riffChunk('ALPH', alpha));
    chunks.push(image);
    if (orientation !== 1) chunks.push(riffChunk('EXIF', orientationTiff(orientation)));
    cleaned = concat(chunks);
    view(cleaned).setUint32(4, cleaned.length - 8, true);
  }
  return { width, height, colorProfile: profile !== undefined, cleaned };
}
