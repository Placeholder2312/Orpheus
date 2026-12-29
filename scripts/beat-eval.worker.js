// Browser evaluation worker: loads a Beat This! ONNX model with onnxruntime-web and returns
// beat/bar maps for several post-processing variants from one inference pass.
import * as ort from "onnxruntime-web/wasm";
import { decodeBeats, predictLogits, spectrogram } from "../src/beatModel.ts";
import { detectGrid } from "../src/beats.ts";

const wasmUrl = new URL("../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", import.meta.url).href;
const mjsUrl = new URL("../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", import.meta.url).href;
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
ort.env.wasm.numThreads = 1;

const bytes = new Map();
const sessions = new Map();

export const VARIANTS = {
  production: {},
  "no-plausible": { checkPlausible: false },
  "no-trim": { trimSilence: false },
  upstream: { trimSilence: false, checkPlausible: false, minBeats: 1 },
  "threshold+0.5": { threshold: 0.5, checkPlausible: false },
  "threshold+1": { threshold: 1, checkPlausible: false },
  smoothing3: { smooth: 3, checkPlausible: false },
  smoothing5: { smooth: 5, checkPlausible: false },
};

async function getSession(url) {
  if (sessions.has(url)) return sessions.get(url);
  let data = bytes.get(url);
  if (!data) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Model fetch failed (${response.status}): ${url}`);
    data = new Uint8Array(await response.arrayBuffer());
    bytes.set(url, data);
  }
  const session = await ort.InferenceSession.create(data);
  const input = session.inputNames;
  if (input.length !== 1 || !session.outputNames.includes("beat") || !session.outputNames.includes("downbeat")) {
    throw new Error(`Unexpected beat model contract: inputs=${input.join(",")} outputs=${session.outputNames.join(",")}`);
  }
  sessions.set(url, session);
  return session;
}

self.onmessage = async (event) => {
  const { id, action, modelUrl, samples, meter = 4, frames = 200 } = event.data;
  try {
    if (action === "inspect") {
      const session = await getSession(modelUrl);
      const tensor = new ort.Tensor("float32", new Float32Array(frames * 128), [1, frames, 128]);
      const out = await session.run({ [session.inputNames[0]]: tensor });
      const outputs = {};
      for (const name of session.outputNames) outputs[name] = out[name].dims;
      self.postMessage({
        id,
        ok: true,
        result: { inputNames: session.inputNames, outputNames: session.outputNames, testedFrames: frames, outputs },
      });
      return;
    }

    if (action === "bench") {
      const sessionStarted = performance.now();
      const session = await getSession(modelUrl);
      const sessionMs = performance.now() - sessionStarted;
      const input = session.inputNames[0];
      const started = performance.now();
      const { data, frames } = spectrogram(samples);
      const spectrogramMs = performance.now() - started;
      const CHUNK = 1500;
      const BORDER = 6;
      const starts = [];
      for (let s = -BORDER; s < frames - BORDER; s += CHUNK - 2 * BORDER) starts.push(s);
      if (frames > CHUNK - 2 * BORDER) starts[starts.length - 1] = frames - (CHUNK - BORDER);
      const chunks = [];
      const inferenceStarted = performance.now();
      for (const start of starts) {
        const from = Math.max(start, 0);
        const to = Math.min(start + CHUNK, frames);
        const left = Math.max(0, -start);
        const right = Math.max(0, Math.min(BORDER, start + CHUNK - frames));
        const length = left + (to - from) + right;
        const chunk = new Float32Array(length * 128);
        chunk.set(data.subarray(from * 128, to * 128), left * 128);
        const at = performance.now();
        await session.run({ [input]: new ort.Tensor("float32", chunk, [1, length, 128]) });
        chunks.push({ frames: length, ms: Math.round((performance.now() - at) * 10) / 10 });
      }
      const inferenceMs = performance.now() - inferenceStarted;
      self.postMessage({
        id,
        ok: true,
        result: {
          inputName: input,
          frames,
          sessionMs: Math.round(sessionMs),
          spectrogramMs: Math.round(spectrogramMs),
          inferenceMs: Math.round(inferenceMs),
          totalMs: Math.round(sessionMs + spectrogramMs + inferenceMs),
          chunks,
        },
      });
      return;
    }

    if (action === "analyze") {
      const session = await getSession(modelUrl);
      const input = session.inputNames[0];
      const run = async (spec, chunkFrames) => {
        const out = await session.run({ [input]: new ort.Tensor("float32", spec, [1, chunkFrames, 128]) });
        return { beat: Float32Array.from(out.beat.data), down: Float32Array.from(out.downbeat.data) };
      };
      const started = performance.now();
      const logits = await predictLogits(samples, run);
      const inferenceMs = performance.now() - started;
      const variants = {};
      for (const [name, options] of Object.entries(VARIANTS)) {
        variants[name] = decodeBeats(logits, options);
      }
      const quickStarted = performance.now();
      const quick = detectGrid(
        { sampleRate: 22050, length: samples.length, numberOfChannels: 1, getChannelData: () => samples },
        meter,
      );
      const quickMs = performance.now() - quickStarted;
      self.postMessage({
        id,
        ok: true,
        result: { inputName: input, outputNames: session.outputNames, frames: logits.frames, inferenceMs, quickMs, quick, variants },
      });
      return;
    }
    throw new Error(`Unknown action: ${action}`);
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.stack || error) });
  }
};
