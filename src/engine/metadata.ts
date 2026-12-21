import { equal, fail, fromAscii, MAX_METADATA, startsWith, textOf, view } from './binary';
import type { Finding, Kind } from './index';

type Specific = Exclude<Kind, 'exif' | 'iptc' | 'xmp' | 'other'>;
type Fields = Map<Specific, string | undefined>;
type Container = 'exif' | 'iptc' | 'xmp';

const fieldNames: [Specific, RegExp][] = [
  [
    'gps',
    /^(?:gps\w*|geotag\w*|geolocation|location|locationcreated|locationshown|locationname|latitude|longitude|sublocation|city|country|state|lat|lon|lng)$/i,
  ],
  ['camera', /^(?:make|model|camera(?:make|model|manufacturer)?|manufacturer|lensmake|lensmodel)$/i],
  ['serial', /^(?:\w*serial(?:number)?|imageuniqueid|deviceid|ownerid)$/i],
  ['date', /^(?:date\w*|\w*date|created|modified|creationtime|datetime\w*|timestamp)$/i],
  ['time', /^(?:time\w*|\w*time|offsettime\w*|subsectime\w*)$/i],
  [
    'author',
    /^(?:artist|authors?|creators?|byline|credit|copyright|rights|owner(?:name)?|cameraownername)$/i,
  ],
  ['software', /^(?:software|creatortool|processingsoftware|hostcomputer)$/i],
  [
    'comment',
    /^(?:description|imagedescription|caption|comment|comments|usercomment|title|subject|keywords|label)$/i,
  ],
  ['thumbnail', /^(?:thumb\w*|preview(?:image|data)|jpeginterchangeformat)$/i],
];

const cameraTags = new Set([0x010f, 0x0110, 0xa433, 0xa434]);
const serialTags = new Set([0xa420, 0xa431, 0xa435, 0xc62f]);
const dateTags = new Set([0x0132, 0x9003, 0x9004]);
const timeTags = new Set([0x9010, 0x9011, 0x9012, 0x9290, 0x9291, 0x9292]);
const authorTags = new Set([0x013b, 0x8298, 0x9c9d, 0xa430]);
const commentTags = new Set([0x010d, 0x010e, 0x9286, 0x9c9b, 0x9c9c, 0x9c9e, 0x9c9f]);
const thumbnailTags = new Set([0x0201, 0x0202]);
const tiffWidths = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];

function displayText(value: string): string | undefined {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return cleaned || undefined;
}

function field(fields: Fields, kind: Specific, value?: string): void {
  const text = value === undefined ? undefined : displayText(value);
  if (!fields.has(kind) || (!fields.get(kind) && text)) fields.set(kind, text);
}

function dateTime(fields: Fields, value: string, defaultKind: 'date' | 'time'): void {
  const date = value.match(/\b(\d{4})[:-]?(\d{2})[:-]?(\d{2})(?=\b|T)/);
  const time = value.replace(date?.[0] ?? '', '').match(/(?:^|[T\s])(\d{2}):?(\d{2}):?(\d{2})(?=\D|$)/);
  if (date) field(fields, 'date', `${date[1]}-${date[2]}-${date[3]}`);
  if (time) field(fields, 'time', `${time[1]}:${time[2]}:${time[3]}`);
  if (!date && !time) field(fields, defaultKind, value);
}

function namedField(fields: Fields, name: string, value: string): void {
  const property = name.replace(/^.*:/, '').replace(/[\s_-]/g, '');
  const kind = fieldNames.find(([, pattern]) => pattern.test(property))?.[0];
  if (kind === 'date' || kind === 'time') dateTime(fields, value, kind);
  else if (kind) field(fields, kind, kind === 'gps' || kind === 'thumbnail' ? undefined : value);
}

function readNamedText(text: string, fields: Fields): void {
  for (const match of text.matchAll(/([A-Za-z][\w:.-]{0,80})\s*=\s*(?:"([^"]{0,256})"|'([^']{0,256})')/g)) {
    if (match[1] !== 'xmlns' && !match[1].startsWith('xmlns:'))
      namedField(fields, match[1], match[2] ?? match[3] ?? '');
  }
  for (const match of text.matchAll(/<([A-Za-z][\w:.-]{0,80})(?=[\s/>])[^>]{0,256}>([^<]{0,256})/g)) {
    if (!match[1].startsWith('rdf:')) namedField(fields, match[1], match[2].trim());
  }
  if (
    /\b(?:GPS[ _-]?(?:Latitude|Longitude|Position|Coordinates|Info|Location)|geo:[+-]?\d+(?:\.\d+)?,[+-]?\d+(?:\.\d+)?|location\.ISO6709|latitude\s*[:=]|longitude\s*[:=])|\$G[PN](?:G(?:GA|LL|SA)|RMC)/i.test(
      text,
    )
  ) {
    field(fields, 'gps');
  }
}

