// Verifies that the real accurate model (final0-v2.onnx) and the bundled small model run through
// src/beatWorker.ts in Chromium and return a usable beat map. Run: node scripts/check-beat-model.mjs
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { openBeatEval } from "./beat-eval-browser.mjs";

const root = path.resolve(import.meta.dirname, "..");
const accuratePath = path.join(root, "models-local", "final0-v2.onnx");
const audioPath = path.join(root, "models-local", "audio", "country.00032.wav");
if (!existsSync(accuratePath) || !existsSync(audioPath)) {
  console.error("Missing models-local/final0-v2.onnx or models-local/audio/country.00032.wav.");
  console.error("Run: node scripts/fetch-beat-eval.mjs");
  process.exit(1);
}

const harness = await openBeatEval();
try {
  const result = await harness.page.evaluate(async () => {
    const inspect = await window.beatEval.inspectModel("/models-local/final0-v2.onnx", 200);
    const samples = await window.beatEval.loadAudio("/models-local/audio/country.00032.wav");
    const accurate = await window.beatEval.actualWorker(samples, "/models-local/final0-v2.onnx");
    const small = await window.beatEval.actualWorker(samples, null);
    const summarize = (run) => ({
      ms: Math.round(run.ms),
      beats: run.map?.beats.length ?? null,
      bars: run.map?.bars.length ?? null,
      firstBeat: run.map?.beats[0] ?? null,
      firstBar: run.map?.bars[0] ?? null,
    });
    return { inspect, accurate: summarize(accurate), small: summarize(small) };
  });
  console.log(JSON.stringify(result, null, 2));
  const inputs = result.inspect.inputNames;
  const outputs = result.inspect.outputNames;
  const contract = inputs.length === 1 && outputs.includes("beat") && outputs.includes("downbeat");
  const accurateOk = result.accurate.beats >= 30 && result.accurate.bars >= 10;
  const smallOk = result.small.beats >= 30 && result.small.bars >= 10;
  if (!contract || !accurateOk || !smallOk) {
    console.error("Beat model check failed:", { contract, accurateOk, smallOk });
    process.exitCode = 1;
  } else {
    console.log("Beat model check passed.");
  }
} finally {
  await harness.close();
}
