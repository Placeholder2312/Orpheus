// Asks the chord model about a song. Loaded only when guitar mode looks for a song's chords.
import { track, untrack } from "./analysisStop";
import { RATE, type Heard } from "./chordListen";

export interface Listened {
  heard: Heard;
  /** Bars found from the chords, for songs where the beat model finds none. */
  own: { bars: number[]; bpm: number } | null;
}

/** The given recordings played together, as one mono signal at the model's rate. */
async function mix(buffers: AudioBuffer[]): Promise<Float32Array> {
  const seconds = Math.max(...buffers.map((b) => b.duration));
  const context = new OfflineAudioContext(
    1,
    Math.max(1, Math.ceil(seconds * RATE)),
    RATE,
  );
  const level = context.createGain();
  level.gain.value = 1 / buffers.length;
  level.connect(context.destination);
  for (const buffer of buffers) {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(level);
    source.start();
  }
  return (await context.startRendering()).getChannelData(0);
}

/** Which chord plays when, or null when the model cannot run on this phone. */
export async function hearChords(
  buffers: AudioBuffer[],
  meter: number,
): Promise<Listened | null> {
  try {
    const samples = await mix(buffers);
    const worker = new Worker(new URL("./chordWorker.ts", import.meta.url), {
      type: "module",
    });
    return await new Promise<Listened | null>((resolve) => {
      const done = (result: Listened | null): void => {
        untrack(worker);
        worker.terminate();
        resolve(result);
      };
      worker.onmessage = (event: MessageEvent<Listened | null>) =>
        done(event.data);
      worker.onerror = () => done(null);
      track(worker, () => resolve(null));
      window.setTimeout(() => done(null), 300000);
      worker.postMessage({ audio: samples, meter }, [samples.buffer]);
    });
  } catch {
    return null;
  }
}
