/// <reference lib="webworker" />
/**
 * Optional "High quality vocals" separation. Everything heavy lives in this worker and is only
 * loaded when the singer ticks the box: onnxruntime-web, the model download and the encoder.
 */
import * as ort from 'onnxruntime-web/webgpu';
import { addWindowed, overlapSamples, planSegments, segmentWindow, SEGMENT_SAMPLES } from './aiChunks';
import { extractSource, prepareModelInput, SPEC_BINS, SPEC_FRAMES, VOCALS_INDEX } from './aiDsp';
import { MODEL_BYTES, MODEL_CACHE, MODEL_URL } from './aiModel';
import { encodeMp3 } from './mp3Encode';

export interface AiRequest {
  left: Float32Array;
  right: Float32Array;
  /** Must be 44,100: the model was trained at that rate. */
  sampleRate: number;
}

export type AiMessage =
  | { type: 'progress'; label: string; /** Position on the page's progress bar, 0 to 1. */ fraction: number }
  | { type: 'done'; mono: boolean; track: Uint8Array<ArrayBuffer>; vocals: Uint8Array<ArrayBuffer> | null }
  | { type: 'error'; code: string; message: string };

const wasmUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href;

const post = (message: AiMessage, transfer: Transferable[] = []): void => {
  (self as DedicatedWorkerGlobalScope).postMessage(message, transfer);
};

class AiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function describeFailure(error: unknown): { code: string; message: string } {
  if (error instanceof AiError) return { code: error.code, message: error.message };
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  if (error instanceof RangeError || /memory|alloc|oom|too large/i.test(text)) {
    return { code: 'W-MEM', message: 'This phone ran out of memory for the AI method.' };
  }
  return { code: 'W-AI', message: 'The AI method stopped unexpectedly.' };
}

const mb = (bytes: number): string => `${Math.round(bytes / 1e6)}`;

async function modelBytes(): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(MODEL_URL);
    if (hit) {
      post({ type: 'progress', label: 'Loading model', fraction: 0.05 });
      const buffer = await hit.arrayBuffer();
      if (buffer.byteLength === MODEL_BYTES) return buffer;
      await cache.delete(MODEL_URL); // damaged copy: fetch it again
    }
  } catch {
    cache = null; // no storage here: download each time
  }

  let response: Response;
  try {
    response = await fetch(MODEL_URL);
  } catch {
    throw new AiError('W-MODEL', 'The AI model could not be downloaded. Check your connection.');
  }
  if (!response.ok || !response.body) throw new AiError('W-MODEL', `The AI model could not be downloaded (${response.status}).`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      post({ type: 'progress', label: `Downloading model · ${mb(loaded)} of ${mb(MODEL_BYTES)} MB`, fraction: loaded / MODEL_BYTES });
    }
  } catch {
    throw new AiError('W-MODEL', 'The download of the AI model was interrupted. Check your connection.');
  }
  if (loaded !== MODEL_BYTES) throw new AiError('W-MODEL', 'The AI model download was incomplete.');
  const blob = new Blob(chunks as BlobPart[]);
  chunks.length = 0;
  if (cache) {
    try {
      await cache.put(MODEL_URL, new Response(blob, { headers: { 'Content-Length': String(MODEL_BYTES), 'Content-Type': 'application/octet-stream' } }));
    } catch {
      // storage full or blocked: the model still works for this song
    }
  }
  return blob.arrayBuffer();
}

async function createSession(bytes: ArrayBuffer, providers: string[]): Promise<ort.InferenceSession> {
  post({ type: 'progress', label: 'Starting the model', fraction: 0.97 });
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  try {
    return await ort.InferenceSession.create(new Uint8Array(bytes), {
      executionProviders: providers,
      graphOptimizationLevel: 'basic',
    });
  } catch (error) {
    const failure = describeFailure(error);
    if (failure.code === 'W-MEM') throw new AiError('W-MEM', failure.message);
    throw new AiError('W-MODEL', 'The AI model could not be started on this device.');
  }
}

