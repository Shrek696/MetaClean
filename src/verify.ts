import { createReader } from 'exifreader/core';
import { jpeg, png, webp } from 'exifreader/formats';
import { exif, gps, iptc, thumbnail } from 'exifreader/groups';
import type { Scan } from './engine';

const reader = createReader({ formats: [jpeg, png, webp], groups: [exif, gps, iptc, thumbnail] });

// Run a second, independent parser on the rebuilt container only. The first
// scan already checks every block, including XMP, text and unknown chunks.
export async function verifyCopy(bytes: Uint8Array, after: Scan) {
  const tags = await reader.load(bytes, { includeUnknown: true });
  const keys = Object.keys(tags.exif ?? {});
  const expected =
    after.orientation === 1
      ? keys.length === 0
      : keys.length === 1 && tags.exif?.Orientation?.value === after.orientation;
  if (
    tags.file?.FileType?.value !== after.format ||
    !expected ||
    tags.gps ||
    tags.iptc ||
    tags.thumbnail ||
    tags.jfif?.['JFIF Thumbnail']
  ) {
    throw new Error('unverified');
  }
}
