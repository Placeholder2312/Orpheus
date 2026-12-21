import { AppError } from './errors';
import { centreWindow, combineResults, type WeightedResult, KEY_MIN_SECONDS, KEY_SAMPLE_RATE, resultFromProbs } from './keyAi';
import {
  mixAndResample,
  TARGET_SAMPLE_RATE,
  type KeyAnalysisResult,
} from './keyAudio';

export interface AnalyzeAudioOptions {
  /** The set's reference pitch A4 in Hz. */
  a4?: number;
  signal?: AbortSignal;
}

function abortError(): DOMException {
  return new DOMException('Analysis cancelled.', 'AbortError');
}

function decodeContext(): AudioContext | OfflineAudioContext {
  if (typeof OfflineAudioContext !== 'undefined') {
    // Offline decoding avoids autoplay restrictions and AudioContext limits.
    return new OfflineAudioContext(1, 1, 44100);
  }
  return new AudioContext();
}

async function decodeToMono(
  bytes: ArrayBuffer,
  signal?: AbortSignal,
): Promise<{ samples: Float32Array; ai: Float32Array }> {
  if (signal?.aborted) throw abortError();
  const context = decodeContext();
  try {
    let buffer: AudioBuffer | null = await context.decodeAudioData(bytes);
    if (signal?.aborted) {
      buffer = null;
      throw abortError();
    }
    const channels: Float32Array[] = [];
    for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i));
    const samples = mixAndResample(channels, buffer.sampleRate, TARGET_SAMPLE_RATE);
    let ai: Float32Array = new Float32Array(0); // the neural model is optional: never let it break the analysis
    try {
      ai = centreWindow(mixAndResample(channels, buffer.sampleRate, KEY_SAMPLE_RATE));
    } catch {
      ai = new Float32Array(0);
    }
    // Drop the decoded buffer as soon as the small mono copy exists.
    channels.length = 0;
    buffer = null;
    return { samples, ai };
  } finally {
    if (context instanceof AudioContext) await context.close().catch(() => {});
  }
}

function analyzeInWorker(
  samples: Float32Array,
  a4: number | undefined,
  signal?: AbortSignal,
): Promise<KeyAnalysisResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('./keyAudio.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      reject(new AppError('K-WORKER', 'Audio analysis is not supported in this browser.'));
      return;
    }
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    const succeed = (result: KeyAnalysisResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => fail(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<KeyAnalysisResult>) => {
      const result = event.data;
      if (result && (result.status === 'ok' || result.status === 'inconclusive')) succeed(result);
      else fail(new AppError('K-RESULT', 'Audio analysis returned an unexpected result.'));
    };
    worker.onerror = (event) => fail(new AppError('K-RUN', event.message || 'Audio analysis failed.'));
    worker.postMessage({ samples, sampleRate: TARGET_SAMPLE_RATE, a4 }, [samples.buffer as ArrayBuffer]);
  });
}

const MODEL_TIMEOUT_MS = 60_000;

/** Neural key detection. Returns null for anything that should fall back to the chroma method. */
function analyzeWithModel(samples: Float32Array, signal?: AbortSignal): Promise<KeyAnalysisResult | null> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    if (samples.length / KEY_SAMPLE_RATE < KEY_MIN_SECONDS) return resolve(null);
    let peak = 0;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    if (peak < 1e-4) return resolve(null);
    let worker: Worker;
    try {
      worker = new Worker(new URL('./keyAiWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      return resolve(null);
    }
    const finish = (value: KeyAnalysisResult | null, error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => finish(null, abortError());
    const timer = setTimeout(() => finish(null), MODEL_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<{ ok: boolean; probs?: number[] }>) =>
      finish(event.data.ok && event.data.probs ? resultFromProbs(event.data.probs) : null);
    worker.onerror = () => finish(null);
    const copy = samples.slice();
    worker.postMessage({ samples: copy }, [copy.buffer]);
  });
}

/**
 * Decodes an audio file, resamples it to 11 kHz mono and runs the key analysis
 * in a worker. Load this module dynamically so the analysis code stays out of
 * the Set, Song and Pitch bundles.
 */
export async function analyzeAudioBytes(
  bytes: ArrayBuffer,
  options: AnalyzeAudioOptions = {},
): Promise<KeyAnalysisResult> {
  const { samples, ai } = await decodeToMono(bytes, options.signal);
  if (options.signal?.aborted) throw abortError();
  // The neural model is the main method; the older chroma method is the fallback when the
  // model cannot be downloaded or started (offline, very old phone).
  let neural: KeyAnalysisResult | null = null;
  try {
    neural = await analyzeWithModel(ai, options.signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    neural = null; // any other failure: use the chroma method
  }
  if (neural) return neural;
  return analyzeInWorker(samples, options.a4, options.signal);
}

/**
 * Analyses every recording of a song and combines them into one answer. A part that fails
 * is skipped; it only throws when none of them could be analysed.
 */
export async function analyzeParts(
  parts: readonly { bytes: ArrayBuffer; weight: number }[],
  options: AnalyzeAudioOptions = {},
): Promise<KeyAnalysisResult> {
  const done: WeightedResult[] = [];
  let failure: unknown = null;
  for (const part of parts) {
    try {
      done.push({ result: await analyzeAudioBytes(part.bytes, options), weight: part.weight });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      failure = error;
    }
  }
  if (done.length === 0) throw failure ?? new Error('Nothing to analyse.');
  return combineResults(done);
}
