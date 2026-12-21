import sharp from 'sharp';

// Real, independently authored EXIF with a GPS directory. The coordinates are
// synthetic, unrelated to the depicted location or any user's device.
export function withLocation(jpeg) {
  const block = Buffer.alloc(192);
  block.write('II');
  block.writeUInt16LE(42, 2);
  block.writeUInt32LE(8, 4);
  const tag = (at, id, type, count, value) => {
    block.writeUInt16LE(id, at);
    block.writeUInt16LE(type, at + 2);
    block.writeUInt32LE(count, at + 4);
    block.writeUInt32LE(value, at + 8);
  };
  block.writeUInt16LE(3, 8);
  tag(10, 0x0110, 2, 14, 104);
  tag(22, 0x0132, 2, 20, 118);
  tag(34, 0x8825, 4, 1, 50);
  block.writeUInt16LE(4, 50);
  tag(52, 1, 2, 2, 78);
  tag(64, 2, 5, 3, 138);
  tag(76, 3, 2, 2, 87);
  tag(88, 4, 5, 3, 162);
  block.write('iPhone 15 Pro', 104);
  block.write('2026:06:14 21:34:00', 118);
  [23, 30, 0, 36, 15, 0].forEach((value, i) => {
    block.writeUInt32LE(value, 138 + i * 8);
    block.writeUInt32LE(1, 142 + i * 8);
  });
  const header = Buffer.from([255, 225, 0, 0, 69, 120, 105, 102, 0, 0]);
  header.writeUInt16BE(block.length + 8, 2);
  return Buffer.concat([jpeg.subarray(0, 2), header, block, jpeg.subarray(2)]);
}

export async function samples() {
  const pixels = Buffer.alloc(120 * 80 * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 13 + Math.floor(i / 320)) % 256;
  const image = sharp(pixels, { raw: { width: 120, height: 80, channels: 4 } });
  const exif = {
    IFD0: {
      Artist: 'Test Artist',
      Software: 'Test Editor',
      ImageDescription: '<img src=x onerror=alert(1)>',
    },
  };
  return {
    jpeg: withLocation(await image.clone().jpeg().toBuffer()),
    png: await image.clone().withExif(exif).png().toBuffer(),
    webp: await image.clone().withExif(exif).webp({ lossless: true }).toBuffer(),
    rotated: await image.clone().withMetadata({ orientation: 6 }).withExifMerge(exif).jpeg().toBuffer(),
  };
}
