export type Failure = 'invalid' | 'unsupported' | 'tooLarge' | 'unverified';

export function fail(reason: Failure = 'invalid'): never {
  throw new Error(reason);
}

export const MAX_BYTES = 25 * 1024 * 1024;
export const MAX_PIXELS = 40_000_000;
export const MAX_CHUNKS = 8192;
export const MAX_METADATA = 1024 * 1024;

export function dimensions(width: number, height: number): void {
  if (width <= 0 || height <= 0) fail();
  if (width * height > MAX_PIXELS) fail('tooLarge');
}

export function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function ascii(bytes: Uint8Array, from = 0, to = bytes.length): string {
  let value = '';
  for (let i = from; i < to; i++) value += String.fromCharCode(bytes[i]);
  return value;
}

export function fromAscii(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(value, (character) => character.charCodeAt(0));
}

export function startsWith(bytes: Uint8Array, prefix: string, offset = 0): boolean {
  if (offset + prefix.length > bytes.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

export function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function textOf(bytes: Uint8Array): string {
  const limited = bytes.subarray(0, MAX_METADATA);
  if (limited[0] === 255 && limited[1] === 254) return new TextDecoder('utf-16le').decode(limited);
  if (limited[0] === 254 && limited[1] === 255) return new TextDecoder('utf-16be').decode(limited);
  return new TextDecoder().decode(limited);
}

function source(parts: readonly Uint8Array[]): ReadableStream<Uint8Array<ArrayBuffer>> {
  let index = 0;
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      while (index < parts.length && offset === parts[index].length) {
        index++;
        offset = 0;
      }
      if (index === parts.length) {
        controller.close();
        return;
      }
      // Limit each inflation step, including when a single source chunk is very large.
      const end = Math.min(offset + 8192, parts[index].length);
      controller.enqueue(new Uint8Array(parts[index].subarray(offset, end)));
      offset = end;
    },
  });
}

export async function inflate(
  parts: readonly Uint8Array[],
  limit: number,
  consume: (bytes: Uint8Array) => void,
): Promise<number> {
  if (typeof DecompressionStream !== 'function') fail('unsupported');
  const reader = source(parts).pipeThrough(new DecompressionStream('deflate')).getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size;
      size += value.length;
      if (size > limit) fail();
      consume(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    fail();
  }
}

export async function inflateMetadata(bytes: Uint8Array): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  await inflate([bytes], MAX_METADATA, (part) => parts.push(part));
  return concat(parts);
}

export async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'function') fail('unsupported');
  const compressed = source([bytes]).pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}
