// Dedicated module Worker for the desktop-only deep chord pass (LV-Chordia on ORT CPU/WASM).
// Assets are downloaded from the pinned Hugging Face revision, verified by SHA-256 and cached locally.
/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import { lvErrorInfo, type LvChordSpan, type LvWorkerMessage, type LvWorkerRequest } from './lvChordia';
import { createLVChordia } from './vendor/lv-chordia/index.js';

const CACHE_NAME = 'lv-chordia-assets-v1';

const wasmUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url).href;
const mjsUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', import.meta.url).href;
const soxrWasmUrl = new URL('./vendor/lv-chordia/assets/soxr.wasm', import.meta.url).href;

ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
ort.env.wasm.numThreads = 1;
if (ort.env.wasm.proxy !== undefined) ort.env.wasm.proxy = false;

const realFetch = self.fetch.bind(self);

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function clearAssetCache(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME);
  } catch {
    // cache is best effort; the next fetch still verifies every byte
  }
}

function looksLikeHtml(bytes: Uint8Array, contentType: string | null): boolean {
  if (contentType && /text\/html/i.test(contentType)) return true;
  let i = 0;
  while (i < bytes.length && i < 16 && (bytes[i] === 32 || bytes[i] === 10 || bytes[i] === 13 || bytes[i] === 9)) i++;
  return bytes[i] === 0x3c; // '<'
}

/** Serves a cached verified asset, else downloads it and caches a copy when storage allows. */
async function assetFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const signal = init?.signal ?? undefined;
  if (signal?.aborted) throw new DOMException('Operation aborted', 'AbortError');
  const cache = await openCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        if (bytes.byteLength > 0 && !looksLikeHtml(bytes, null)) {
          return new Response(bytes, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
          });
        }
        await cache.delete(url).catch(() => undefined);
      }
    } catch {
      // a broken cache read falls through to the network
    }
  }
  let response: Response;
  try {
    response = await realFetch(url, { signal, cache: 'no-store' });
  } catch (caught) {
    if (signal?.aborted) throw caught;
    throw new Error('Could not download the chord model. Check your connection and try again.');
  }
  if (!response.ok) return response;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (caught) {
    if (signal?.aborted) throw caught;
    throw new Error('Could not download the chord model. Check your connection and try again.');
  }
  if (looksLikeHtml(bytes, response.headers.get('content-type'))) {
    throw new Error('The chord model download was not a model file.');
  }
  if (cache) {
    try {
      await cache.put(
        url,
        new Response(bytes.slice(0), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
        }),
      );
    } catch {
      // storage full or blocked: the model still works for this run
    }
  }
  return new Response(bytes, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
  });
}

let analyzer: ReturnType<typeof createLVChordia> | null = null;

function getAnalyzer(): ReturnType<typeof createLVChordia> {
  if (analyzer) return analyzer;
  analyzer = createLVChordia({
    ort: ort as unknown as Parameters<typeof createLVChordia>[0]['ort'],
    fetch: assetFetch as unknown as typeof globalThis.fetch,
    executionProviders: ['wasm'],
    soxrWasmUrl,
    onProgress: undefined,
  });
  return analyzer;
}

const post = (message: LvWorkerMessage): void => {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message);
};

self.onmessage = async (event: MessageEvent<LvWorkerRequest>) => {
  const request = event.data;
  if (!request || request.type !== 'analyze') return;
  const { id, audio } = request;
  let stage = 'model';
  try {
    const instance = getAnalyzer();
    const result = await instance.analyze(audio, {
      onProgress: (progress) => {
        stage = progress.stage;
        post({ type: 'progress', id, stage: progress.stage, fraction: progress.fraction });
      },
    });
    const chords: LvChordSpan[] = result.chords.map((item) => ({
      start_time: item.start_time,
      end_time: item.end_time,
      chord: item.chord,
    }));
    post({ type: 'done', id, chords, seconds: result.durationSeconds, tuning: result.tuning });
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : String(caught);
    const info = lvErrorInfo(raw, stage);
    if (info.clearCache) await clearAssetCache();
    post({ type: 'error', id, message: info.message, fatal: info.fatal });
  }
};
