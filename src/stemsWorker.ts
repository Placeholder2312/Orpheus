/// <reference lib="webworker" />
import { encodeMp3 } from './mp3Encode';
import { isEffectivelyMono, splitVocals } from './stems';

export interface StemRequest {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  split: boolean;
}

export type StemMessage =
  | { type: 'progress'; label: string; fraction: number }
  | { type: 'done'; mono: boolean; track: Uint8Array<ArrayBuffer>; vocals: Uint8Array<ArrayBuffer> | null }
  | { type: 'error'; message: string };

const post = (message: StemMessage, transfer: Transferable[] = []): void => {
  (self as DedicatedWorkerGlobalScope).postMessage(message, transfer);
};

self.onmessage = (event: MessageEvent<StemRequest>) => {
  try {
    const { left, right, sampleRate, split } = event.data;
    const mono = isEffectivelyMono(left, right);
    if (split && !mono) {
      const result = splitVocals(left, right, sampleRate, (fraction) => post({ type: 'progress', label: 'Separating vocals', fraction: fraction * 0.5 }));
      const vocals = encodeMp3([result.vocals], sampleRate, 96, (f) => post({ type: 'progress', label: 'Saving vocals', fraction: 0.5 + f * 0.2 }));
      const track = encodeMp3([result.backingLeft, result.backingRight], sampleRate, 128, (f) => post({ type: 'progress', label: 'Saving backing', fraction: 0.7 + f * 0.3 }));
      post({ type: 'done', mono: false, track, vocals }, [track.buffer, vocals.buffer]);
    } else {
      const track = encodeMp3(mono ? [left] : [left, right], sampleRate, 128, (f) => post({ type: 'progress', label: 'Preparing audio', fraction: f }));
      post({ type: 'done', mono, track, vocals: null }, [track.buffer]);
    }
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : 'Audio processing failed.' });
  }
};
