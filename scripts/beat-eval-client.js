// Main-thread side of the beat evaluation harness (served by Vite during scripts/*.mjs runs).
const MODEL_RATE = 22050;
const worker = new Worker(new URL("./beat-eval.worker.js", import.meta.url), { type: "module" });
let sequence = 0;
const pending = new Map();

worker.onmessage = (event) => {
  const { id, ok, result, error } = event.data;
  const item = pending.get(id);
  if (!item) return;
  pending.delete(id);
  if (ok) item.resolve(result);
  else item.reject(new Error(error));
};
worker.onerror = (event) => {
  const error = new Error(event.message || "Evaluation worker failed");
  for (const item of pending.values()) item.reject(error);
  pending.clear();
};

function ask(action, payload) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, action, ...payload });
  });
}

async function loadAudio(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Audio fetch failed (${response.status}): ${url}`);
  const context = new AudioContext();
  let decoded;
  try {
    decoded = await context.decodeAudioData(await response.arrayBuffer());
  } finally {
    await context.close();
  }
  const length = Math.max(1, Math.ceil((decoded.length * MODEL_RATE) / decoded.sampleRate));
  const offline = new OfflineAudioContext(1, length, MODEL_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0).slice();
}

async function analyze(samples, modelUrl, meter = 4) {
  return ask("analyze", { samples: samples.slice(), modelUrl, meter });
}

async function actualWorker(samples, modelUrl) {
  const model = modelUrl ? await (await fetch(modelUrl)).arrayBuffer() : null;
  const local = new Worker(new URL("../src/beatWorker.ts", import.meta.url), { type: "module" });
  const started = performance.now();
  try {
    const map = await new Promise((resolve, reject) => {
      local.onmessage = (event) => resolve(event.data);
      local.onerror = (event) => reject(new Error(event.message || "beatWorker failed"));
      const copy = samples.slice();
      local.postMessage({ samples: copy, model }, model ? [copy.buffer, model] : [copy.buffer]);
    });
    return { map, ms: performance.now() - started };
  } finally {
    local.terminate();
  }
}

async function inspectModel(modelUrl, frames = 200) {
  return ask("inspect", { modelUrl, frames });
}

async function bench(samples, modelUrl) {
  return ask("bench", { samples: samples.slice(), modelUrl });
}

window.beatEval = { MODEL_RATE, loadAudio, analyze, actualWorker, inspectModel, bench };
document.getElementById("ready").textContent = "Evaluation harness ready";