function tiffText(bytes: Uint8Array, tag: number, little: boolean): string {
  const sample = bytes.subarray(0, 512);
  if (tag >= 0x9c9b && tag <= 0x9c9f) return new TextDecoder('utf-16le').decode(sample);
  if (tag === 0x9286 && startsWith(sample, 'UNICODE\0')) {
    const value = sample.subarray(8);
    if (value[0] === 255 || value[0] === 254) return textOf(value);
    return new TextDecoder(little ? 'utf-16le' : 'utf-16be').decode(value);
  }
  if (tag === 0x9286 && startsWith(sample, 'ASCII\0\0\0')) return textOf(sample.subarray(8));
  return textOf(sample);
}

function gpsCoordinates(data: DataView, offset: number, little: boolean): string | undefined {
  if (offset < 8 || offset + 2 > data.byteLength) return;
  const count = data.getUint16(offset, little);
  if (count > 128 || offset + 2 + count * 12 + 4 > data.byteLength) return;
  const tags = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    const tag = data.getUint16(entry, little);
    if (tag < 1 || tag > 4) continue;
    if (tags.has(tag)) return;
    tags.set(tag, entry);
  }
  if (tags.size !== 4) return;
  const coordinate = (referenceTag: number, valueTag: number, directions: string, maximum: number) => {
    const refEntry = tags.get(referenceTag)!;
    const valueEntry = tags.get(valueTag)!;
    const refCount = data.getUint32(refEntry + 4, little);
    const reference = directions.indexOf(String.fromCharCode(data.getUint8(refEntry + 8)));
    if (data.getUint16(refEntry + 2, little) !== 2 || (refCount !== 1 && refCount !== 2) || reference < 0)
      return;
    if (data.getUint16(valueEntry + 2, little) !== 5 || data.getUint32(valueEntry + 4, little) !== 3) return;
    const start = data.getUint32(valueEntry + 8, little);
    if (start < 8 || start + 24 > data.byteLength) return;
    const [degrees, minutes, seconds] = [start, start + 8, start + 16].map(
      (at) => data.getUint32(at, little) / data.getUint32(at + 4, little),
    );
    const value = degrees + minutes / 60 + seconds / 3600;
    if (value > maximum || minutes >= 60 || seconds >= 60 || !Number.isFinite(value)) return;
    return reference === 0 ? value : -value;
  };
  const latitude = coordinate(1, 2, 'NS', 90);
  const longitude = coordinate(3, 4, 'EW', 180);
  if (latitude !== undefined && longitude !== undefined)
    return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}

function readIptc(bytes: Uint8Array, fields: Fields): void {
  const data = view(bytes);
  for (let cursor = 0, count = 0; cursor + 5 <= bytes.length && count < 4096; count++) {
    if (bytes[cursor] !== 0x1c) return;
    const record = bytes[cursor + 1];
    const dataset = bytes[cursor + 2];
    let length = data.getUint16(cursor + 3);
    cursor += 5;
    if (length & 0x8000) {
      const lengthBytes = length & 0x7fff;
      if (lengthBytes < 1 || lengthBytes > 4 || cursor + lengthBytes > bytes.length) return;
      length = 0;
      for (let i = 0; i < lengthBytes; i++) length = length * 256 + bytes[cursor++];
    }
    if (length > bytes.length - cursor) return;
    const value = textOf(bytes.subarray(cursor, cursor + Math.min(length, 256)));
    cursor += length;
    if (record !== 2) continue;

    if (dataset === 30 || dataset === 37 || dataset === 55 || dataset === 62) dateTime(fields, value, 'date');
    else if (dataset === 35 || dataset === 38 || dataset === 60 || dataset === 63)
      dateTime(fields, value, 'time');
    else if (dataset === 65 || dataset === 70) field(fields, 'software', value);
    else if ([80, 85, 110, 115, 116, 122].includes(dataset)) field(fields, 'author', value);
    else if ([90, 92, 95, 100, 101].includes(dataset)) field(fields, 'gps');
    else if ([5, 25, 40, 105, 120].includes(dataset)) field(fields, 'comment', value);
    else if (dataset === 202) field(fields, 'thumbnail');
  }
}

export function orientationTiff(orientation: number): Uint8Array {
  const bytes = fromAscii('MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\0\0\0\0\0\0\0');
  bytes[19] = orientation;
  return bytes;
}

