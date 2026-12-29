// Evaluates Beat This! ONNX models in Chromium on the GTZAN rhythm excerpts in models-local/.
// Outputs accuracy, post-processing variant and tempo-gate tables, and writes models-local/beat-eval-output.json.
// Usage: node scripts/evaluate-beats.mjs [--legacy]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { openBeatEval } from "./beat-eval-browser.mjs";

const root = path.resolve(import.meta.dirname, "..");
const local = path.join(root, "models-local");
const tracks = JSON.parse(readFileSync(path.join(import.meta.dirname, "beat-eval-tracks.json"), "utf8"));
const required = path.join(local, "final0-v2.onnx");
if (!existsSync(required)) {
  console.error("Missing models-local/final0-v2.onnx. Run: node scripts/fetch-beat-eval.mjs");
  process.exit(1);
}
for (const track of tracks) {
  for (const file of [path.join(local, "audio", `${track.id}.wav`), path.join(local, "annotations", "gtzan-jams", `${track.id}.wav.jams`)]) {
    if (!existsSync(file)) {
      console.error(`Missing ${file}. Run: node scripts/fetch-beat-eval.mjs`);
      process.exit(1);
    }
  }
}

const models = [{ id: "final0-v2", label: "accurate final0-v2", url: "/models-local/final0-v2.onnx" }];
if (existsSync(path.join(root, "public", "models", "beat-small.onnx"))) {
  models.push({ id: "small0-v2", label: "bundled small0-v2", url: "/models/beat-small.onnx" });
}
if (process.argv.includes("--legacy") && existsSync(path.join(local, "final0.onnx"))) {
  models.push({ id: "final0-v1", label: "old final0.onnx", url: "/models-local/final0.onnx" });
}

function readJams(id) {
  const jams = JSON.parse(readFileSync(path.join(local, "annotations", "gtzan-jams", `${id}.wav.jams`), "utf8"));
  let beats = [];
  let downbeats = [];
  for (const annotation of jams.annotations) {
    if (annotation.namespace !== "beat") continue;
    const times = (annotation.data ?? []).map((item) => Number(item.time)).filter(Number.isFinite);
    const type = annotation.sandbox?.annotation_type;
    if (type === "beat") beats = times;
    if (type === "downbeat") downbeats = times;
  }
  return { beats, downbeats };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};
const gaps = (times) => times.slice(1).map((t, i) => t - times[i]);

