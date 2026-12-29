// Asks the beat model about a song. Loaded only when guitar mode looks for a song's beat.
import { accurateModel } from './accurateModel';
import { track, untrack } from './analysisStop';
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

function run(
  samples: Float32Array,
  model: ArrayBuffer | null,
): Promise<BeatMap | null> {
  const worker = new Worker(new URL("./beatWorker.ts", import.meta.url), {
    type: "module",
  });
  return new Promise<BeatMap | null>((resolve) => {
    const done = (map: BeatMap | null): void => {
      untrack(worker);
      worker.terminate();
      resolve(map);
    };
    worker.onmessage = (event: MessageEvent<BeatMap | null>) =>
      done(event.data);
    worker.onerror = () => done(null);
    track(worker, () => resolve(null));
    window.setTimeout(() => done(null), 900000);
    worker.postMessage(
      { samples, model },
      model ? [samples.buffer, model] : [samples.buffer],
    );
  });
}

/** Every beat and bar start of the song, or null when the models are unsure or cannot run. The big model goes first; the small one is the fallback. */
export async function modelBeats(
  buffer: AudioBuffer,
  onStatus: (text: string) => void = () => undefined,
): Promise<BeatMap | null> {
  try {
    const samples = await mono(buffer);
    const big = await accurateModel(onStatus);
    if (big) {
      onStatus("Working on the bars…");
      const map = await run(samples.slice(), big);
      if (map) return map;
    }
    return await run(samples, null);
  } catch {
    return null;
  }
}