export class Metadata {
  private readonly categories = new Map<Kind, string | undefined>();
  private readonly containers = new Map<Container, boolean>();
  private recordedOrientation?: number;
  private metadataBytes = 0;

  get orientation(): number {
    return this.recordedOrientation ?? 1;
  }

  get findings(): Finding[] {
    const findings = Array.from(this.categories, ([kind, value]) =>
      value === undefined ? { kind } : { kind, value },
    );
    for (const [kind, hasFields] of this.containers) {
      if (!hasFields && !this.categories.has(kind)) findings.push({ kind });
    }
    return findings;
  }

  account(size: number): void {
    this.metadataBytes += size;
    if (this.metadataBytes > MAX_METADATA * 4) fail();
  }

  add(kind: Kind, value?: string): void {
    if (!this.categories.has(kind) || (!this.categories.get(kind) && value)) this.categories.set(kind, value);
  }

  private merge(fields: Fields, fallback?: Kind): void {
    if (fallback === 'exif' || fallback === 'iptc' || fallback === 'xmp') {
      this.containers.set(fallback, fields.size > 0 || this.containers.get(fallback) === true);
    } else if (fallback && fields.size === 0) this.add(fallback);
    for (const [kind, value] of fields) this.add(kind, value);
  }

  private setOrientation(orientation: number): void {
    if (orientation < 1 || orientation > 8) fail();
    if (this.recordedOrientation !== undefined && this.recordedOrientation !== orientation) fail();
    this.recordedOrientation = orientation;
  }

  exif(bytes: Uint8Array): void {
    this.account(bytes.length);
    const tiff = startsWith(bytes, 'Exif\0\0') ? bytes.subarray(6) : bytes;
    const little = startsWith(tiff, 'II');
    if (tiff.length < 8 || (!little && !startsWith(tiff, 'MM'))) {
      this.opaque(tiff, 'exif', false);
      return;
    }
    const data = view(tiff);
    if (data.getUint16(2, little) !== 42) {
      this.opaque(tiff, 'exif', false);
      return;
    }

    const fields: Fields = new Map();
    const offsets = [{ offset: data.getUint32(4, little), root: true, image: false }];
    const visited = new Set<number>();
    let entries = 0;
    let make = '';
    let model = '';
    for (let index = 0; index < offsets.length && index < 64; index++) {
      const { offset, root, image } = offsets[index];
      if (offset < 8 || offset + 2 > tiff.length || visited.has(offset)) continue;
      visited.add(offset);
      const count = data.getUint16(offset, little);
      const next = offset + 2 + count * 12;
      entries += count;
      if (next + 4 > tiff.length || entries > 4096) continue;
      for (let i = 0; i < count; i++) {
        const entry = offset + 2 + i * 12;
        const tag = data.getUint16(entry, little);
        const type = data.getUint16(entry + 2, little);
        const units = data.getUint32(entry + 4, little);
        const size = tiffWidths[type] * units;
        if (tag === 0x8825 && units) field(fields, 'gps');
        if (!size) continue;
        const start = size <= 4 ? entry + 8 : data.getUint32(entry + 8, little);
        if (start > tiff.length - size || (size > 4 && start < 8)) continue;
        const value = tiff.subarray(start, start + size);

        if (tag === 0x0112 && root && type === 3 && units === 1) {
          this.setOrientation(data.getUint16(start, little));
        } else if (tag === 0x8825 && (type === 4 || type === 13) && units === 1 && !fields.get('gps')) {
          field(fields, 'gps', gpsCoordinates(data, data.getUint32(start, little), little));
        } else if ([0x014a, 0x8769, 0xa005].includes(tag) && (type === 4 || type === 13)) {
          for (let j = 0; j < units && offsets.length < 64; j++) {
            offsets.push({
              offset: data.getUint32(start + j * 4, little),
              root: false,
              image: tag === 0x014a,
            });
          }
        } else if (tag === 700) {
          this.account(value.length);
          readNamedText(textOf(value), fields);
        } else if (tag === 33723) {
          this.account(value.length);
          readIptc(value, fields);
        } else if (tag === 0x927c) {
          this.account(value.length);
          readNamedText(textOf(value).replace(/\0/g, ''), fields);
        } else if (cameraTags.has(tag)) {
          const text = tiffText(value, tag, little);
          if (tag === 0x010f) make = displayText(text) ?? '';
          else if (tag === 0x0110) model = displayText(text) ?? '';
          else field(fields, 'camera', text);
        } else if (serialTags.has(tag)) field(fields, 'serial', tiffText(value, tag, little));
        else if (dateTags.has(tag)) dateTime(fields, tiffText(value, tag, little), 'date');
        else if (timeTags.has(tag)) field(fields, 'time');
        else if (authorTags.has(tag)) field(fields, 'author', tiffText(value, tag, little));
        else if (tag === 0x0131 || tag === 0x010b) field(fields, 'software', tiffText(value, tag, little));
        else if (commentTags.has(tag)) {
          const text = tiffText(value, tag, little);
          field(fields, 'comment', text);
          readNamedText(text, fields);
        } else if (thumbnailTags.has(tag) || (image && (tag === 0x0111 || tag === 0x0144))) {
          field(fields, 'thumbnail');
        }
      }

      const nextOffset = data.getUint32(next, little);
      if (nextOffset && offsets.length < 64) offsets.push({ offset: nextOffset, root: false, image: true });
    }
    if (make || model) {
      const camera =
        make && model && !model.toLowerCase().startsWith(make.toLowerCase())
          ? `${make} ${model}`
          : model || make;
      fields.set('camera', displayText(camera));
    }
    if (fields.size === 0 && this.orientation !== 1 && equal(tiff, orientationTiff(this.orientation))) {
      this.add('exif', `Orientation ${this.orientation}`);
      return;
    }
    this.merge(fields, 'exif');
  }

