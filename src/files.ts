import { Zip, ZipPassThrough } from 'fflate';
import type { Scan } from './engine';

export const maxFiles = 20;
export const maxBytes = 25 * 1024 ** 2;
export const maxBatch = 100 * 1024 ** 2;
export type Problem = 'invalid' | 'unsupported' | 'tooLarge' | 'unverified' | 'failed';

export interface Result {
  scan: Scan;
  copy?: Blob;
}

export interface Item {
  file: File;
  before?: Scan;
  after?: Scan;
  copy?: Blob;
  error?: Problem;
  busy?: 'scanning' | 'cleaning';
}

export function validate(file: File): Problem | undefined {
  if (file.size > maxBytes) return 'tooLarge';
  if (file.size < 12) return 'invalid';
  if (
    file.type &&
    !/^image\/(?:jpe?g|png|webp)$/i.test(file.type) &&
    file.type !== 'application/octet-stream'
  )
    return 'unsupported';
}

export function safeName(name: string) {
  return name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}

export function outputName(item: Item, used = new Set<string>()) {
  const format = item.after!.format;
  const extension = format === 'jpeg' ? 'jpg' : format;
  const simple = safeName(item.file.name)
    .normalize('NFC')
    .replace(/\.[^.]*$/, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+|[. ]+$/g, '');
  const base = Array.from(simple).slice(0, 60).join('') || 'image';
  let n = 1;
  let name = base + '-clean.' + extension;
  while (used.has(name.toLowerCase())) name = base + '-clean-' + ++n + '.' + extension;
  used.add(name.toLowerCase());
  return name;
}

// Store already compressed files in the archive one chunk at a time.
export async function makeZip(items: Item[], signal: AbortSignal) {
  const used = new Set<string>();
  const parts: Blob[] = [];
  const archive = new Zip((error, bytes) => {
    if (error) throw error;
    parts.push(new Blob([new Uint8Array(bytes)]));
  });
  for (const item of items) {
    signal.throwIfAborted();
    if (!item.copy || !item.after) throw new Error('unverified');
    const entry = new ZipPassThrough(outputName(item, used));
    entry.mtime = new Date(1980, 0, 1);
    archive.add(entry);
    const source = item.copy;
    const step = 512 * 1024;
    for (let offset = 0; offset < source.size; offset += step) {
      const bytes = await source.slice(offset, offset + step).arrayBuffer();
      signal.throwIfAborted();
      entry.push(new Uint8Array(bytes), offset + step >= source.size);
    }
  }
  archive.end();
  return new Blob(parts, { type: 'application/zip' });
}

export function download(blob: Blob, name: string) {
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(blob);
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // Keep the URL valid while the browser starts saving, then release the copy.
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}
