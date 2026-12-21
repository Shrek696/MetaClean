import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import exifr from 'exifr';
import sharp from 'sharp';
import { clean, scan } from '../../src/engine/index';
import {
  adobeXmp,
  exifValues,
  exifWithNestedGps,
  jpegSegment,
  jpegWithSegments,
  photoshopIptc,
  pngChunk,
  pngRawProfile,
  pngWithChunks,
  privateXmp,
  raster,
  riffChunk,
  webpWithChunks,
} from './fixtures';

const formats = ['jpeg', 'png', 'webp'] as const;

async function assertSameRaster(before: Uint8Array, after: Uint8Array, oriented = false) {
  const source = sharp(before);
  const result = sharp(after);
  if (oriented) {
    source.autoOrient();
    result.autoOrient();
  }
  const original = await source.raw().toBuffer({ resolveWithObject: true });
  const cleaned = await result.raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual(cleaned, original);
}

for (const format of formats) {
  test(`${format} keeps decoded pixels, color and alpha while reducing EXIF to orientation`, async () => {
    const original = await raster()
      [format]()
      .withMetadata({ orientation: 6 })
      .withExifMerge(exifValues)
      .withIccProfile('p3')
      .toBuffer();
    const before = await scan(original);
    assert.equal(before.colorProfile, true);
    assert.equal(before.orientation, 6);
    const findings = new Map(before.findings.map(({ kind, value }) => [kind, value]));
    assert.match(findings.get('camera') ?? '', /Fixture 42/);
    assert.equal(findings.get('date'), '2025-10-22');
    assert.equal(findings.get('time'), '15:32:19');
    assert.equal(findings.get('author'), 'Fixture Author');
    assert.equal(findings.get('software'), 'Fixture Software');
    assert.equal(findings.get('serial'), 'PRIVATE-SERIAL-42');
    assert.equal(findings.has('exif'), false);

    const { bytes, after } = await clean(original);
    assert.deepEqual(after, await scan(bytes));
    assert.deepEqual(
      after.findings.map(({ kind }) => kind),
      ['exif'],
    );
    assert.equal(after.colorProfile, true);
    assert.equal(after.orientation, 6);
    assert.equal(after.width, 3);
    assert.equal(after.height, 2);
    const independent = await sharp(bytes).metadata();
    assert.equal(independent.orientation, 6);
    assert.ok(independent.icc?.includes(Buffer.from('acsp')));
    assert.equal(independent.hasAlpha, format !== 'jpeg');
    assert.equal(independent.exif?.length, format === 'jpeg' ? 32 : 26);
    assert.equal(independent.exif?.includes(Buffer.from('Fixture')), false);
    const tags = await exifr.parse(format === 'jpeg' ? bytes : independent.exif!, {
      ifd0: true,
      exif: true,
      gps: true,
      translateValues: false,
    });
    assert.deepEqual(tags, { Orientation: 6 });

    await assertSameRaster(original, bytes);
    await assertSameRaster(original, bytes, true);
    assert.deepEqual((await clean(bytes)).bytes, bytes);
  });
}

test('JPEG rebuilds multipart ICC with producer fields and trailing private profile bytes removed', async () => {
  const image = await raster().jpeg().withIccProfile('p3').toBuffer();
  const publicProfile = (await sharp(image).metadata()).icc!;
  const privateProfile = Buffer.concat([publicProfile, Buffer.from('PRIVATE-PROFILE-TAIL')]);
  privateProfile.write('ABC1ABC2', 48);
  const prefix = Buffer.from('ICC_PROFILE\0');
  const app = image.indexOf(prefix) - 4;
  const appEnd = app + image.readUInt16BE(app + 2) + 2;
  const midpoint = privateProfile.length >>> 1;
  const original = Buffer.concat([
    image.subarray(0, app),
    jpegSegment(0xe2, Buffer.concat([prefix, Buffer.of(2, 2), privateProfile.subarray(midpoint)])),
    jpegSegment(0xe2, Buffer.concat([prefix, Buffer.of(1, 2), privateProfile.subarray(0, midpoint)])),
    image.subarray(appEnd),
  ]);
  assert.ok((await scan(original)).findings.some(({ kind }) => kind === 'other'));
  const { bytes, after } = await clean(original);
  assert.equal(after.colorProfile, true);
  assert.deepEqual(after.findings, []);
  const profile = (await sharp(bytes).metadata()).icc!;
  assert.deepEqual(profile.subarray(48, 56), Buffer.alloc(8));
  assert.equal(Buffer.from(bytes).includes(Buffer.from('PRIVATE-PROFILE-TAIL')), false);
  await assertSameRaster(image, bytes);
});

