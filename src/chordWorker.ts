// Runs the chord model off the main thread, so the page keeps moving while a song is heard.
import * as ort from 'onnxruntime-web/wasm';
import { barsFromChords, beatTimes, onsets } from './chordBeats';
import { BINS, listen, RATE, WINDOW } from './chordListen';

const wasmUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url).href;
const mjsUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', import.meta.url).href;

self.onmessage = async (event: MessageEvent<{ audio: Float32Array; meter: number }>) => {
  const { audio, meter } = event.data;
  try {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create('/models/btc-majmin.onnx');
    try {
      const heard = await listen(audio, async (window) => {
        const out = await session.run({ cqt: new ort.Tensor('float32', window, [1, WINDOW, BINS]) });
        return out.logits.data as Float32Array;
      });
      const { all, low } = onsets(audio);
      self.postMessage({ heard, own: barsFromChords(heard, beatTimes(all), low, meter, audio.length / RATE) });
    } finally {
      void session.release();
    }
  } catch (caught) {
    console.error('chord model', caught);
    self.postMessage(null);
  }
};
