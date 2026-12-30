// Runs the beat model off the main thread, so the page keeps moving while a song is analysed.
import * as ort from "onnxruntime-web/wasm";
import { findBeats } from "./beatModel";

const wasmUrl = new URL(
  "../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  import.meta.url,
).href;
const mjsUrl = new URL(
  "../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  import.meta.url,
).href;

self.onmessage = async (
  event: MessageEvent<{ samples: Float32Array; model: ArrayBuffer | null; report?: boolean }>,
) => {
  try {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    ort.env.wasm.numThreads = 1;
    const session = event.data.model
      ? await ort.InferenceSession.create(new Uint8Array(event.data.model))
      : await ort.InferenceSession.create("/models/beat-small.onnx");
    try {
      const input = session.inputNames;
      if (input.length !== 1 || !session.outputNames.includes("beat") || !session.outputNames.includes("downbeat")) {
        throw new Error(`Unexpected beat model contract: inputs=${input.join(",")} outputs=${session.outputNames.join(",")}`);
      }
      const map = await findBeats(event.data.samples, async (spec, frames) => {
        const out = await session.run({
          [input[0]]: new ort.Tensor("float32", spec, [1, frames, 128]),
        });
        return {
          beat: out.beat.data as Float32Array,
          down: out.downbeat.data as Float32Array,
        };
      }, event.data.report ? (done, total) => self.postMessage({ piece: { done, total } }) : undefined);
      self.postMessage(map);
    } finally {
      void session.release();
    }
  } catch (caught) {
    console.error("beat model", caught);
    self.postMessage(null);
  }
};
