import { ascii, equal, fail, fromAscii, MAX_METADATA, view } from './binary';
import type { Metadata } from './metadata';

const transformTags = new Set([
  'rXYZ',
  'gXYZ',
  'bXYZ',
  'wtpt',
  'bkpt',
  'lumi',
  'chad',
  'chrm',
  'cicp',
  'rTRC',
  'gTRC',
  'bTRC',
  'kTRC',
  'A2B0',
  'A2B1',
  'A2B2',
  'B2A0',
  'B2A1',
  'B2A2',
  'gamt',
  'pre0',
  'pre1',
  'pre2',
  'D2B0',
  'D2B1',
  'D2B2',
  'D2B3',
  'B2D0',
  'B2D1',
  'B2D2',
  'B2D3',
]);

function padded(length: number): number {
  return Math.ceil(length / 4) * 4;
}

function curveLength(bytes: Uint8Array, start: number): number {
  if (bytes.length - start < 12) fail();
  const data = view(bytes);
  const type = ascii(bytes, start, start + 4);
  if (type === 'curv') return 12 + data.getUint32(start + 8) * 2;
  if (type === 'para') {
    const parameters = [1, 3, 4, 5, 7][data.getUint16(start + 8)];
    if (!parameters) fail('unsupported');
    return 12 + parameters * 4;
  }
  fail('unsupported');
}

function clearCurveReserved(bytes: Uint8Array, start: number): void {
  bytes.fill(0, start + 4, start + 8);
  if (ascii(bytes, start, start + 4) === 'para') bytes.fill(0, start + 10, start + 12);
}

function sanitizeMultiStage(bytes: Uint8Array, type: string): Uint8Array {
  if (bytes.length < 32) fail();
  const data = view(bytes);
  const input = bytes[8];
  const output = bytes[9];
  if (input < 1 || input > 15 || output < 1 || output > 15) fail();
  const stages = [12, 16, 20, 24, 28]
    .map((position, stage) => ({ stage, offset: data.getUint32(position) }))
    .filter(({ offset }) => offset !== 0)
    .sort((a, b) => a.offset - b.offset);
  const result = new Uint8Array(bytes.length);
  result.set(bytes.subarray(0, 32));
  result.fill(0, 4, 8);
  result.fill(0, 10, 12);
  for (let i = 0; i < stages.length; i++) {
    const { stage, offset } = stages[i];
    const limit = stages[i + 1]?.offset ?? bytes.length;
    if (offset < 32 || (offset & 3) !== 0 || offset >= limit || limit > bytes.length) fail();
    if (stage === 1) {
      if (limit - offset < 48) fail();
      result.set(bytes.subarray(offset, offset + 48), offset);
    } else if (stage === 3) {
      if (limit - offset < 20) fail();
      const precision = bytes[offset + 16];
      if (precision !== 1 && precision !== 2) fail();
      let size = precision * output;
      for (let j = 0; j < input; j++) {
        const grid = bytes[offset + j];
        if (grid < 2) fail();
        size *= grid;
        if (size > limit - offset - 20) fail();
      }
      result.set(bytes.subarray(offset, offset + input), offset);
      result[offset + 16] = precision;
      result.set(bytes.subarray(offset + 20, offset + 20 + size), offset + 20);
    } else {
      const bChannels = type === 'mAB ' ? output : input;
      const channels = stage === 4 ? (type === 'mAB ' ? input : output) : bChannels;
      let cursor = offset;
      for (let channel = 0; channel < channels; channel++) {
        const size = curveLength(bytes, cursor);
        if (cursor + size > limit) fail();
        result.set(bytes.subarray(cursor, cursor + size), cursor);
        clearCurveReserved(result, cursor);
        cursor += padded(size);
      }
    }
  }
  return result;
}

function sanitizeTag(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 8) fail();
  const type = ascii(bytes, 0, 4);
  if (type === 'mAB ' || type === 'mBA ') return sanitizeMultiStage(bytes, type);

  const data = view(bytes);
  let length: number;
  switch (type) {
    case 'XYZ ':
      length = 20;
      break;
    case 'sf32':
      length = 44;
      break;
    case 'cicp':
      length = 12;
      break;
    case 'chrm':
      if (bytes.length < 12) fail();
      length = 12 + 8 * data.getUint16(8);
      break;
    case 'curv':
    case 'para':
      length = curveLength(bytes, 0);
      break;
    case 'mft1':
    case 'mft2': {
      const header = type === 'mft1' ? 48 : 52;
      if (bytes.length < header) fail();
      const input = bytes[8];
      const output = bytes[9];
      const grid = bytes[10];
      if (input < 1 || input > 15 || output < 1 || output > 15 || grid < 2) fail();
      const inputEntries = type === 'mft1' ? 256 : data.getUint16(48);
      const outputEntries = type === 'mft1' ? 256 : data.getUint16(50);
      length =
        header +
        (type === 'mft1' ? 1 : 2) * (input * inputEntries + grid ** input * output + output * outputEntries);
      break;
    }
    default:
      fail('unsupported');
  }
  if (length > bytes.length) fail();
  const result = bytes.slice(0, length);
  result.fill(0, 4, 8);
  if (type === 'para') clearCurveReserved(result, 0);
  if (type === 'mft1' || type === 'mft2') result[11] = 0;
  return result;
}