test('JPEG removes IPTC, XMP, comments, thumbnails, opaque APP data and the post-EOI tail', async () => {
  const image = await raster().jpeg({ progressive: true }).toBuffer();
  const original = Buffer.concat([
    jpegWithSegments(
      image,
      jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), exifWithNestedGps(false)])),
      adobeXmp(privateXmp),
      photoshopIptc(),
      jpegSegment(0xfe, Buffer.from('PRIVATE-JPEG-COMMENT')),
      jpegSegment(0xe0, Buffer.from('JFXX\0\x10PRIVATE-THUMBNAIL')),
      jpegSegment(0xef, Buffer.from('PRIVATE-APP15')),
    ),
    Buffer.from('PRIVATE-TAIL'),
  ]);
  const before = await scan(original);
  const kinds = before.findings.map(({ kind }) => kind);
  assert.equal(before.findings.find(({ kind }) => kind === 'gps')?.value, '59.325000, 18.066667');
  assert.equal(new Set(kinds).size, kinds.length);
  for (const kind of ['gps', 'date', 'time', 'author', 'thumbnail', 'comment', 'other'] as const) {
    assert.ok(kinds.includes(kind), kind);
  }
  for (const kind of ['exif', 'iptc', 'xmp'] as const) assert.ok(!kinds.includes(kind), kind);
  const { bytes, after } = await clean(original);
  assert.equal(Buffer.from(bytes).includes(Buffer.from('PRIVATE')), false);
  assert.equal((await sharp(bytes).metadata()).iptc, undefined);
  assert.equal((await sharp(bytes).metadata()).xmp, undefined);
  assert.deepEqual(after.findings, [{ kind: 'exif', value: 'Orientation 6' }]);
  await assertSameRaster(image, bytes);
});

test('JPEG detects a GPS field split across extended XMP APP1 segments', async () => {
  const image = await raster().jpeg().toBuffer();
  const packet = Buffer.from(privateXmp);
  const split = packet.indexOf('GPSLatitude') + 4;
  const fragment = (offset: number, payload: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(packet.length, 0);
    header.writeUInt32BE(offset, 4);
    const extension = Buffer.from('http://ns.adobe.com/xmp/extension/\0' + 'A'.repeat(32));
    return jpegSegment(0xe1, Buffer.concat([extension, header, payload]));
  };
  const original = jpegWithSegments(
    image,
    adobeXmp('<rdf:Description xmpNote:HasExtendedXMP="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" />'),
    fragment(split, packet.subarray(split)),
    fragment(0, packet.subarray(0, split)),
  );
  const before = await scan(original);
  assert.ok(before.findings.some(({ kind }) => kind === 'gps'));
  assert.ok(!before.findings.some(({ kind }) => kind === 'xmp'));
  const { bytes, after } = await clean(original);
  assert.deepEqual(after.findings, []);
  await assertSameRaster(image, bytes);
});

test('PNG handles compressed international text, raw EXIF profiles, indexed transparency and interlacing', async () => {
  const image = await raster().png({ palette: true, progressive: true }).toBuffer();
  const original = pngWithChunks(
    image,
    pngRawProfile(true),
    pngChunk(
      'iTXt',
      Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\0en\0XML\0'), deflateSync(privateXmp)]),
    ),
    pngChunk('tEXt', Buffer.from('Author\0PRIVATE-PNG-AUTHOR')),
    pngChunk('tIME', Buffer.from([7, 233, 11, 7, 4, 5, 6])),
    pngChunk('pHYs', Buffer.from([0, 0, 0, 72, 0, 0, 0, 72, 0])),
  );
  const before = await scan(original);
  assert.deepEqual(
    new Set(before.findings.map(({ kind }) => kind)),
    new Set(['gps', 'date', 'time', 'author', 'other']),
  );
  assert.equal(before.findings.find(({ kind }) => kind === 'gps')?.value, '59.325000, 18.066667');
  assert.equal(before.orientation, 6);
  const { bytes, after } = await clean(original);
  assert.deepEqual(
    after.findings.map(({ kind }) => kind),
    ['exif'],
  );
  const buffer = Buffer.from(bytes);
  for (const privateType of ['iTXt', 'tEXt', 'zTXt', 'tIME', 'pHYs'])
    assert.equal(buffer.includes(Buffer.from(privateType)), false);
  assert.ok(buffer.includes(Buffer.from('tRNS')));
  const metadata = await sharp(bytes).metadata();
  assert.equal(metadata.isPalette, true);
  assert.equal(metadata.isProgressive, true);
  assert.equal(metadata.hasAlpha, true);
  await assertSameRaster(image, bytes);
});