function minutesLeft(startedAt: number, done: number, total: number): string {
  if (done < 1) return '';
  const seconds = ((Date.now() - startedAt) / done) * (total - done) / 1000;
  return seconds < 60 ? ' · under a minute left' : ` · about ${Math.round(seconds / 60)} min left`;
}

async function run({ left, right, sampleRate }: AiRequest): Promise<void> {
  if (sampleRate !== 44100) throw new AiError('W-AI', 'The AI method needs 44.1 kHz audio.');
  const buffer = await modelBytes();
  let session = await createSession(buffer, ['webgpu', 'wasm']);
  const total = left.length;
  const starts = planSegments(total);
  const overlap = overlapSamples();
  const vocalsLeft = new Float32Array(total);
  const vocalsRight = new Float32Array(total);
  const startedAt = Date.now();
  let usedCpuOnly = false;
  const inputName = session.inputNames[0];
  const spectrumName = session.inputNames[1];

  for (let k = 0; k < starts.length; k++) {
    post({ type: 'progress', label: `Separating vocals${minutesLeft(startedAt, k, starts.length)}`, fraction: 0.1 + 0.7 * (k / starts.length) });
    const start = starts[k];
    const valid = Math.min(SEGMENT_SAMPLES, total - start);
    const input = prepareModelInput(left.subarray(start, start + valid), right.subarray(start, start + valid));
    const feeds: Record<string, ort.Tensor> = {
      [inputName]: new ort.Tensor('float32', input.waveform, [1, 2, SEGMENT_SAMPLES]),
    };
    if (spectrumName) feeds[spectrumName] = new ort.Tensor('float32', input.spectrum, [1, 4, SPEC_BINS, SPEC_FRAMES]);
    let results: ort.InferenceSession.OnnxValueMapType;
    try {
      try {
        results = await session.run(feeds);
      } catch (error) {
        // Some phones accept WebGPU but fail while running: retry once on the slower CPU path.
        if (k > 0 || usedCpuOnly) throw error;
        await session.release();
        session = await createSession(buffer, ['wasm']);
        usedCpuOnly = true;
        results = await session.run(feeds);
      }
    } catch (error) {
      const failure = describeFailure(error);
      throw new AiError(failure.code, failure.message);
    }
    let freq: Float32Array | null = null;
    let time: Float32Array | null = null;
    for (const name of session.outputNames) {
      const tensor = results[name];
      if (tensor.dims.length === 5 && tensor.dims[2] === 4) freq = tensor.data as Float32Array;
      else if (tensor.dims.length === 4 && tensor.dims[2] === 2) time = tensor.data as Float32Array;
    }
    if (!freq || !time) throw new AiError('W-AI', 'The AI model gave an unexpected result.');
    const [vl, vr] = extractSource(freq, time, VOCALS_INDEX);
    for (const name of session.outputNames) results[name].dispose();
    const window = segmentWindow(valid, overlap, k > 0, k < starts.length - 1);
    addWindowed(vocalsLeft, start, vl, window);
    addWindowed(vocalsRight, start, vr, window);
  }
  await session.release();

  // Backing = the original minus the vocals, written into the input arrays; vocals become mono like the quick method.
  for (let i = 0; i < total; i++) {
    left[i] -= vocalsLeft[i];
    right[i] -= vocalsRight[i];
    vocalsLeft[i] = (vocalsLeft[i] + vocalsRight[i]) / 2;
  }
  const vocals = encodeMp3([vocalsLeft], sampleRate, 96, (f) => post({ type: 'progress', label: 'Saving vocals', fraction: 0.8 + f * 0.05 }));
  const track = encodeMp3([left, right], sampleRate, 128, (f) => post({ type: 'progress', label: 'Saving backing', fraction: 0.85 + f * 0.05 }));
  post({ type: 'done', mono: false, track, vocals }, [track.buffer, vocals.buffer]);
}

self.onmessage = (event: MessageEvent<AiRequest>) => {
  run(event.data).catch((error: unknown) => {
    const failure = describeFailure(error);
    post({ type: 'error', code: failure.code, message: failure.message });
  });
};
