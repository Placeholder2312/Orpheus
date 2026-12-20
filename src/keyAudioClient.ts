import { AppError } from './errors';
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

async function decodeToMono(bytes: ArrayBuffer, signal?: AbortSignal): Promise<Float32Array> {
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
    // Drop the decoded buffer as soon as the small mono copy exists.
    channels.length = 0;
    buffer = null;
    return samples;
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

/**
 * Decodes an audio file, resamples it to 11 kHz mono and runs the key analysis
 * in a worker. Load this module dynamically so the analysis code stays out of
 * the Set, Song and Pitch bundles.
 */
export async function analyzeAudioBytes(
  bytes: ArrayBuffer,
  options: AnalyzeAudioOptions = {},
): Promise<KeyAnalysisResult> {
  const samples = await decodeToMono(bytes, options.signal);
  if (options.signal?.aborted) throw abortError();
  return analyzeInWorker(samples, options.a4, options.signal);
}
