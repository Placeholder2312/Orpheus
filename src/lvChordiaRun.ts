// Main-thread client for the deep LV-Chordia Worker: mixes a song, streams progress and
// hard-cancels the Worker when stopped. Results are converted to Orpheus's heard timeline.
import { track, untrack } from './analysisStop';
import {
  chordsToHeard,
  LV_RATE,
  type LvAnalyzeOutcome,
  type LvWorkerMessage,
  type LvWorkerRequest,
} from './lvChordia';

export interface LvProgressEvent {
  stage: string;
  fraction: number;
}

export interface LvAnalyzeOptions {
  signal?: AbortSignal;
  onProgress?: (progress: LvProgressEvent) => void;
  timeoutMs?: number;
}

export interface LvSession {
  analyze(buffers: readonly AudioBuffer[], options?: LvAnalyzeOptions): Promise<LvAnalyzeOutcome>;
  dispose(): void;
}

/** Harmony mix at 22050 Hz mono: the same parts and averaging as the existing chord path. */
export async function mixForLvChordia(buffers: readonly AudioBuffer[]): Promise<Float32Array> {
  const seconds = Math.max(0, ...buffers.map((buffer) => buffer.duration));
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * LV_RATE)), LV_RATE);
  const level = context.createGain();
  level.gain.value = buffers.length ? 1 / buffers.length : 1;
  level.connect(context.destination);
  for (const buffer of buffers) {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(level);
    source.start();
  }
  return (await context.startRendering()).getChannelData(0);
}

function waitAbortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new DOMException('Operation aborted', 'AbortError'));
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}

interface Active {
  id: number;
  onProgress?: (progress: LvProgressEvent) => void;
  finish: (outcome: LvAnalyzeOutcome, hardStop?: boolean) => void;
}

export function startLvChordiaSession(): LvSession {
  let worker: Worker | null = null;
  let current: Active | null = null;
  let disposed = false;
  let nextId = 1;

  const onMessage = (event: MessageEvent<LvWorkerMessage>): void => {
    const active = current;
    const message = event.data;
    if (!active || !message || message.id !== active.id) return; // ignore stale or late results
    if (message.type === 'progress') {
      active.onProgress?.({ stage: message.stage, fraction: message.fraction });
    } else if (message.type === 'done') {
      active.finish({
        status: 'done',
        heard: chordsToHeard(message.chords),
        seconds: message.seconds,
        tuning: message.tuning,
      });
    } else if (message.type === 'error') {
      active.finish({ status: 'error', message: message.message, fatal: message.fatal });
    }
  };

  const forgetWorker = (target: Worker | null): void => {
    if (!target) return;
    untrack(target);
    target.terminate();
    if (worker === target) worker = null;
  };

  const ensureWorker = (): Worker => {
    if (worker) return worker;
    const created = new Worker(new URL('./lvChordiaWorker.ts', import.meta.url), { type: 'module' });
    worker = created;
    created.onmessage = onMessage;
    created.onerror = () => {
      const active = current;
      if (worker === created) worker = null;
      untrack(created);
      created.terminate();
      active?.finish({ status: 'error', message: 'The chord model could not start.', fatal: true }, true);
    };
    track(created, () => {
      if (worker === created) worker = null;
      current?.finish({ status: 'cancelled' }, true);
    });
    return created;
  };

  function analyze(
    buffers: readonly AudioBuffer[],
    options: LvAnalyzeOptions = {},
  ): Promise<LvAnalyzeOutcome> {
    const { signal, onProgress, timeoutMs = 20 * 60 * 1000 } = options;
    if (disposed) return Promise.resolve({ status: 'error', message: 'The chord model is closed.', fatal: false });
    if (current) return Promise.resolve({ status: 'error', message: 'The chord model is busy.', fatal: false });
    if (signal?.aborted) return Promise.resolve({ status: 'cancelled' });

    return new Promise<LvAnalyzeOutcome>((resolve) => {
      let settled = false;
      let timer = 0;
      let localWorker: Worker | null = null;
      let active: Active;

      const dropWorker = (): void => {
        const target = localWorker;
        localWorker = null;
        forgetWorker(target);
      };

      const finish = (outcome: LvAnalyzeOutcome, hardStop = false): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (current === active) current = null;
        // Stop, timeout and fatal failures terminate the Worker; it may still be inside WASM inference.
        if (hardStop || outcome.status === 'cancelled' || (outcome.status === 'error' && outcome.fatal)) dropWorker();
        resolve(outcome);
      };

      const onAbort = (): void => finish({ status: 'cancelled' }, true);

      active = { id: -1, ...(onProgress ? { onProgress } : {}), finish };
      current = active;
      signal?.addEventListener('abort', onAbort, { once: true });

      void (async () => {
        let samples: Float32Array;
        try {
          samples = await waitAbortable(mixForLvChordia(buffers), signal);
        } catch {
          if (signal?.aborted) finish({ status: 'cancelled' }, true);
          else finish({ status: 'error', message: 'Could not prepare the song audio.', fatal: false });
          return;
        }
        if (settled) return;
        let created: Worker;
        try {
          created = ensureWorker();
        } catch {
          finish({ status: 'error', message: 'The chord model could not start.', fatal: true });
          return;
        }
        localWorker = created;
        const id = nextId++;
        active.id = id;
        timer = window.setTimeout(
          () => finish({ status: 'error', message: 'The chord model took too long.', fatal: false }, true),
          timeoutMs,
        );
        try {
          const request: LvWorkerRequest = { type: 'analyze', id, audio: samples };
          created.postMessage(request, [samples.buffer]);
        } catch {
          finish({ status: 'error', message: 'The chord model could not start.', fatal: true }, true);
        }
      })();
    });
  }

  function dispose(): void {
    disposed = true;
    if (current) current.finish({ status: 'cancelled' }, true);
    const leftover = worker;
    worker = null;
    forgetWorker(leftover);
  }

  return { analyze, dispose };
}
