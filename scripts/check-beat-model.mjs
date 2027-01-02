// Verifies that both production ONNX models run through src/beatWorker.ts in Chromium.
// Each model gets a fresh browser page so the 83 MB model and WASM memory can be released.
import path from "node:path";
import process from "node:process";
import { openBeatEval } from "./beat-eval-browser.mjs";

const root = path.resolve(import.meta.dirname, "..");
const audioPath = path.join(root, "models-local", "audio", "country.00032.wav");
if (!audioPath) throw new Error("Missing reference audio.");

async function check(label, modelUrl) {
  const harness = await openBeatEval();
  try {
    const result = await harness.page.evaluate(async (url) => {
      const samples = await window.beatEval.loadAudio("/models-local/audio/country.00032.wav");
      const run = await window.beatEval.actualWorker(samples, url);
      return {
        ms: Math.round(run.ms),
        beats: run.map?.beats.length ?? null,
        bars: run.map?.bars.length ?? null,
        firstBeat: run.map?.beats[0] ?? null,
        firstBar: run.map?.bars[0] ?? null,
      };
    }, modelUrl);
    console.log(label, JSON.stringify(result));
    if ((result.beats ?? 0) < 30 || (result.bars ?? 0) < 10) {
      throw new Error(`${label} worker did not return a usable beat map.`);
    }
    return result;
  } finally {
    await harness.close();
  }
}

const accuratePath = path.join(root, "models-local", "final0-v2.onnx");
const { existsSync } = await import("node:fs");
if (!existsSync(accuratePath) || !existsSync(audioPath)) {
  console.error("Missing models-local/final0-v2.onnx or country.00032.wav. Run scripts/fetch-beat-eval.mjs.");
  process.exit(1);
}

await check("accurate final0-v2", "/models-local/final0-v2.onnx");
await check("bundled small0-v2", null);
console.log("Both actual beat workers passed.");
