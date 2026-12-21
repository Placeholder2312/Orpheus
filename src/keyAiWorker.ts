/** Runs the neural key model off the main thread. Only loaded when a song is analysed. */
import * as ort from 'onnxruntime-web/wasm';
import { KEY_MODEL_BYTES, KEY_MODEL_CACHE, KEY_MODEL_URL } from './keyAi';

const wasmUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url).href;
const mjsUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', import.meta.url).href;

async function modelBytes(): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try {
    cache = typeof caches === 'undefined' ? null : await caches.open(KEY_MODEL_CACHE);
    const hit = await cache?.match(KEY_MODEL_URL);
    if (hit) {
      const bytes = await hit.arrayBuffer();
      if (bytes.byteLength === KEY_MODEL_BYTES) return bytes;
    }
  } catch {
    cache = null;
  }
  const response = await fetch(KEY_MODEL_URL);
  if (!response.ok) throw new Error(`model download ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== KEY_MODEL_BYTES) throw new Error('model download incomplete');
  try {
    await cache?.put(KEY_MODEL_URL, new Response(bytes.slice(0), { headers: { 'Content-Length': String(bytes.byteLength) } }));
  } catch {
    // cache full or blocked: it is just downloaded again next time
  }
  return bytes;
}

self.onmessage = async (event: MessageEvent<{ samples: Float32Array }>) => {
  try {
    const bytes = await modelBytes();
    ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] });
    const { samples } = event.data;
    const out = await session.run({ audio: new ort.Tensor('float32', samples, [1, samples.length]) });
    const probs = Array.from(out.probs.data as Float32Array);
    await session.release();
    (self as DedicatedWorkerGlobalScope).postMessage({ ok: true, probs });
  } catch (error) {
    (self as DedicatedWorkerGlobalScope).postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
  }
};
