// The second way to find the bars, for when the beat model gives up (a lone guitar, no drums):
// beats from where new sound starts, and bar lines where the chords change.
import { mostly, RATE, type Heard } from './chordListen';

// ---------- beats ----------

const ONSET_HOP = 512;
const FFT = 1024;
export const ONSET_FPS = RATE / ONSET_HOP;

function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j], re[i], im[j], im[i]];
  }
  for (let size = 2; size <= n; size <<= 1) {
    const step = (-2 * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const wr = Math.cos(step * k);
      const wi = Math.sin(step * k);
      for (let a = k; a < n; a += size) {
        const b = a + size / 2;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/** How much new sound starts at each moment: all frequencies, and the bass drum / bass range alone. */
export function onsets(audio: Float32Array): { all: Float32Array; low: Float32Array } {
  const count = Math.floor(audio.length / ONSET_HOP) + 1;
  const all = new Float32Array(count);
  const low = new Float32Array(count);
  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  let last = new Float32Array(FFT / 2);
  let now = new Float32Array(FFT / 2);
  const lowBins = Math.round((150 * FFT) / RATE);
  for (let t = 0; t < count; t++) {
    for (let i = 0; i < FFT; i++) {
      re[i] = (audio[t * ONSET_HOP - FFT / 2 + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < FFT / 2; k++) {
      now[k] = Math.log(1 + 10 * Math.hypot(re[k], im[k]));
      const rise = t ? Math.max(0, now[k] - last[k]) : 0;
      all[t] += rise;
      if (k <= lowBins) low[t] += rise;
    }
    [last, now] = [now, last];
  }
  return { all, low };
}

/** Beat times in seconds (Ellis, "Beat tracking by dynamic programming", 2007). */
export function beatTimes(onset: Float32Array): number[] {
  const n = onset.length;
  const mean = onset.reduce((a, b) => a + b, 0) / (n || 1);
  const std = Math.sqrt(onset.reduce((a, b) => a + (b - mean) ** 2, 0) / (n || 1));
  if (!std) return [];
  const env = Float32Array.from(onset, (v) => (v - mean) / std);

  // Tempo: the strongest repeat between 55 and 210 bpm, leaning towards ordinary song tempos.
  const corr = (lag: number): number => {
    let sum = 0;
    for (let i = lag; i < n; i++) sum += env[i] * env[i - lag];
    return sum / Math.max(1, n - lag);
  };
  let period = 0;
  let best = -Infinity;
  for (let lag = Math.floor((60 * ONSET_FPS) / 210); lag <= Math.ceil((60 * ONSET_FPS) / 55); lag++) {
    const bpm = (60 * ONSET_FPS) / lag;
    const score = (corr(lag) + 0.5 * corr(lag * 2)) * Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    if (score > best) [best, period] = [score, lag];
  }
  if (!period) return [];

  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    let top = 0;
    for (let p = Math.max(0, t - 2 * period); p <= t - Math.round(period / 2); p++) {
      const value = score[p] - 100 * Math.log((t - p) / period) ** 2;
      if (back[t] < 0 || value > top) [top, back[t]] = [value, p];
    }
    score[t] = env[t] + (back[t] >= 0 ? Math.max(0, top) : 0);
  }
  let end = n - 1;
  for (let t = Math.max(0, n - 2 * period); t < n; t++) if (score[t] > score[end]) end = t;
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]) beats.push(t);
  beats.reverse();

  // Beats guessed through silence at either end are dropped.
  const near = (t: number): number => Math.max(...env.subarray(Math.max(0, t - 2), t + 3));
  while (beats.length && near(beats[0]) < 0) beats.shift();
  while (beats.length && near(beats[beats.length - 1]) < 0) beats.pop();
  return beats.map((t) => t / ONSET_FPS);
}

/** How many beats a chord usually lasts, ignoring the first and last (often cut short). */
function chordLength(chords: string[]): number {
  const lengths: number[] = [];
  chords.forEach((c, i) => {
    if (i && c === chords[i - 1]) lengths[lengths.length - 1]++;
    else lengths.push(1);
  });
  const inner = lengths.length > 2 ? lengths.slice(1, -1) : lengths;
  inner.sort((a, b) => a - b);
  return inner[Math.floor(inner.length / 2)] ?? 0;
}

/**
 * Where the bars start. A tracker often counts twice too fast or too slow, and chords mostly last about
 * a bar: changes every two beats mean the count is half speed, and every two bars, double. Bars then
 * start on the beats where the chords change most (helped by where the bass hits).
 */
export function barsFromChords(heard: Heard, found: number[], low: Float32Array, meter: number, end: number): { bars: number[]; bpm: number } | null {
  if (found.length < 8) return null;
  const chordsOn = (beats: number[]): string[] => beats.map((t, i) => mostly(heard, t, beats[i + 1] ?? t + (t - beats[i - 1]), end));
  const speed = (beats: number[]): number => (60 * (beats.length - 1)) / (beats[beats.length - 1] - beats[0]);
  let beats = found;
  const length = chordLength(chordsOn(beats));
  if (length && length <= meter / 2 && speed(beats) <= 90) beats = beats.flatMap((t, i) => (i + 1 < beats.length ? [t, (t + beats[i + 1]) / 2] : [t]));
  else if (length >= meter * 1.5 && speed(beats) >= 120) {
    const changes = chordsOn(beats).map((c, i, all) => (i && c !== all[i - 1] ? i % 2 : -1));
    const from = changes.filter((c) => c === 1).length > changes.filter((c) => c === 0).length ? 1 : 0;
    beats = beats.filter((_, i) => i % 2 === from);
  }
  const chords = chordsOn(beats);
  const loudest = Math.max(1e-9, ...low);
  const totals = Array.from({ length: meter }, () => 0);
  chords.forEach((c, i) => {
    const at = Math.round(beats[i] * ONSET_FPS);
    const thump = Math.max(0, ...low.subarray(Math.max(0, at - 2), at + 3)) / loudest;
    totals[i % meter] += (c && c !== chords[i - 1] ? 1 : 0) + 0.3 * thump;
  });
  const offset = totals.indexOf(Math.max(...totals));
  const bars = beats.filter((_, i) => i % meter === offset);
  // Music before the first full bar gets a bar of its own.
  if (offset && chords.slice(0, offset).some(Boolean)) bars.unshift(Math.max(0, beats[offset] - meter * (beats[1] - beats[0])));
  return bars.length > 1 ? { bars: bars.map((t) => Math.round(t * 100) / 100), bpm: Math.round(speed(beats) * 1000) / 1000 } : null;
}
