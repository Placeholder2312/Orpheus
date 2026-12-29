// Times the accurate and small beat models on a four minute track in Chromium.
// Usage: node scripts/benchmark-beats.mjs [--worker]
// Writes models-local/beat-bench-output.json and prints a markdown summary.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { findChromium } from "./beat-eval-browser.mjs";

const root = path.resolve(import.meta.dirname, "..");
const local = path.join(root, "models-local");
const audio = path.join(local, "audio", "bench-240.wav");
const source = path.join(local, "audio", "country.00032.wav");
if (!existsSync(audio)) {
  if (!existsSync(source)) {
    console.error("Missing models-local/audio/country.00032.wav. Run: node scripts/fetch-beat-eval.mjs");
    process.exit(1);
  }
  mkdirSync(path.dirname(audio), { recursive: true });
  console.log("Building a four minute track with ffmpeg.");
  execFileSync("ffmpeg", ["-y", "-stream_loop", "7", "-i", source, "-t", "240", "-c:a", "pcm_s16le", audio], { stdio: "ignore" });
}
for (const file of ["final0-v2.onnx"]) {
  if (!existsSync(path.join(local, file))) {
    console.error(`Missing models-local/${file}. Run: node scripts/fetch-beat-eval.mjs`);
    process.exit(1);
  }
}
if (!existsSync(path.join(root, "public", "models", "beat-small.onnx"))) {
  console.error("Missing public/models/beat-small.onnx");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function processTreeBytes(rootPid) {
  if (process.platform !== "win32") return 0;
  try {
    const out = execFileSync(
      "powershell",
      ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress"],
      { encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    const list = [].concat(JSON.parse(out));
    const children = new Map();
    const size = new Map();
    for (const item of list) {
      size.set(item.ProcessId, item.WorkingSetSize ?? 0);
      if (!children.has(item.ParentProcessId)) children.set(item.ParentProcessId, []);
      children.get(item.ParentProcessId).push(item.ProcessId);
    }
    let total = 0;
    const queue = [rootPid];
    const seen = new Set();
    while (queue.length) {
      const id = queue.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      total += size.get(id) ?? 0;
      for (const child of children.get(id) ?? []) queue.push(child);
    }
    return total;
  } catch {
    return 0;
  }
}

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0, watch: null } });
await server.listen();
const port = server.httpServer.address().port;
const browserServer = await chromium.launchServer({ executablePath: findChromium(), headless: true });
const rootPid = browserServer.process()?.pid ?? 0;
const browser = await chromium.connect(browserServer.wsEndpoint());
const page = await browser.newPage();
page.on("pageerror", (error) => console.error("browser:", error.message));
await page.goto(`http://127.0.0.1:${port}/scripts/beat-eval.html`);
await page.waitForFunction(() => Boolean(window.beatEval));
await page.evaluate(async () => {
  window.__benchSamples = await window.beatEval.loadAudio("/models-local/audio/bench-240.wav");
});
const duration = await page.evaluate(() => window.__benchSamples.length / window.beatEval.MODEL_RATE);
const environment = {
  platform: `${os.type()} ${os.release()}`,
  cpu: os.cpus()[0]?.model ?? "unknown",
  cores: os.cpus().length,
  memoryGB: Math.round(os.totalmem() / 1024 ** 3),
  browser: await page.evaluate(() => navigator.userAgent),
  hardwareConcurrency: await page.evaluate(() => navigator.hardwareConcurrency),
  wasmThreads: 1,
  durationSeconds: Math.round(duration * 100) / 100,
};
const heap = async () =>
  page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null));

async function measure(label, action) {
  const beforeTree = processTreeBytes(rootPid);
  const beforeHeap = await heap();
  let peakTree = beforeTree;
  let done = false;
  const poller = (async () => {
    while (!done) {
      const bytes = processTreeBytes(rootPid);
      if (bytes > peakTree) peakTree = bytes;
      await sleep(1000);
    }
  })();
  const started = Date.now();
  let result;
  try {
    result = await action();
  } finally {
    done = true;
    await poller;
  }
  const wallMs = Date.now() - started;
  const afterTree = processTreeBytes(rootPid);
  const afterHeap = await heap();
  return {
    label,
    wallMs,
    result,
    memoryMB: {
      before: Math.round(beforeTree / 1048576),
      peak: Math.round(peakTree / 1048576),
      after: Math.round(afterTree / 1048576),
    },
    jsHeapMB: { before: beforeHeap, after: afterHeap },
  };
}

const models = [
  { id: "final0-v2", label: "accurate (final0-v2)", benchUrl: "/models-local/final0-v2.onnx", workerUrl: "/models-local/final0-v2.onnx" },
  { id: "small0-v2", label: "small (bundled small0-v2)", benchUrl: "/models/beat-small.onnx", workerUrl: null },
];
const results = [];
try {
  for (const model of models) {
    process.stderr.write(`Benchmarking ${model.label} ... `);
    const bench = await measure(model.id, () =>
      page.evaluate((url) => window.beatEval.bench(window.__benchSamples, url), model.benchUrl),
    );
    process.stderr.write(`${Math.round(bench.result.totalMs / 1000)} s\n`);
    let worker = null;
    if (process.argv.includes("--worker")) {
      process.stderr.write(`Running the app worker for ${model.label} ... `);
      worker = await measure(`${model.id}-worker`, () =>
        page.evaluate(async (url) => {
          const run = await window.beatEval.actualWorker(window.__benchSamples, url);
          return {
            ms: Math.round(run.ms),
            beats: run.map?.beats.length ?? null,
            bars: run.map?.bars.length ?? null,
          };
        }, model.workerUrl),
      );
      process.stderr.write(`${Math.round(worker.result.ms / 1000)} s\n`);
    }
    results.push({ model, bench, worker });
  }
} finally {
  await browser.close();
  await browserServer.close();
  await server.close();
}

const mb = (value) => `${Math.round(value)} MB`;
const seconds = (value) => `${(value / 1000).toFixed(1)} s`;
const output = { generatedAt: new Date().toISOString(), environment, results };
writeFileSync(path.join(local, "beat-bench-output.json"), JSON.stringify(output, null, 2));

console.log(`Track: ${environment.durationSeconds} s; ${environment.cpu}, ${environment.cores} cores, ${environment.memoryGB} GB RAM; headless Chromium, wasm threads 1.`);
console.log("");
console.log("| Model | Total wall clock | Model load | Spectrogram | Inference | Chunks | Peak memory | Memory after | JS heap before/after |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const { model, bench } of results) {
  const r = bench.result;
  console.log(
    `| ${model.label} | ${seconds(r.totalMs)} | ${seconds(r.sessionMs)} | ${seconds(r.spectrogramMs)} | ${seconds(r.inferenceMs)} | ${r.chunks.length} | ${mb(bench.memoryMB.peak)} | ${mb(bench.memoryMB.after)} | ${bench.jsHeapMB.before ?? "-"}/${bench.jsHeapMB.after ?? "-"} MB |`,
  );
}
console.log("");
for (const { model, bench } of results) {
  const chunks = bench.result.chunks.map((c, i) => `chunk ${i + 1}: ${c.frames} frames in ${(c.ms / 1000).toFixed(2)} s`).join("; ");
  console.log(`- ${model.label}: ${chunks}.`);
}
for (const { model, worker } of results) {
  if (worker) console.log(`- ${model.label} app worker: ${seconds(worker.result.ms)}, ${worker.result.beats} beats, ${worker.result.bars} bars, peak ${mb(worker.memoryMB.peak)}.`);
}
console.error("Wrote models-local/beat-bench-output.json");
