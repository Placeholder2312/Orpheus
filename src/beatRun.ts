// Asks the beat model about a song. Loaded only when guitar mode looks for a song's beat.
import { track, untrack } from "./analysisStop";
import { MODEL_RATE, type BeatMap } from "./beatModel";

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

/** Every beat and bar start of the song, or null when the model is unsure or cannot run. */
export async function modelBeats(buffer: AudioBuffer): Promise<BeatMap | null> {
  try {
    const samples = await mono(buffer);
    const worker = new Worker(new URL("./beatWorker.ts", import.meta.url), {
      type: "module",
    });
    return await new Promise<BeatMap | null>((resolve) => {
      const done = (map: BeatMap | null): void => {
        untrack(worker);
        worker.terminate();
        resolve(map);
      };
      worker.onmessage = (event: MessageEvent<BeatMap | null>) =>
        done(event.data);
      worker.onerror = () => done(null);
      track(worker, () => resolve(null));
      window.setTimeout(() => done(null), 180000);
      worker.postMessage(samples, [samples.buffer]);
    });
  } catch {
    return null;
  }
}
