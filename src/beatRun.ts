// Asks the beat model about a song. Loaded only when guitar mode looks for a song's beat.
import { accurateModel } from './accurateModel';
import { track, untrack } from './analysisStop';
import { MODEL_RATE, type BeatMap, type OnPiece } from './beatModel';

async function mono(buffer: AudioBuffer): Promise<Float32Array> {
  const context = new OfflineAudioContext(
    1,
    Math.max(1, Math.ceil((buffer.length * MODEL_RATE) / buffer.sampleRate)),
    MODEL_RATE,
  );
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  return (await context.startRendering()).getChannelData(0);
}

function run(
  samples: Float32Array,
  model: ArrayBuffer | null,
  signal?: AbortSignal,
  onPiece?: OnPiece,
): Promise<BeatMap | null> {
  const worker = new Worker(new URL('./beatWorker.ts', import.meta.url), {
    type: 'module',
  });
  return new Promise<BeatMap | null>((resolve) => {
    const done = (map: BeatMap | null): void => {
      untrack(worker);
      worker.terminate();
      resolve(map);
    };
    worker.onmessage = (event: MessageEvent<BeatMap | { piece: { done: number; total: number } } | null>) => {
      const data = event.data;
      if (data && 'piece' in data) onPiece?.(data.piece.done, data.piece.total);
      else done(data);
    };
    worker.onerror = () => done(null);
    track(worker, () => resolve(null));
    signal?.addEventListener('abort', () => done(null), { once: true });
    window.setTimeout(() => done(null), 900000);
    worker.postMessage(
      { samples, model, report: Boolean(onPiece) },
      model ? [samples.buffer, model] : [samples.buffer],
    );
  });
}

export interface BeatRunOptions {
  signal?: AbortSignal;
  /** Bytes received while the accurate model downloads. */
  onProgress?: (loaded: number, total: number) => void;
  /** Called when the accurate model could not be downloaded or was the wrong size. */
  onModelError?: (error: 'download' | 'size') => void;
  /** The accurate model, already loaded. With it, only that model is used: no small-model fallback. */
  bytes?: ArrayBuffer;
  /** How far the model has listened, when `bytes` is given. */
  onPiece?: OnPiece;
}

/** Every beat and bar start of the song, or null when the models are unsure or cannot run. The big model goes first; the small one is the fallback. */
export async function modelBeats(
  buffer: AudioBuffer,
  onStatus: (text: string) => void = () => undefined,
  options: BeatRunOptions = {},
): Promise<BeatMap | null> {
  const { signal, onProgress, onModelError } = options;
  try {
    if (signal?.aborted) return null;
    const samples = await mono(buffer);
    if (signal?.aborted) return null;
    if (options.bytes) return await run(samples, options.bytes.slice(0), signal, options.onPiece);
    const big = await accurateModel({ onStatus, onProgress, signal });
    if (big.error === 'cancelled' || signal?.aborted) return null;
    if (big.bytes) {
      onStatus('Working on the bars.');
      const map = await run(samples.slice(), big.bytes);
      if (map || signal?.aborted) return map;
    } else {
      onModelError?.(big.error);
    }
    if (signal?.aborted) return null;
    onStatus('Trying the small model.');
    return await run(samples, null);
  } catch {
    return null;
  }
}
