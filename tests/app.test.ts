import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { t, languages, type Key } from '../src/i18n';
import { maxBytes, makeZip, outputName, validate, type Item } from '../src/files';
import { clean, scan } from '../src/engine';
import { verifyCopy } from '../src/verify';
import { samples } from './samples.mjs';

test('all 20 languages have complete labels, accents, counts and correct direction', () => {
  assert.deepEqual(
    languages.map((l) => l.code),
    'en es fr de ar hi pt zh ja ko ru tr it id nl pl vi fa ur sv'.split(' '),
  );
  assert.deepEqual(
    languages.filter((l) => l.rtl).map((l) => l.code),
    ['ar', 'fa', 'ur'],
  );
  const keys =
    'badge headline yourImage paste clear choose remove removeAll metadata drop browse empty emptyHint original local found warning hidden showGps hideGps gps camera serial date time author software comment thumbnail exif iptc xmp other present scanning cleaning noMetadata noMetadataHint verified verifiedHint remaining before after removed download zip packaging language search noResults light dark help close helpTitle helpLocal helpVisible helpQuality limits unsupported invalid tooLarge unverified batchLimit pasteError failed previous next clearAll ready colorProfile orientation retained retry'.split(
      ' ',
    ) as Key[];
  for (const { code } of languages) {
    for (const key of keys) {
      const value = t(code, key, { n: 4, total: 12 });
      assert.ok(value.trim(), code + ' ' + key);
      if (key === 'headline') assert.match(value, /\{accent\}.+\{\/accent\}/);
      else assert.doesNotMatch(value, /[{}]/);
    }
    assert.ok(t(code, 'found', { n: 4 }).includes('4'));
    assert.ok(t(code, 'ready', { n: 4, total: 12 }).includes('12'));
  }
  assert.equal(t('sv', 'found', { n: 1 }), '1 uppgift hittades');
});

test('real GPS coordinates and timestamp are read independently of locale and discarded', async () => {
  const { jpeg } = await samples();
  const original = Buffer.from(jpeg);
  const { findings } = await scan(jpeg);
  assert.deepEqual(Object.fromEntries(findings.map(({ kind, value }) => [kind, value])), {
    camera: 'iPhone 15 Pro',
    gps: '23.500000, -36.250000',
    date: '2026-06-14',
    time: '21:34:00',
  });
  const { after } = await clean(jpeg);
  assert.deepEqual(after.findings, []);
  assert.deepEqual(jpeg, original);
});

test('invalid GPS lengths retain a warning without exposing a false location', async () => {
  const { jpeg } = await samples();
  jpeg.writeUInt32LE(0xffffffff, 12 + 64 + 4);
  assert.deepEqual(
    (await scan(jpeg)).findings.find((f) => f.kind === 'gps'),
    { kind: 'gps' },
  );
  assert.deepEqual((await clean(jpeg)).after.findings, []);
});

test('independent reader rejects originals passed off as clean and accepts all verified formats', async () => {
  for (const original of Object.values(await samples())) {
    const { bytes, after } = await clean(original);
    await assert.rejects(verifyCopy(original, after), /unverified/);
    await verifyCopy(bytes, after);
  }
});

test('all eight EXIF orientations preserve the displayed raster in each supported format', async () => {
  const { png } = await samples();
  for (const format of ['jpeg', 'png', 'webp'] as const) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const original = await sharp(png).withMetadata({ orientation }).toFormat(format).toBuffer();
      const { bytes, after } = await clean(original);
      assert.equal(after.orientation, orientation);
      await verifyCopy(bytes, after);
      const displayed = (data: Uint8Array) =>
        sharp(data).autoOrient().raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual(
        await displayed(bytes),
        await displayed(original),
        format + ' orientation ' + orientation,
      );
    }
  }
});

test('ZIP preserves verified bytes and uses unique safe file names', async () => {
  const { jpeg } = await samples();
  const { bytes, after } = await clean(jpeg);
  const items = ['../Summer.JPG', '../summer.JPG', '..\\photo\u202egpj.exe', 'a:b.jpg', '../.jpg'].map(
    (name) => ({
      file: new File([jpeg], name),
      copy: new Blob([bytes]),
      after,
    }),
  );
  const abort = new AbortController();
  const zip = await makeZip(items, abort.signal);
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.equal(Object.keys(entries).length, items.length);
  assert.equal(new Set(Object.keys(entries).map((name) => name.toLowerCase())).size, items.length);
  for (const [name, data] of Object.entries(entries)) {
    assert.doesNotMatch(name, /[\\/:\u202e]|^\./);
    assert.match(name, /-clean(-\d+)?\.jpg$/);
    assert.deepEqual(data, bytes);
  }
  assert.equal(outputName({ file: new File([jpeg], 'a.png'), after }), 'a-clean.jpg');
  await assert.rejects(makeZip([{ file: items[0].file } as Item], abort.signal), /unverified/);
  abort.abort();
  await assert.rejects(makeZip(items, abort.signal), { name: 'AbortError' });
});

test('upload checks handle empty, too large and incorrectly typed inputs', async () => {
  const { png } = await samples();
  assert.equal(validate(new File([], 'photo.jpg')), 'invalid');
  assert.equal(validate(new File([png], 'photo.png', { type: 'text/html' })), 'unsupported');
  assert.equal(validate({ size: maxBytes + 1 } as File), 'tooLarge');
  assert.equal(validate(new File([png], 'photo.png', { type: 'image/png' })), undefined);
  await assert.rejects(scan(new TextEncoder().encode('<html>Not an image</html>')), /unsupported/);
});
