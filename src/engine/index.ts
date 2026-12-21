import { fail, MAX_BYTES, startsWith } from './binary';
import { readJpeg } from './jpeg';
import { Metadata } from './metadata';
import { readPng } from './png';
import { readWebp } from './webp';

export type Kind =
  | 'gps'
  | 'camera'
  | 'serial'
  | 'date'
  | 'time'
  | 'author'
  | 'software'
  | 'comment'
  | 'thumbnail'
  | 'exif'
  | 'iptc'
  | 'xmp'
  | 'other';

export interface Finding {
  kind: Kind;
  value?: string;
}

export interface Scan {
  format: 'jpeg' | 'png' | 'webp';
  width: number;
  height: number;
  orientation: number;
  findings: Finding[];
  colorProfile: boolean;
}

export type ImageData = Pick<Scan, 'width' | 'height' | 'colorProfile'> & {
  cleaned?: Uint8Array;
};

async function inspect(bytes: Uint8Array, strip: boolean): Promise<{ scan: Scan; cleaned?: Uint8Array }> {
  if (bytes.length > MAX_BYTES) fail('tooLarge');
  if (bytes.length < 12) fail();

  const metadata = new Metadata();
  let format: Scan['format'];
  let image: ImageData;
  if (startsWith(bytes, '\xff\xd8')) {
    format = 'jpeg';
    image = readJpeg(bytes, metadata, strip);
  } else if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) {
    format = 'png';
    image = await readPng(bytes, metadata, strip);
  } else if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) {
    format = 'webp';
    image = readWebp(bytes, metadata, strip);
  } else {
    fail('unsupported');
  }

  const { width, height, colorProfile, cleaned } = image;
  return {
    scan: {
      format,
      width,
      height,
      colorProfile,
      orientation: metadata.orientation,
      findings: metadata.findings,
    },
    cleaned,
  };
}

export async function scan(bytes: Uint8Array): Promise<Scan> {
  return (await inspect(bytes, false)).scan;
}

export async function clean(bytes: Uint8Array): Promise<{ bytes: Uint8Array; after: Scan }> {
  const { scan: before, cleaned } = await inspect(bytes, true);
  if (!cleaned) fail('unverified');

  let after: Scan;
  try {
    after = await scan(cleaned);
  } catch {
    fail('unverified');
  }
  if (
    after.format !== before.format ||
    after.width !== before.width ||
    after.height !== before.height ||
    after.orientation !== before.orientation ||
    after.colorProfile !== before.colorProfile ||
    (after.orientation === 1
      ? after.findings.length !== 0
      : after.findings.length !== 1 || after.findings[0].kind !== 'exif')
  )
    fail('unverified');

  return { bytes: cleaned, after };
}