  iptc(bytes: Uint8Array): void {
    this.account(bytes.length);
    const fields: Fields = new Map();
    readIptc(bytes, fields);
    this.merge(fields, 'iptc');
  }

  photoshop(bytes: Uint8Array): void {
    this.account(bytes.length);
    const data = view(bytes);
    let cursor = startsWith(bytes, 'Photoshop 3.0\0') ? 14 : 0;
    let found = false;
    while (cursor + 12 <= bytes.length && startsWith(bytes, '8BIM', cursor)) {
      const id = data.getUint16(cursor + 4);
      const nameSize = 1 + bytes[cursor + 6];
      const sizeOffset = cursor + 6 + nameSize + (nameSize & 1);
      if (sizeOffset + 4 > bytes.length) break;
      const size = data.getUint32(sizeOffset);
      cursor = sizeOffset + 4 + size + (size & 1);
      if (cursor > bytes.length) break;
      const value = bytes.subarray(sizeOffset + 4, sizeOffset + 4 + size);
      if (id === 0x0404) this.iptc(value);
      else if (id === 0x0409 || id === 0x040c) this.add('thumbnail');
      else if (id === 0x0422 || id === 0x0423) this.exif(value);
      else if (id === 0x0424) this.xmp(value);
      else this.opaque(value, 'other', false);
      found = true;
    }
    if (!found || cursor !== bytes.length) this.opaque(bytes, 'other', false);
  }

  xmp(bytes: Uint8Array): void {
    this.opaque(bytes, 'xmp');
  }

  opaque(bytes: Uint8Array, fallback: 'other' | 'exif' | 'xmp' | 'comment' = 'other', account = true): void {
    if (account) this.account(Math.min(bytes.length, MAX_METADATA));
    const fields: Fields = new Map();
    readNamedText(textOf(bytes).replace(/\0/g, ''), fields);
    this.merge(fields, fallback);
  }

  pngText(keyword: string, bytes: Uint8Array, utf8: boolean): void {
    this.account(bytes.length);
    const value = utf8 ? textOf(bytes) : new TextDecoder('iso-8859-1').decode(bytes);
    if (/^raw profile type (?:exif|iptc|xmp)$/i.test(keyword)) {
      const start = /^\s*\w{1,8}\s+\d{1,8}\b/i.exec(value)?.[0].length;
      const raw = start === undefined ? '' : value.slice(start).replace(/\s/g, '');
      if (raw && raw.length % 2 === 0 && /^[\da-f]+$/i.test(raw)) {
        const profile = new Uint8Array(raw.length / 2);
        for (let i = 0; i < profile.length; i++)
          profile[i] = Number.parseInt(raw.slice(i * 2, i * 2 + 2), 16);
        if (/exif$/i.test(keyword)) this.exif(profile);
        else if (/iptc$/i.test(keyword)) this.iptc(profile);
        else this.xmp(profile);
        return;
      }
    }
    if (/^(?:xml:com\.adobe\.xmp|xmp)$/i.test(keyword)) {
      this.xmp(bytes);
      return;
    }
    const fields: Fields = new Map();
    namedField(fields, keyword, value);
    readNamedText(value, fields);
    this.merge(fields, 'other');
  }
}
