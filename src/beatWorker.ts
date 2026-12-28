// Runs the beat model off the main thread, so the page keeps moving while a song is analysed.
import * as ort from 'onnxruntime-web/wasm';
import { findBeats } from './beatModel';

const wasmUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url).href;
const mjsUrl = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', import.meta.url).href;

self.onmessage = async (event: MessageEvent<Float32Array>) => {
  try {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create('/models/beat-small.onnx');
    try {
      const map = await findBeats(event.data, async (spec, frames) => {
        const out = await session.run({ spectrogram: new ort.Tensor('float32', spec, [1, frames, 128]) });
        return { beat: out.beat.data as Float32Array, down: out.downbeat.data as Float32Array };
      });
      self.postMessage(map);
    } finally {
      void session.release();
    }
  } catch (caught) {
    console.error('beat model', caught);
    self.postMessage(null);
  }
};
