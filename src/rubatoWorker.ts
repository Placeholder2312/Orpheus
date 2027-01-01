// Runs the complete Rubato browser engine off the main thread, streaming bounded 200 ms chunks.
// Assets are read from browser-local IndexedDB only; weights never come from the network.
/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu';
import { Engine } from './rubatoEngine';
import { verifyRubatoBundle } from './rubatoBundle';
import { getRubatoAsset, markRubatoDamaged } from './rubatoStore';

const wasmUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href;
const mjsUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs', import.meta.url).href;
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
ort.env.wasm.numThreads = 1;

export interface RubatoWorkerRequest {
  type: 'run';
  audio: Float32Array;
}
export type RubatoWorkerMessage =
  | { type: 'loading' }
  | { type: 'ready'; provider: string; timing: Record<string, number>; bundle: string }
  | { type: 'progress'; done: number }
  | { type: 'committed'; heard: [number, string][] }
  | { type: 'done'; heard: [number, string][]; provider: string; timing: Record<string, number>; seconds: number; frames: number }
  | { type: 'error'; message: string };

const CHUNK = 3200; // 200 ms at 16 kHz

const realFetch = self.fetch.bind(self);
(self as unknown as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('idb://rubato/')) {
    const name = url.slice('idb://rubato/'.length);
    try {
      const bytes = await getRubatoAsset(name);
      if (!bytes) return new Response('Missing ' + name, { status: 404 });
      const type = name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      return new Response(bytes, { status: 200, headers: { 'content-type': type } });
    } catch {
      return new Response('Could not read ' + name, { status: 500 });
    }
  }
  return realFetch(input, init);
}) as typeof fetch;

const post = (message: RubatoWorkerMessage): void => {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message);
};

self.onmessage = async (event: MessageEvent<RubatoWorkerRequest>) => {
  if (event.data?.type !== 'run') return;
  const audio = event.data.audio;
  try {
    post({ type: 'loading' });
    const verified = await verifyRubatoBundle();
    if (!verified.ok) {
      await markRubatoDamaged().catch(() => undefined);
      post({ type: 'error', message: verified.message });
      return;
    }
    // auto starts CPU/WASM and times WebGPU when available, keeping whichever is faster.
    const engine = await Engine.load(ort, 'idb://rubato/', { provider: 'auto' });
    engine.reset();
    post({
      type: 'ready',
      provider: engine.provider,
      timing: engine.timing ?? {},
      bundle: engine.meta?.bundle ?? 'v13',
    });
    const heard: [number, string][] = [];
    let last: string | null = null;
    for (let offset = 0; offset < audio.length; offset += CHUNK) {
      const part = audio.subarray(offset, Math.min(audio.length, offset + CHUNK));
      const events = await engine.push(part);
      let changed = false;
      for (const item of events) {
        if (!item.beat_name || typeof item.beat_name !== 'string') continue;
        // Orpheus stores no-chord as an empty name, never as a fake chord.
        const name = item.beat_name === 'N.C.' ? '' : item.beat_name;
        if (name === last) continue;
        last = name;
        // beat_t0 is already backdated for the model's 120 ms delay: use it as given.
        heard.push([Number(item.beat_t0) || 0, name]);
        changed = true;
      }
      if (changed) post({ type: 'committed', heard: heard.slice() });
      const chunk = Math.floor(offset / CHUNK);
      if (chunk % 10 === 0 || offset + CHUNK >= audio.length) {
        post({ type: 'progress', done: Math.min(1, (offset + part.length) / Math.max(1, audio.length)) });
      }
    }
    if (heard.length === 0) post({ type: 'committed', heard: [] });
    post({
      type: 'done',
      heard: heard.slice(),
      provider: engine.provider,
      timing: engine.timing ?? {},
      seconds: audio.length / engine.sampleRate,
      frames: engine.nFrames,
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    post({ type: 'error', message });
  }
};
