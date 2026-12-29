import { afterEach, describe, expect, it, vi } from 'vitest';
import { accurateModel, MODEL_BYTES, MODEL_URL, readModelStream, storeModelFile } from './accurateModel';

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function fakeCache() {
  const store = new Map<string, Response>();
  return {
    store,
    cache: {
      match: async (key: string) => {
        const value = store.get(key);
        return value && typeof value.clone === 'function' ? value.clone() : value;
      },
      put: async (key: string, value: Response) => void store.set(key, value),
      delete: async (key: string) => store.delete(key),
    } as unknown as Cache,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('readModelStream', () => {
  it('collects the exact file and reports progress', async () => {
    const progress: [number, number][] = [];
    const outcome = await readModelStream(streamOf([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]), 5, {
      onProgress: (loaded, total) => progress.push([loaded, total]),
    });
    expect(outcome.error).toBeNull();
    expect([...new Uint8Array(outcome.bytes!)]).toEqual([1, 2, 3, 4, 5]);
    expect(progress).toEqual([[2, 5], [5, 5]]);
  });

  it('rejects a truncated or oversized download without keeping it', async () => {
    expect((await readModelStream(streamOf([new Uint8Array([1, 2])]), 5)).error).toBe('size');
    expect((await readModelStream(streamOf([new Uint8Array([1, 2, 3, 4, 5, 6])]), 5)).error).toBe('size');
  });

  it('stops promptly when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await readModelStream(streamOf([new Uint8Array([1, 2, 3, 4, 5])]), 5, { signal: controller.signal });
    expect(outcome).toEqual({ bytes: null, error: 'cancelled' });
  });

  it('reports a broken connection as a download failure', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error('offline');
      },
    });
    expect((await readModelStream(broken, 5)).error).toBe('download');
  });
});

describe('accurateModel', () => {
  it('uses the pinned v2 export', () => {
    expect(MODEL_URL).toContain('/resolve/813eff2f8a91c564783f6194b062ade2b46a3ed6/final0-v2.onnx');
    expect(MODEL_BYTES).toBe(83106058);
  });

  it('uses a saved copy without hitting the network', async () => {
    const { store, cache } = fakeCache();
    const bytes = { byteLength: MODEL_BYTES } as ArrayBuffer;
    await cache.put('/__models/beat-accurate-v2', { arrayBuffer: async () => bytes } as unknown as Response);
    vi.stubGlobal('caches', { open: async () => cache });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await accurateModel()).toEqual({ bytes, error: null });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.size).toBe(1);
  });

  it('discards a damaged cached copy and asks for a new one', async () => {
    const { store, cache } = fakeCache();
    await cache.put('/__models/beat-accurate-v2', new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal('caches', { open: async () => cache });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    expect(await accurateModel()).toEqual({ bytes: null, error: 'download' });
    expect(store.has('/__models/beat-accurate-v2')).toBe(false);
  });

  it('does not cache a response with the wrong size', async () => {
    const { store, cache } = fakeCache();
    vi.stubGlobal('caches', { open: async () => cache });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))));
    expect(await accurateModel()).toEqual({ bytes: null, error: 'size' });
    expect(store.size).toBe(0);
  });

  it('keeps a local file of the right size and rejects any other file', async () => {
    const { store, cache } = fakeCache();
    vi.stubGlobal('caches', { open: async () => cache });
    const wrong = new Blob([new Uint8Array(12)]);
    expect(await storeModelFile(wrong)).toEqual({ bytes: null, error: 'size' });
    expect(store.size).toBe(0);
    const right = { size: MODEL_BYTES, arrayBuffer: async () => new ArrayBuffer(MODEL_BYTES) } as Blob;
    const saved = await storeModelFile(right);
    expect(saved.error).toBeNull();
    expect(saved.bytes?.byteLength).toBe(MODEL_BYTES);
    expect(store.has('/__models/beat-accurate-v2')).toBe(true);
  });
});
