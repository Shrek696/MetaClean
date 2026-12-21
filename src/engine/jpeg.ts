import {
  ascii,
  concat,
  dimensions,
  fail,
  fromAscii,
  MAX_CHUNKS,
  MAX_METADATA,
  startsWith,
  textOf,
  view,
} from './binary';
import { sanitizeIcc } from './icc';
import type { ImageData } from './index';
import { Metadata, orientationTiff } from './metadata';

const XMP = 'http://ns.adobe.com/xap/1.0/\0';
const EXTENDED_XMP = 'http://ns.adobe.com/xmp/extension/\0';
const ICC = 'ICC_PROFILE\0';
const ICC_PART_SIZE = 65_519;
const SOF = new Set([0xc0, 0xc1, 0xc2]);
const SOF_UNSUPPORTED = new Set([0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

interface ExtendedPart {
  offset: number;
  bytes: Uint8Array;
}

interface ExtendedPacket {
  fullLength: number;
  parts: ExtendedPart[];
}

function jpegSegment(marker: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  return concat([
    Uint8Array.of(0xff, marker, (payload.length + 2) >>> 8, (payload.length + 2) & 255),
    payload,
  ]);
}

function readExtended(packet: Uint8Array, packets: Map<string, ExtendedPacket>, metadata: Metadata): void {
  if (packet.length < 40) {
    metadata.xmp(packet);
    return;
  }
  const guid = ascii(packet, 0, 32);
  const data = view(packet);
  const size = data.getUint32(32);
  const offset = data.getUint32(36);
  const part = packet.subarray(40);
  metadata.account(part.length);
  if (
    !/^[\da-f]{32}$/i.test(guid) ||
    size > MAX_METADATA ||
    offset + part.length > size ||
    part.length === 0
  ) {
    metadata.xmp(part);
    return;
  }
  const existing = packets.get(guid);
  if (existing && existing.fullLength !== size) {
    metadata.xmp(part);
    return;
  }
  if (existing) existing.parts.push({ offset, bytes: part });
  else packets.set(guid, { fullLength: size, parts: [{ offset, bytes: part }] });
}

function scanExtended(packets: Map<string, ExtendedPacket>, metadata: Metadata): void {
  for (const { fullLength, parts } of packets.values()) {
    parts.sort((left, right) => left.offset - right.offset);
    let position = 0;
    for (const part of parts) {
      if (part.offset !== position) break;
      position += part.bytes.length;
    }
    if (position === fullLength) metadata.xmp(concat(parts.map((part) => part.bytes)));
    else for (const part of parts) metadata.xmp(part.bytes);
  }
}

function parseQuantization(bytes: Uint8Array, tables: Set<number>): void {
  if (bytes.length === 0) fail();
  for (let cursor = 0; cursor < bytes.length;) {
    const table = bytes[cursor++];
    const precision = table >>> 4;
    if (precision > 1 || (table & 15) > 3) fail();
    const size = 64 * (precision + 1);
    if (cursor + size > bytes.length) fail();
    for (let i = cursor; i < cursor + size; i += precision + 1) {
      if (bytes[i] === 0 && (precision === 0 || bytes[i + 1] === 0)) fail();
    }
    tables.add(table & 15);
    cursor += size;
  }
}

function parseHuffman(bytes: Uint8Array, tables: Set<number>): void {
  if (bytes.length === 0) fail();
  for (let cursor = 0; cursor < bytes.length;) {
    if (cursor + 17 > bytes.length) fail();
    const table = bytes[cursor++];
    if (table >>> 4 > 1 || (table & 15) > 3) fail();
    let codes = 0;
    let available = 1;
    for (let i = 0; i < 16; i++) {
      const count = bytes[cursor++];
      codes += count;
      available = available * 2 - count;
      if (available < 1) fail();
    }
    if (codes === 0 || codes > 256 || cursor + codes > bytes.length) fail();
    tables.add(table);
    cursor += codes;
  }
}

function scanEnd(bytes: Uint8Array, from: number, restartInterval: number): number {
  let restarts = 0;
  let cursor = from;
  while (cursor < bytes.length) {
    const mark = bytes.indexOf(0xff, cursor);
    if (mark < 0) fail();
    cursor = mark + 1;
    while (bytes[cursor] === 0xff) cursor++;
    const marker = bytes[cursor++];
    if (marker === undefined) fail();
    if (marker === 0) continue;
    if (marker >= 0xd0 && marker <= 0xd7) {
      if (restartInterval === 0 || marker !== 0xd0 + (restarts % 8)) fail();
      restarts++;
      continue;
    }
    if (mark === from) fail();
    return mark;
  }
  fail();
}

export function readJpeg(bytes: Uint8Array, metadata: Metadata, strip: boolean): ImageData {
  const result: Uint8Array[] = [];
  const data = view(bytes);
  const quantization = new Set<number>();
  const huffman = new Set<number>();
  const components = new Map<number, number>();
  const scanned = new Set<number>();
  const iccParts = new Map<number, Uint8Array>();
  const xmpPackets = new Map<string, ExtendedPacket>();
  let iccCount = 0;
  let iccSize = 0;
  let width = 0;
  let height = 0;
  let progressive = false;
  let restartInterval = 0;
  let cursor = 2;
  let eoi = false;
  let jfif = false;
  let adobe: number | undefined;

  for (let count = 0; cursor < bytes.length; count++) {
    if (count === MAX_CHUNKS || bytes[cursor++] !== 0xff) fail();
    while (bytes[cursor] === 0xff) cursor++;
    const marker = bytes[cursor++];
    const start = cursor - 2;
    if (marker === 0xd9) {
      eoi = true;
      break;
    }
    if (marker === 0xd8 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) fail();
    if (cursor + 2 > bytes.length) fail();
    const size = data.getUint16(cursor);
    if (size < 2 || cursor + size > bytes.length) fail();
    const payload = bytes.subarray(cursor + 2, cursor + size);
    const segment = view(payload);
    cursor += size;

    if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe0 && startsWith(payload, 'JFIF\0')) {
        if (payload.length < 14 || jfif) fail();
        jfif = true;
        const thumbnailSize = 3 * payload[12] * payload[13];
        if (payload.length < 14 + thumbnailSize) fail();
        if (thumbnailSize > 0) metadata.add('thumbnail');
        if (payload.length > 14 + thumbnailSize) metadata.opaque(payload.subarray(14 + thumbnailSize));
      } else if (marker === 0xe0 && startsWith(payload, 'JFXX\0')) {
        metadata.add('thumbnail');
      } else if (
        marker === 0xe1 &&
        (startsWith(payload, 'Exif\0\0') || startsWith(payload, 'II*\0') || startsWith(payload, 'MM\0*'))
      ) {
        metadata.exif(payload);
      } else if (marker === 0xe1 && startsWith(payload, XMP)) {
        metadata.xmp(payload.subarray(XMP.length));
      } else if (marker === 0xe1 && startsWith(payload, EXTENDED_XMP)) {
        readExtended(payload.subarray(EXTENDED_XMP.length), xmpPackets, metadata);
      } else if (marker === 0xe2 && startsWith(payload, ICC)) {
        const index = payload[12];
        const total = payload[13];
        if (!index || !total || index > total || (iccCount && iccCount !== total) || iccParts.has(index))
          fail();
        iccCount = total;
        const part = payload.subarray(14);
        iccSize += part.length;
        if (iccSize > MAX_METADATA) fail();
        iccParts.set(index, part);
      } else if (marker === 0xe2 && startsWith(payload, 'MPF\0')) {
        metadata.add('thumbnail');
      } else if (marker === 0xed && (startsWith(payload, 'Photoshop 3.0\0') || startsWith(payload, '8BIM'))) {
        metadata.photoshop(payload);
      } else if (marker === 0xed && payload[0] === 0x1c) {
        metadata.iptc(payload);
      } else if (marker === 0xee && startsWith(payload, 'Adobe')) {
        if (payload.length < 12 || adobe !== undefined || payload[11] > 2) fail();
        adobe = payload[11];
        if (payload.length > 12) metadata.opaque(payload.subarray(12));
      } else {
        metadata.opaque(payload);
      }
      continue;
    }

    if (marker === 0xfe) {
      metadata.add(
        'comment',
        textOf(payload)
          .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
          .trim()
          .slice(0, 160) || undefined,
      );
      metadata.opaque(payload, 'comment');
      continue;
    }
    if (SOF_UNSUPPORTED.has(marker)) fail('unsupported');
    if (SOF.has(marker)) {
      if (components.size || payload.length < 6) fail();
      if (payload[0] !== 8) fail('unsupported');
      width = segment.getUint16(3);
      height = segment.getUint16(1);
      dimensions(width, height);
      progressive = marker === 0xc2;
      const count = payload[5];
      if (![1, 3, 4].includes(count)) fail('unsupported');
      if (payload.length !== 6 + count * 3) fail();
      for (let offset = 6; offset < payload.length; offset += 3) {
        const id = payload[offset];
        const h = payload[offset + 1] >>> 4;
        const v = payload[offset + 1] & 15;
        const table = payload[offset + 2];
        if (components.has(id) || h < 1 || h > 4 || v < 1 || v > 4 || table > 3) fail();
        components.set(id, table);
      }
    } else if (marker === 0xdb) {
      parseQuantization(payload, quantization);
    } else if (marker === 0xc4) {
      parseHuffman(payload, huffman);
    } else if (marker === 0xdd) {
      if (payload.length !== 2) fail();
      restartInterval = segment.getUint16(0);
    } else if (marker === 0xda) {
      if (payload.length < 6 || !components.size) fail();
      const count = payload[0];
      if (count < 1 || count > components.size || payload.length !== 4 + 2 * count) fail();
      const spectralStart = payload[1 + 2 * count];
      const spectralEnd = payload[2 + 2 * count];
      const high = payload[3 + 2 * count] >>> 4;
      const low = payload[3 + 2 * count] & 15;
      if (progressive) {
        if (
          spectralEnd > 63 ||
          spectralEnd < spectralStart ||
          (spectralStart === 0 && spectralEnd !== 0) ||
          (spectralStart !== 0 && count !== 1) ||
          high > 13 ||
          low > 13 ||
          (high !== 0 && high !== low + 1)
        )
          fail();
      } else if (spectralStart !== 0 || spectralEnd !== 63 || high !== 0 || low !== 0) fail();

      const inScan = new Set<number>();
      for (let offset = 1; offset <= 2 * count; offset += 2) {
        const id = payload[offset];
        const table = components.get(id);
        const selector = payload[offset + 1];
        const dc = selector >>> 4;
        const ac = selector & 15;
        if (
          table === undefined ||
          !quantization.has(table) ||
          inScan.has(id) ||
          dc > 3 ||
          ac > 3 ||
          ((!progressive || (spectralStart === 0 && high === 0)) && !huffman.has(dc)) ||
          ((!progressive || spectralStart !== 0) && !huffman.has(ac | 16))
        )
          fail();
        if (!progressive || (spectralStart === 0 && high === 0)) {
          if (scanned.has(id)) fail();
          scanned.add(id);
        } else if (!scanned.has(id)) fail();
        inScan.add(id);
      }
      cursor = scanEnd(bytes, cursor, restartInterval);
    } else {
      fail('unsupported');
    }
    if (strip) result.push(bytes.subarray(start, cursor));
  }

  if (!eoi || !components.size || scanned.size !== components.size) fail();
  if (cursor < bytes.length) metadata.opaque(bytes.subarray(cursor));
  scanExtended(xmpPackets, metadata);

  let profile: Uint8Array | undefined;
  if (iccCount) {
    if (iccParts.size !== iccCount) fail();
    const parts = Array.from({ length: iccCount }, (_, index) => iccParts.get(index + 1)!);
    profile = sanitizeIcc(concat(parts), metadata);
  }

  let cleaned: Uint8Array | undefined;
  if (strip) {
    const header = [Uint8Array.of(0xff, 0xd8)];
    if (jfif) header.push(jpegSegment(0xe0, fromAscii('JFIF\0\x01\x02\0\0\x01\0\x01\0\0')));
    if (adobe !== undefined)
      header.push(jpegSegment(0xee, concat([fromAscii('Adobe\0d\0\0\0\0'), Uint8Array.of(adobe)])));
    if (metadata.orientation !== 1) {
      header.push(jpegSegment(0xe1, concat([fromAscii('Exif\0\0'), orientationTiff(metadata.orientation)])));
    }
    if (profile) {
      const count = Math.ceil(profile.length / ICC_PART_SIZE);
      for (let i = 0; i < count; i++) {
        const part = profile.subarray(i * ICC_PART_SIZE, (i + 1) * ICC_PART_SIZE);
        header.push(jpegSegment(0xe2, concat([fromAscii(ICC), Uint8Array.of(i + 1, count), part])));
      }
    }
    cleaned = concat([...header, ...result, Uint8Array.of(0xff, 0xd9)]);
  }
  return { width, height, colorProfile: profile !== undefined, cleaned };
}
