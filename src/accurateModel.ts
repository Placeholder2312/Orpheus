// The big beat model (83 MB): fetched once on a laptop and kept in the browser, never bundled with the app.
// Model: Beat This! final0-v2 ONNX (MIT), exported from the official CPJKU/beat_this checkpoint.
// The v2 export takes [1, time, 128] and matches the app's log-mel spectrogram; the older final0.onnx
// export collapses its predictions after a few seconds on ordinary music (see docs/beat-results.md).
const REVISION = '813eff2f8a91c564783f6194b062ade2b46a3ed6';
export const MODEL_URL = `https://huggingface.co/ashudesai/songbird-models/resolve/${REVISION}/final0-v2.onnx`;
/** Exact size of the pinned file in bytes, used to reject truncated downloads and other files. */
export const MODEL_BYTES = 83106058;
const CACHE = 'orpheus-models';
// Named after the export so a browser that stored the old, broken final0.onnx never uses it.
const KEY = '/__models/beat-accurate-v2';

export type ModelFailure = 'cancelled' | 'download' | 'size';
export type ModelOutcome = { bytes: ArrayBuffer; error: null } | { bytes: null; error: ModelFailure };

export interface ModelOptions {
  onStatus?: (text: string) => void;
  /** Bytes received so far while downloading. */
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

const isAbort = (error: unknown): boolean =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError');

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE);
  } catch {
    return null;
  }
}

async function readCache(): Promise<ArrayBuffer | null> {
  const cache = await openCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(KEY);
    if (!hit) return null;
    const bytes = await hit.arrayBuffer();
    if (bytes.byteLength !== MODEL_BYTES) {
      await cache.delete(KEY);
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function saveCache(bytes: ArrayBuffer): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  try {
    await cache.put(
      KEY,
      new Response(bytes.slice(0), {
        headers: { 'Content-Length': String(MODEL_BYTES), 'Content-Type': 'application/octet-stream' },
      }),
    );
  } catch {
    // Storage is full or blocked: the model still works for this song.
  }
}

/** True when the exact accurate model is already stored on this device. */
export async function accurateModelCached(): Promise<boolean> {
  return (await readCache()) !== null;
}

/** Reads a model download body, keeping only an exact-sized file; shared with the tests at small sizes. */
export async function readModelStream(
  body: ReadableStream<Uint8Array>,
  total: number,
  options: Pick<ModelOptions, 'onProgress' | 'signal'> = {},
): Promise<ModelOutcome> {
  const { onProgress, signal } = options;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        return { bytes: null, error: 'cancelled' };
      }
      chunks.push(value);
      loaded += value.length;
      if (loaded > total) {
        await reader.cancel().catch(() => undefined);
        return { bytes: null, error: 'size' };
      }
      onProgress?.(loaded, total);
    }
  } catch (error) {
    return { bytes: null, error: isAbort(error) || signal?.aborted ? 'cancelled' : 'download' };
  } finally {
    reader.releaseLock();
  }
  if (loaded !== total) return { bytes: null, error: 'size' };

  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { bytes: bytes.buffer, error: null };
}

/**
 * Loads the accurate model from this device's cache or downloads it once with progress.
 * A cancelled download and a failed download are kept apart so the caller can offer the right action.
 */
export async function accurateModel(options: ModelOptions = {}): Promise<ModelOutcome> {
  const { onStatus, onProgress, signal } = options;
  if (signal?.aborted) return { bytes: null, error: 'cancelled' };
  const saved = await readCache();
  if (saved) return { bytes: saved, error: null };

  onStatus?.('Getting the accurate model (83 MB).');
  let response: Response;
  try {
    response = await fetch(MODEL_URL, { signal });
  } catch (error) {
    return { bytes: null, error: isAbort(error) || signal?.aborted ? 'cancelled' : 'download' };
  }
  if (!response.ok || !response.body) return { bytes: null, error: 'download' };
  const outcome = await readModelStream(response.body, MODEL_BYTES, { onProgress, signal });
  if (outcome.bytes) await saveCache(outcome.bytes);
  return outcome;
}

/** Validates a model file chosen from disk, keeps it in the same cache, and returns its bytes. */
export async function storeModelFile(file: Blob): Promise<ModelOutcome> {
  if (file.size !== MODEL_BYTES) return { bytes: null, error: 'size' };
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return { bytes: null, error: 'size' };
  }
  if (bytes.byteLength !== MODEL_BYTES) return { bytes: null, error: 'size' };
  await saveCache(bytes);
  return { bytes, error: null };
}
