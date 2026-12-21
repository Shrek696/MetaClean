import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';

const pixels = Buffer.from([
  220, 2, 0, 255, 1, 50, 5, 50, 10, 20, 255, 255, 155, 44, 2, 255, 35, 100, 100, 60, 55, 120, 190, 255,
]);

export function raster() {
  return sharp(pixels, { raw: { width: 3, height: 2, channels: 4 } });
}

export const exifValues = {
  IFD0: {
    Make: 'Fixture Camera Co.',
    Model: 'Fixture 42',
    Artist: 'Fixture Author',
    Software: 'Fixture Software',
    DateTime: '2025:10:22 15:32:19',
  },
  IFD2: {
    DateTimeOriginal: '2025:10:22 15:32:19',
    BodySerialNumber: 'PRIVATE-SERIAL-42',
  },
};

export const privateXmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/"
      xmlns:xmp="http://ns.adobe.com/xap/1.0/" exif:GPSLatitude="59,19.5N" xmp:CreateDate="2025-11-07T04:05:06Z">
      <exif:GPSLongitude>18,4.0E</exif:GPSLongitude>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>`;

export function exifWithNestedGps(little: boolean): Buffer {
  // The primary directory points to a SubIFD, which points to a GPS IFD.
  const bytes = Buffer.alloc(178);
  bytes.write(little ? 'II' : 'MM');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entry = (offset: number, tag: number, type: number, count: number, value: number) => {
    data.setUint16(offset, tag, little);
    data.setUint16(offset + 2, type, little);
    data.setUint32(offset + 4, count, little);
    if (type === 3 && count === 1) data.setUint16(offset + 8, value, little);
    else data.setUint32(offset + 8, value, little);
  };
  data.setUint16(2, 42, little);
  data.setUint32(4, 8, little);
  data.setUint16(8, 2, little);
  entry(10, 0x0112, 3, 1, 6);
  entry(22, 0x014a, 4, 1, 38);
  data.setUint16(38, 1, little);
  entry(40, 0x8825, 4, 1, 56);
  data.setUint16(56, 4, little);
  entry(58, 0x0001, 2, 2, 0);
  entry(70, 0x0002, 5, 3, 110);
  entry(82, 0x0003, 2, 2, 0);
  entry(94, 0x0004, 5, 3, 134);
  bytes.write('N', 66);
  bytes.write('E', 90);
  for (const [index, numerator] of [59, 19, 30, 18, 4, 0].entries()) {
    data.setUint32(110 + index * 8, numerator, little);
    data.setUint32(114 + index * 8, 1, little);
  }
  bytes.write('PRIVATE-NESTED-GPS', 158);
  return bytes;
}

export function jpegSegment(marker: number, payload: Uint8Array): Buffer {
  const header = Buffer.alloc(4);
  header.set([255, marker]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

export function jpegWithSegments(input: Buffer, ...segments: Buffer[]): Buffer {
  return Buffer.concat([input.subarray(0, 2), ...segments, input.subarray(2)]);
}

export function adobeXmp(payload: string): Buffer {
  return jpegSegment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0' + payload));
}

export function photoshopIptc(): Buffer {
  const irb = (id: number, payload: Buffer) => {
    const header = Buffer.alloc(12);
    header.write('8BIM');
    header.writeUInt16BE(id, 4);
    header.writeUInt32BE(payload.length, 8);
    return Buffer.concat([header, payload, Buffer.alloc(payload.length % 2)]);
  };
  const entry = (dataset: number, value: string) => {
    const payload = Buffer.from(value);
    return Buffer.concat([Buffer.of(0x1c, 2, dataset, 0, payload.length), payload]);
  };
  return jpegSegment(
    0xed,
    Buffer.concat([
      Buffer.from('Photoshop 3.0\0'),
      irb(
        0x0404,
        Buffer.concat([entry(55, '20251107'), entry(60, '040506+0100'), entry(80, 'PRIVATE-BYLINE')]),
      ),
      irb(0x040c, Buffer.from('PRIVATE-PHOTOSHOP-THUMBNAIL')),
    ]),
  );
}

export function pngChunk(type: string, payload: Uint8Array): Buffer {
  const data = Buffer.concat([Buffer.from(type), payload]);
  const size = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  size.writeUInt32BE(payload.length);
  checksum.writeUInt32BE(crc32(data));
  return Buffer.concat([size, data, checksum]);
}

export function pngWithChunks(input: Buffer, ...chunks: Buffer[]): Buffer {
  return Buffer.concat([input.subarray(0, 33), ...chunks, input.subarray(33)]);
}

export function pngRawProfile(little: boolean): Buffer {
  const tiff = exifWithNestedGps(little);
  const profile = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const text = `\nexif\n${profile.length}\n${profile.toString('hex')}\n`;
  return pngChunk('zTXt', Buffer.concat([Buffer.from('Raw profile type exif\0\0'), deflateSync(text)]));
}

export function riffChunk(type: string, payload: Uint8Array): Buffer {
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload, Buffer.alloc(payload.length % 2)]);
}

export function webpWithChunks(input: Buffer, ...chunks: Buffer[]): Buffer {
  const bytes = Buffer.concat([input, ...chunks]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}