function profileText(label: string, version: number, copyright: boolean): Uint8Array {
  if (version === 4) {
    const bytes = new Uint8Array(28 + label.length * 2);
    const data = view(bytes);
    bytes.set(fromAscii('mluc'));
    data.setUint32(8, 1);
    data.setUint32(12, 12);
    bytes.set(fromAscii('enUS'), 16);
    data.setUint32(20, label.length * 2);
    data.setUint32(24, 28);
    for (let i = 0; i < label.length; i++) data.setUint16(28 + i * 2, label.charCodeAt(i));
    return bytes;
  }
  if (copyright) return fromAscii(`text\0\0\0\0${label}\0`);
  const bytes = new Uint8Array(12 + label.length + 1 + 78);
  bytes.set(fromAscii('desc'));
  view(bytes).setUint32(8, label.length + 1);
  bytes.set(fromAscii(label), 12);
  return bytes;
}

export function sanitizeIcc(bytes: Uint8Array, metadata: Metadata): Uint8Array {
  if (bytes.length < 132 || bytes.length > MAX_METADATA) fail();
  metadata.account(bytes.length);
  const original = view(bytes);
  const declared = original.getUint32(0);
  const version = bytes[8];
  if (declared < 132 || declared > bytes.length || ascii(bytes, 36, 40) !== 'acsp') fail();
  if (
    (version !== 2 && version !== 4) ||
    !['scnr', 'mntr', 'prtr', 'spac'].includes(ascii(bytes, 12, 16)) ||
    !['RGB ', 'GRAY', 'CMYK'].includes(ascii(bytes, 16, 20)) ||
    !['XYZ ', 'Lab '].includes(ascii(bytes, 20, 24))
  )
    fail('unsupported');

  const count = original.getUint32(128);
  const tableEnd = 132 + count * 12;
  if (count > 256 || tableEnd > declared || original.getUint32(64) > 3) fail();

  const tags = new Map<string, Uint8Array>();
  const sanitized = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const entry = 132 + i * 12;
    const name = ascii(bytes, entry, entry + 4);
    if (!transformTags.has(name)) continue;
    if (tags.has(name)) fail();
    const offset = original.getUint32(entry + 4);
    const size = original.getUint32(entry + 8);
    if (offset < tableEnd || offset % 4 !== 0 || offset + size > declared) fail();
    const range = `${offset}:${size}`;
    let tag = sanitized.get(range);
    if (!tag) {
      tag = sanitizeTag(bytes.subarray(offset, offset + size));
      sanitized.set(range, tag);
    }
    tags.set(name, tag);
  }
  if (!tags.has('A2B0') && !tags.has('D2B0') && !tags.has('rTRC') && !tags.has('kTRC')) fail('unsupported');
  tags.set('desc', profileText('Image color profile', version, false));
  tags.set('cprt', profileText('See original profile for copyright', version, true));

  let length = 132 + tags.size * 12;
  for (const tag of new Set(tags.values())) length += padded(tag.length);
  if (length > MAX_METADATA) fail();
  const result = new Uint8Array(length);
  const data = view(result);
  data.setUint32(0, length);
  result.set(bytes.subarray(8, 24), 8);
  result.fill(0, 10, 12);
  data.setUint16(24, 2000);
  data.setUint16(26, 1);
  data.setUint16(28, 1);
  result.set(fromAscii('acsp'), 36);
  result[47] = bytes[47] & 3;
  result[63] = bytes[63] & 15;
  result.set(bytes.subarray(64, 80), 64);
  data.setUint32(128, tags.size);

  const offsets = new Map<Uint8Array, number>();
  let position = 132 + tags.size * 12;
  let entry = 132;
  for (const [name, tag] of tags) {
    let offset = offsets.get(tag);
    if (offset === undefined) {
      offset = position;
      result.set(tag, position);
      position += padded(tag.length);
      offsets.set(tag, offset);
    }
    result.set(fromAscii(name), entry);
    data.setUint32(entry + 4, offset);
    data.setUint32(entry + 8, tag.length);
    entry += 12;
  }
  if (!equal(bytes, result)) metadata.add('other');
  return result;
}