function score(est, ref, tolerance = 0.07) {
  if (!est?.length || !ref?.length) return { f: 0, p: 0, r: 0, tp: 0 };
  const pairs = [];
  for (let i = 0; i < est.length; i++) {
    for (let j = 0; j < ref.length; j++) {
      const d = Math.abs(est[i] - ref[j]);
      if (d <= tolerance) pairs.push([d, i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const usedEst = new Set();
  const usedRef = new Set();
  let tp = 0;
  for (const [, i, j] of pairs) {
    if (usedEst.has(i) || usedRef.has(j)) continue;
    usedEst.add(i);
    usedRef.add(j);
    tp++;
  }
  const p = tp / est.length;
  const r = tp / ref.length;
  return { f: p + r ? (2 * p * r) / (p + r) : 0, p, r, tp };
}

function plausible(map) {
  if (!map?.beats?.length || !map?.bars?.length) return false;
  const beat = median(gaps(map.beats));
  const beatGaps = gaps(map.beats);
  if (beat < 0.25 || beat > 1.3) return false;
  if (beatGaps.filter((g) => Math.abs(g - beat) < beat * 0.15).length < beatGaps.length * 0.75) return false;
  const bar = median(gaps(map.bars));
  return map.bars.length >= 4 && bar > beat * 1.8 && bar < beat * 6.5;
}

function quickMap(quick, meter, duration) {
  if (!quick?.bpm) return null;
  const beat = 60 / quick.bpm;
  const beats = [];
  for (let t = quick.start; t <= duration + 1e-6; t += beat) beats.push(t);
  const bars = beats.filter((_, i) => i % meter === 0);
  return { beats, bars };
}

function gateAccepts(map, quick) {
  if (!map) return false;
  const gap = median(gaps(map.beats));
  if (!gap) return false;
  const ratio = quick ? 60 / gap / quick.bpm : 1;
  return [1, 2, 0.5, 1.5, 2 / 3].some((r) => Math.abs(ratio / r - 1) < 0.08);
}

const fixed = (value, digits = 3) => value.toFixed(digits);
const percent = (value) => `${(value * 100).toFixed(0)}%`;
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

const harness = await openBeatEval();
const records = [];
try {
  for (const track of tracks) {
    process.stderr.write(`Evaluating ${track.id} ... `);
    const result = await harness.page.evaluate(
      async ({ audioUrl, meter, modelList }) => {
        const samples = await window.beatEval.loadAudio(audioUrl);
        const out = { duration: samples.length / window.beatEval.MODEL_RATE, models: {} };
        for (const model of modelList) {
          out.models[model.id] = await window.beatEval.analyze(samples, model.url, meter);
        }
        return out;
      },
      {
        audioUrl: `/models-local/audio/${track.id}.wav`,
        meter: track.meter,
        modelList: models.map(({ id, url }) => ({ id, url })),
      },
    );
    process.stderr.write(`done (${Math.round(Math.max(...Object.values(result.models).map((m) => m.inferenceMs)))} ms)\n`);
    for (const model of models) {
      records.push({
        id: track.id,
        meter: track.meter,
        bpm: track.bpm,
        note: track.note,
        model: model.id,
        duration: result.duration,
        annotation: readJams(track.id),
        ...result.models[model.id],
      });
    }
  }
} finally {
  await harness.close();
}

// ---- Accuracy by model (production post-processing) ----
const lines = [];
lines.push("## Accuracy by model (production post-processing, tolerance 70 ms)");
lines.push("");
lines.push("| Model | Map returned | Beat F (all 8) | Beat F (returned) | Beat P | Beat R | Downbeat F (all 8) | Downbeat F (returned) | Downbeat P | Downbeat R |");
lines.push("|---|---|---|---|---|---|---|---|---|---|");
const modelSummaries = {};
for (const model of models) {
  const rows = records.filter((r) => r.model === model.id);
  const scored = rows.map((r) => {
    const map = r.variants.production;
    const b = score(map?.beats ?? [], r.annotation.beats);
    const d = score(map?.bars ?? [], r.annotation.downbeats);
    return { r, map, b, d };
  });
  const returned = scored.filter((s) => s.map);
  const summary = {
    returned: returned.length,
    beatFAll: mean(scored.map((s) => s.b.f)),
    beatFReturned: mean(returned.map((s) => s.b.f)),
    beatP: mean(scored.map((s) => s.b.p)),
    beatR: mean(scored.map((s) => s.b.r)),
    downFAll: mean(scored.map((s) => s.d.f)),
    downFReturned: mean(returned.map((s) => s.d.f)),
    downP: mean(scored.map((s) => s.d.p)),
    downR: mean(scored.map((s) => s.d.r)),
  };
  modelSummaries[model.id] = summary;
  lines.push(
    `| ${model.label} | ${summary.returned}/${rows.length} | ${fixed(summary.beatFAll)} | ${fixed(summary.beatFReturned)} | ${fixed(summary.beatP)} | ${fixed(summary.beatR)} | ${fixed(summary.downFAll)} | ${fixed(summary.downFReturned)} | ${fixed(summary.downP)} | ${fixed(summary.downR)} |`,
  );
}
lines.push("");
lines.push("Per track (production post-processing; `null` means the map was rejected by the plausibility check):");
lines.push("");
lines.push("| Track | Meter | Model | Beats found/ref | Beat F | Beat P | Beat R | Bars found/ref | Downbeat F | Median BPM | Inference ms |");
lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of records) {
  const map = r.variants.production;
  const b = score(map?.beats ?? [], r.annotation.beats);
  const d = score(map?.bars ?? [], r.annotation.downbeats);
  const bpm = map?.beats?.length > 1 ? 60 / median(gaps(map.beats)) : 0;
  lines.push(
    `| ${r.id} | ${r.meter}/4 | ${r.model} | ${map ? `${map.beats.length}/${r.annotation.beats.length}` : `null/${r.annotation.beats.length}`} | ${fixed(b.f)} | ${fixed(b.p)} | ${fixed(b.r)} | ${map ? `${map.bars.length}/${r.annotation.downbeats.length}` : `null/${r.annotation.downbeats.length}`} | ${fixed(d.f)} | ${bpm ? bpm.toFixed(1) : "-"} | ${Math.round(r.inferenceMs)} |`,
  );
}

// ---- Post-processing variants on the accurate model ----
lines.push("");
lines.push("## Post-processing variants on final0-v2 (each scored on all 8 tracks; null counts as 0)");
lines.push("");
lines.push("Production is threshold 0, no smoothing, silence trim on, no plausibility filter.");
lines.push("");
lines.push("| Variant | Maps returned | Beat F | Beat P | Beat R | Downbeat F | Downbeat P | Downbeat R |");
lines.push("|---|---|---|---|---|---|---|---|");
const accurateRows = records.filter((r) => r.model === "final0-v2");
const variantNames = Object.keys(accurateRows[0].variants);
for (const name of variantNames) {
  const scored = accurateRows.map((r) => {
    const map = r.variants[name];
    return { map, b: score(map?.beats ?? [], r.annotation.beats), d: score(map?.bars ?? [], r.annotation.downbeats) };
  });
  lines.push(
    `| ${name} | ${scored.filter((s) => s.map).length}/8 | ${fixed(mean(scored.map((s) => s.b.f)))} | ${fixed(mean(scored.map((s) => s.b.p)))} | ${fixed(mean(scored.map((s) => s.b.r)))} | ${fixed(mean(scored.map((s) => s.d.f)))} | ${fixed(mean(scored.map((s) => s.d.p)))} | ${fixed(mean(scored.map((s) => s.d.r)))} |`,
  );
}

// ---- Tempo gate ----
lines.push("");
lines.push("## Old tempo gate: model tempo vs quick onset grid");
lines.push("");
lines.push("The old gate used the model map only when `model BPM / quick BPM` was within 8% of 1, 2, 0.5, 1.5 or 2/3. The app now drops that gate and keeps the quick grid only as a fallback.");
lines.push("");
lines.push("| Track | Meter | Quick BPM | Model BPM | Ratio | Gate | Model Beat F | Quick Beat F | Gated Beat F | Model Down F | Quick Down F | Gated Down F |");
lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
const gateRows = [];
for (const track of tracks) {
  const accurate = records.find((r) => r.id === track.id && r.model === "final0-v2");
  const modelMap = accurate.variants.production ?? null;
  const meter = track.meter;
  const quick = quickMap(accurate.quick, meter, accurate.duration);
  const accepted = gateAccepts(modelMap, accurate.quick);
  const modelBpm = modelMap?.beats?.length > 1 ? 60 / median(gaps(modelMap.beats)) : 0;
  const quickBpm = accurate.quick?.bpm ?? 0;
  const ratio = modelBpm && quickBpm ? modelBpm / quickBpm : 0;
  const mb = score(modelMap?.beats ?? [], accurate.annotation.beats);
  const md = score(modelMap?.bars ?? [], accurate.annotation.downbeats);
  const qb = score(quick?.beats ?? [], accurate.annotation.beats);
  const qd = score(quick?.bars ?? [], accurate.annotation.downbeats);
  const gated = accepted ? modelMap : quick;
  const gb = score(gated?.beats ?? [], accurate.annotation.beats);
  const gd = score(gated?.bars ?? [], accurate.annotation.downbeats);
  gateRows.push({ track, accepted, modelMap, quick, mb, md, qb, qd, gb, gd, modelBpm, quickBpm, ratio });
  lines.push(
    `| ${track.id} | ${meter}/4 | ${quickBpm ? quickBpm.toFixed(1) : "-"} | ${modelBpm ? modelBpm.toFixed(1) : "-"} | ${ratio ? ratio.toFixed(2) : "-"} | ${accepted ? "accept" : "reject"} | ${fixed(mb.f)} | ${fixed(qb.f)} | ${fixed(gb.f)} | ${fixed(md.f)} | ${fixed(qd.f)} | ${fixed(gd.f)} |`,
  );
}
lines.push("");
const accepted = gateRows.filter((r) => r.accepted).length;
const summaryRow = (label, pick) => {
  const rows = gateRows.map(pick);
  lines.push(
    `- ${label}: gate accepts ${accepted}/8; mean Beat F model-only ${fixed(mean(rows.map((r) => r.mb.f)))}, quick-only ${fixed(mean(rows.map((r) => r.qb.f)))}, gated ${fixed(mean(rows.map((r) => r.gb.f)))}; mean Downbeat F model-only ${fixed(mean(rows.map((r) => r.md.f)))}, quick-only ${fixed(mean(rows.map((r) => r.qd.f)))}, gated ${fixed(mean(rows.map((r) => r.gd.f)))}.`,
  );
};
summaryRow("All 8 tracks", (r) => r);
const rejected = gateRows.filter((r) => !r.accepted);
if (rejected.length) {
  lines.push(
    `- Rejected tracks (${rejected.map((r) => `${r.track.id}: model F ${fixed(r.mb.f)} vs quick F ${fixed(r.qb.f)}`).join("; ")}).`,
  );
}

console.log(lines.join("\n"));
const output = {
  generatedAt: new Date().toISOString(),
  userAgent: await (async () => {
    // browser is closed by now; the version is kept only for the JSON record
    return "headless Chromium via playwright-core";
  })(),
  models,
  modelSummaries,
  records: records.map(({ annotation, ...rest }) => ({ ...rest, annotation })),
};
writeFileSync(path.join(local, "beat-eval-output.json"), JSON.stringify(output, null, 2));
console.error(`Wrote models-local/beat-eval-output.json`);