for (const lossless of [false, true]) {
  test(`WebP ${lossless ? 'lossless' : 'lossy'} alpha survives stripping EXIF, XMP and unknown chunks`, async () => {
    const image = await raster().webp({ lossless }).toBuffer();
    const original = webpWithChunks(
      image,
      riffChunk('EXIF', exifWithNestedGps(false)),
      riffChunk('XMP ', Buffer.from(privateXmp)),
      riffChunk('prIv', Buffer.from('PRIVATE-WEBP-UNKNOWN')),
    );
    const before = await scan(original);
    assert.deepEqual(
      new Set(before.findings.map(({ kind }) => kind)),
      new Set(['gps', 'date', 'time', 'other']),
    );
    const { bytes, after } = await clean(original);
    assert.deepEqual(
      after.findings.map(({ kind }) => kind),
      ['exif'],
    );
    const independent = await sharp(bytes).metadata();
    assert.equal(independent.hasAlpha, true);
    assert.equal(independent.orientation, 6);
    assert.equal(independent.xmp, undefined);
    assert.equal(Buffer.from(bytes).includes(Buffer.from('PRIVATE')), false);
    await assertSameRaster(image, bytes);
  });
}

test('date and time-only metadata stays separate and generic fallback appears for fieldless containers', async () => {
  const input = jpegWithSegments(
    await raster().jpeg().toBuffer(),
    adobeXmp('<rdf:Description unknown:Setting="private-data"/>'),
    jpegSegment(0xed, Buffer.from([0x1c, 2, 0, 0, 1, 4])),
    jpegSegment(0xe1, Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0')),
  );
  assert.deepEqual(
    new Set((await scan(input)).findings.map(({ kind }) => kind)),
    new Set(['exif', 'iptc', 'xmp']),
  );
  assert.deepEqual((await clean(input)).after.findings, []);
  const times = pngWithChunks(
    await raster().png().toBuffer(),
    pngChunk('tEXt', Buffer.from('Date\x002022:08:09')),
    pngChunk('tEXt', Buffer.from('Time\x0015:04:59')),
  );
  assert.deepEqual(
    (await scan(times)).findings.filter(({ kind }) => kind === 'date' || kind === 'time'),
    [
      { kind: 'date', value: '2022-08-09' },
      { kind: 'time', value: '15:04:59' },
    ],
  );
});

test('rejects invalid boundaries, corrupted CRC and PNG decompressed data, unsupported types and unsafe sizes', async () => {
  const jpeg = await raster().jpeg().toBuffer();
  const png = await raster().png().toBuffer();
  const webp = await raster().webp().toBuffer();
  for (const image of [jpeg, png, webp]) {
    await assert.rejects(() => scan(image.subarray(0, image.length - 1)), { message: 'invalid' });
    await assert.rejects(() => clean(image.subarray(0, 21)), { message: 'invalid' });
  }
  const corrupt = Buffer.from(png);
  corrupt[29] ^= 0x02;
  await assert.rejects(() => clean(corrupt), { message: 'invalid' });
  const first = png.indexOf('IDAT') - 4;
  const last = first + png.readUInt32BE(first) + 12;
  const withData = (data: Uint8Array) =>
    Buffer.concat([png.subarray(0, first), pngChunk('IDAT', data), png.subarray(last)]);
  await assert.rejects(() => scan(withData(deflateSync(Buffer.alloc(100)))), { message: 'invalid' });
  const junk = Buffer.concat([png.subarray(first + 8, last - 4), Buffer.from('PRIVATE-DEFLATE-TAIL')]);
  await assert.rejects(() => scan(withData(junk)), { message: 'invalid' });

  const oversized = Buffer.from(png.subarray(16, 29));
  oversized.writeUInt32BE(10_000, 0);
  oversized.writeUInt32BE(10_000, 4);
  const large = Buffer.concat([png.subarray(0, 8), pngChunk('IHDR', oversized), png.subarray(33)]);
  await assert.rejects(() => scan(large), { message: 'tooLarge' });
  await assert.rejects(() => scan(new Uint8Array(25 * 1024 * 1024 + 1)), { message: 'tooLarge' });
  await assert.rejects(() => scan(new Uint8Array(32)), { message: 'unsupported' });
});

test('rejects animations before decoding and bounds inflated metadata', async () => {
  const png = await raster().png().toBuffer();
  const webp = await raster().webp().toBuffer();
  await assert.rejects(() => scan(pngWithChunks(png, pngChunk('acTL', Buffer.alloc(8)))), {
    message: 'unsupported',
  });
  await assert.rejects(() => scan(webpWithChunks(webp, riffChunk('ANIM', Buffer.alloc(6)))), {
    message: 'unsupported',
  });
  const inflated = deflateSync(Buffer.alloc(1024 * 1024 + 1, 65));
  await assert.rejects(
    () => scan(pngWithChunks(png, pngChunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0'), inflated])))),
    { message: 'invalid' },
  );
});
