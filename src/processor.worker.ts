import { clean, scan, type Scan } from './engine';
import type { Problem, Result } from './files';
import { verifyCopy } from './verify';

const scope = self as unknown as DedicatedWorkerGlobalScope;

async function decode(blob: Blob, info: Scan) {
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = info;
    const matches = bitmap.width === width && bitmap.height === height;
    const rotated = info.orientation >= 5 && bitmap.width === height && bitmap.height === width;
    if (!matches && !rotated) throw new Error('invalid');
  } finally {
    bitmap.close();
  }
}

async function processFile(file: File, remove: boolean): Promise<Result> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!remove) {
    const info = await scan(bytes);
    await decode(file.slice(0, file.size, 'image/' + info.format), info);
    return { scan: info };
  }
  const { bytes: data, after } = await clean(bytes);
  await verifyCopy(data, after);
  const copy = new Blob([new Uint8Array(data)], { type: 'image/' + after.format });
  await decode(copy, after);
  return { scan: after, copy };
}

scope.onmessage = async ({ data }: MessageEvent<{ file: File; remove: boolean }>) => {
  try {
    scope.postMessage(await processFile(data.file, data.remove));
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    const code: Problem =
      reason === 'unsupported' || reason === 'tooLarge' || reason === 'unverified'
        ? reason
        : data.remove
          ? 'unverified'
          : 'invalid';
    scope.postMessage({ error: code });
  }
};
