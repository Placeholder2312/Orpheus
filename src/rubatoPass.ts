// Runs the fast Rubato chord pass for one song in a Worker and publishes committed changes.
import { track, untrack } from './analysisStop';
import type { RubatoWorkerMessage } from './rubatoWorker';

export const RUBATO_RATE = 16000;

export type RubatoPassOutcome =
  | {
      status: 'done';
      heard: [number, string][];
      provider: string;
      timing: Record<string, number>;
      seconds: number;
    }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

export interface RubatoPassOptions {
  buffers: AudioBuffer[];
  onCommitted?: (heard: [number, string][]) => void;
  onProgress?: (done: number) => void;
  onReady?: (info: { provider: string; timing: Record<string, number> }) => void;
}

export interface RubatoPass {
  promise: Promise<RubatoPassOutcome>;
  cancel(): void;
}

/** The same harmony mix policy as the chord path, mono at 16 kHz for Rubato. */
export async function mixForRubato(buffers: AudioBuffer[]): Promise<Float32Array> {
  const seconds = Math.max(0, ...buffers.map((buffer) => buffer.duration));
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * RUBATO_RATE)), RUBATO_RATE);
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

export function startRubatoPass({ buffers, onCommitted, onProgress, onReady }: RubatoPassOptions): RubatoPass {
  let cancelled = false;
  let settled = false;
  let worker: Worker | null = null;
  let timer = 0;
  let finish: (outcome: RubatoPassOutcome) => void = () => undefined;
  const promise = new Promise<RubatoPassOutcome>((resolve) => {
    finish = (outcome) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (worker) {
        untrack(worker);
        worker.terminate();
        worker = null;
      }
      resolve(outcome);
    };
  });

  const cancel = (): void => {
    cancelled = true;
    finish({ status: 'cancelled' });
  };

  void (async () => {
    try {
      const audio = await mixForRubato(buffers);
      if (cancelled) {
        finish({ status: 'cancelled' });
        return;
      }
      const created = new Worker(new URL('./rubatoWorker.ts', import.meta.url), { type: 'module' });
      worker = created;
      track(created, cancel);
      timer = window.setTimeout(
        () => finish({ status: 'error', message: 'The chord model took too long.' }),
        20 * 60 * 1000,
      );
      const done = (outcome: RubatoPassOutcome): void => {
        finish(outcome);
      };
      created.onmessage = (event: MessageEvent<RubatoWorkerMessage>) => {
        if (settled) return;
        const message = event.data;
        if (message.type === 'ready') {
          onReady?.({ provider: message.provider, timing: message.timing });
          onProgress?.(0);
        } else if (message.type === 'progress' && !cancelled) {
          onProgress?.(message.done);
        } else if (message.type === 'committed' && !cancelled) {
          onCommitted?.(message.heard);
        } else if (message.type === 'done') {
          done({
            status: 'done',
            heard: message.heard,
            provider: message.provider,
            timing: message.timing,
            seconds: message.seconds,
          });
        } else if (message.type === 'error') {
          done({ status: 'error', message: message.message });
        }
      };
      created.onerror = () => done({ status: 'error', message: 'The chord model stopped.' });
      created.postMessage({ type: 'run', audio }, [audio.buffer]);
    } catch (caught) {
      finish({ status: 'error', message: caught instanceof Error ? caught.message : 'Could not run the chord model.' });
    }
  })();

  return { promise, cancel };
}
