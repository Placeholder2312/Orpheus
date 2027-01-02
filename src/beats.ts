// Finds the tempo and where each bar starts, so the chord page can follow the music.
// A song is saved as {bpm, start}: `start` is the time of the first beat of the first bar.
import { mergeGrid, type AnalysisGrid } from './analysisSchema';

export const METERS = [3, 4, 6] as const;
export interface Grid extends AnalysisGrid {
  /** Where every bar starts, when the beat model found them (it follows a band that speeds up or slows down). */
  bars?: number[];
  /** Beats in a bar, as the beat model counted them. */
  meter?: number;
  /** Which generation of beat finding made this (BEAT_MODEL is the current, accurate one); older or missing means redo. */
  model?: number;
  /** Set once a person has corrected it by hand (tap, longer/shorter, Bar 1), so a batch redo leaves it alone. */
  by?: 'hand';
  /** The audio this automatic grid was made from; hand grids are kept regardless. */
  audioSignature?: string;
}

/** The current accurate beat model (Beat This! final0 v2). Grids made by older ones are redone by Process songs. */
export const BEAT_MODEL = 2;

/** Whether Process songs should (re)do this grid: none yet, or made by an older model and never corrected by hand. */
export const needsBeat = (grid: Grid | null | undefined): boolean => !grid || (grid.by !== 'hand' && grid.model !== BEAT_MODEL);

const HOP_PER_SECOND = 100;
type Audio = Pick<AudioBuffer, 'sampleRate' | 'length' | 'numberOfChannels' | 'getChannelData'>;

/** One number per 10 ms saying how much new sound arrived (bass and treble counted separately). */
function onsets(buffer: Audio): { env: Float32Array } {
  const hop = Math.max(1, Math.round(buffer.sampleRate / HOP_PER_SECOND));
  const frames = Math.floor(buffer.length / hop);
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
  const low = new Float32Array(frames);
  const high = new Float32Array(frames);
  const a = (2 * Math.PI * 150) / buffer.sampleRate;
  let lp = 0;
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    let l = 0;
    let h = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      let x = 0;
      for (const data of channels) x += data[i];
      lp += a * (x - lp);
      const d = x - prev;
      prev = x;
      l += lp * lp;
      h += d * d;
    }
    low[f] = Math.sqrt(l / hop);
    high[f] = Math.sqrt(h / hop);
  }
  const env = new Float32Array(frames);
  for (const band of [low, high]) {
    let mean = 0;
    for (let f = 0; f < frames; f++) mean += band[f];
    mean = mean / Math.max(1, frames) || 1;
    for (let f = 1; f < frames; f++) env[f] += Math.max(0, Math.log1p(10 * (band[f] / mean)) - Math.log1p(10 * (band[f - 1] / mean)));
  }
  // Keep only what stands out from the last half second.
  const flat = new Float32Array(frames);
  let sum = 0;
  for (let f = 0; f < frames; f++) {
    sum += env[f];
    if (f >= 50) sum -= env[f - 50];
    flat[f] = Math.sqrt(Math.max(0, env[f] - sum / Math.min(f + 1, 50)));
  }
  return { env: flat };
}

/** How strongly the onsets line up with beats every `period` frames starting at `phase`. */
function comb(env: Float32Array, period: number, phase: number): number {
  let total = 0;
  for (let x = phase; x < env.length - 1; x += period) {
    const i = Math.round(x);
    total += Math.max(env[i - 1] ?? 0, env[i] ?? 0, env[i + 1] ?? 0);
  }
  return total;
}

/** Tempo, then where the beats fall, then which beat starts a bar. Null when there is no clear pulse. */
export function detectGrid(buffer: Audio, meter: number): Grid | null {
  const { env } = onsets(buffer);
  const n = env.length;
  if (n < 600) return null;

  // Tempo: the spacing whose beats land on the strongest onsets, favouring everyday tempos.
  let period = 0;
  let best = 0;
  // Twenty seconds from the middle is enough, and a short stretch cannot drift out of step.
  const from = Math.max(0, Math.min(n - 2000, Math.floor(n / 2) - 1000));
  const middle = env.subarray(from, from + 2000);
  for (let lag = 30; lag <= 120; lag *= 1.001) {
    let top = 0;
    for (let p = 0; p < lag; p += 1) top = Math.max(top, comb(middle, lag, p));
    const bpm = (60 * HOP_PER_SECOND) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.8) ** 2);
    const score = (top / (middle.length / lag)) * prior;
    if (score > best) {
      best = score;
      period = lag;
    }
  }
  if (!period || best <= 0) return null;

  // Fine tempo and where the beats fall.
  let top = -1;
  let tempo = period;
  let phase = 0;
  for (let t = period * 0.996; t <= period * 1.004; t += period * 0.00005) {
    for (let p = 0; p < t; p += 1) {
      const score = comb(env, t, p);
      if (score > top) {
        top = score;
        tempo = t;
        phase = p;
      }
    }
  }
  for (let p = phase - 1; p <= phase + 1; p += 0.25) {
    const score = comb(env, tempo, p);
    if (score > top) {
      top = score;
      phase = p;
    }
  }

  // Which beat opens the bar: the one that is strongest most often.
  const strength = new Float32Array(meter);
  const count = new Float32Array(meter);
  const at = (k: number): number => {
    const i = Math.round(phase + k * tempo);
    return Math.max(env[i - 1] ?? 0, env[i] ?? 0, env[i + 1] ?? 0);
  };
  const beats = Math.floor((n - 2 - phase) / tempo);
  for (let k = 0; k < beats; k++) {
    strength[k % meter] += at(k);
    count[k % meter]++;
  }
  let down = 0;
  for (let j = 1; j < meter; j++) if (strength[j] / count[j] > strength[down] / count[down]) down = j;

  // Bar 1 is the first bar that really has music in it.
  const bar = strength[down] / count[down];
  let first = down;
  while (first < beats && at(first) < 0.3 * bar) first += meter;
  const seconds = (phase + first * tempo) / HOP_PER_SECOND;
  return { bpm: Math.round(((60 * HOP_PER_SECOND) / tempo) * 1000) / 1000, start: Math.round(seconds * 100) / 100 };
}

/**
 * Songs keep one meter, so the downbeats should fall every m-th beat. The model sometimes drops one, adds an extra,
 * or starts counting from the wrong beat. This picks the meter and the starting beat that the model's downbeats
 * agree with most, then lays bars evenly on the beats from there. If they agree with no steady count (a song that
 * changes meter), the model's own bars are kept.
 */
export function regularBars(map: { beats: number[]; bars: number[] }): number[] {
  const { beats, bars } = map;
  if (beats.length < 8 || bars.length < 3) return bars;
  const gaps = beats.slice(1).map((time, i) => time - beats[i]).sort((a, b) => a - b);
  const beat = gaps[Math.floor(gaps.length / 2)];
  if (!(beat > 0)) return bars;
  // which beat each model downbeat sits on
  const marked = new Set<number>();
  let search = 0;
  for (const bar of bars) {
    while (search + 1 < beats.length && Math.abs(beats[search + 1] - bar) <= Math.abs(beats[search] - bar)) search++;
    if (Math.abs(beats[search] - bar) <= beat * 0.35) marked.add(search);
  }
  if (marked.size < 3) return bars;
  const own = Math.round((bars[bars.length - 1] - bars[0]) / (bars.length - 1) / beat);
  let best = { score: 0, meter: 0, phase: 0 };
  for (const meter of [2, 3, 4, 6]) {
    for (let phase = 0; phase < meter; phase++) {
      let hits = 0;
      for (const index of marked) if (index % meter === phase) hits++;
      const slots = Math.ceil((beats.length - phase) / meter);
      // like an F-score: the downbeats that agree, against all the model's and all the bars this count would make
      let score = (2 * hits) / (marked.size + slots);
      if (meter === own) score += 0.03;
      else if (meter === 4) score += 0.01;
      if (score > best.score) best = { score, meter, phase };
    }
  }
  const agree = [...marked].filter((index) => index % best.meter === best.phase).length / marked.size;
  if (!best.meter || agree < 0.7) return bars;
  const first = Math.min(...marked);
  const out: number[] = [];
  for (let i = best.phase; i < beats.length; i += best.meter) if (i >= first - best.meter / 2) out.push(beats[i]);
  // a last model bar the beats do not reach is kept
  for (const bar of bars) if (bar > out[out.length - 1] + beat * 0.5 * best.meter) out.push(bar);
  return out.length >= 3 ? out : bars;
}

/** Turns the beat model's beats and downbeats into a saved grid. Bars keep their own times, so tempo changes carry through. */
export function gridFromModel(
  map: { beats: number[]; bars: number[] },
  fallbackMeter = 4,
): Grid | null {
  if (map.beats.length < 2 || !map.bars.length) return null;
  map = { beats: map.beats, bars: regularBars(map) };
  const middle = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  const gap = (times: number[]): number =>
    middle(times.slice(1).map((time, i) => time - times[i]));
  const beat = gap(map.beats);
  if (!(beat > 0)) return null;
  const beats = Math.round(gap(map.bars) / beat);
  const bars = map.bars.map((time) => Math.round(time * 100) / 100);
  return {
    bpm: Math.round((60 / beat) * 1000) / 1000,
    start: bars[0],
    bars,
    meter: (METERS as readonly number[]).includes(beats) ? beats : fallbackMeter,
  };
}

const KEY = 'orpheus.grids';
function readAll(): Record<string, Grid> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Grid>;
  } catch {
    return {};
  }
}
export const readGrid = (id: string): Grid | null => readAll()[id] ?? null;
/** Saves a grid unless it would overwrite a hand-corrected one or a better automatic result. Returns whether it was saved. */
export function writeGrid(id: string, grid: Grid | null): boolean {
  try {
    const all = readAll();
    if (grid) {
      const next = mergeGrid(all[id], grid) as Grid | undefined;
      if (!next || next === all[id]) return false;
      all[id] = next;
    } else delete all[id];
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    // the beat just will not be remembered
    return false;
  }
}

/** Where the music is in the chords: which bar (0 is the first) and how far through it (0 to 1). Null before bar 1. */
export function barAt(grid: Grid, meter: number, time: number): { bar: number; at: number } | null {
  const { bars } = grid;
  if (bars?.length) {
    if (time < bars[0]) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid] <= time) lo = mid;
      else hi = mid - 1;
    }
    // the last bar is as long as the one before it; with only one bar start the tempo says how long it is
    const length = (bars[lo + 1] ?? bars[lo]) - bars[lo] || (lo > 0 ? bars[lo] - bars[lo - 1] : (meter * 60) / grid.bpm) || 2;
    return { bar: lo, at: Math.min(1, (time - bars[lo]) / length) };
  }
  const count = ((time - grid.start) * grid.bpm) / 60 / meter;
  return count < 0 ? null : { bar: Math.floor(count), at: count - Math.floor(count) };
}

/** When bar `i` (0 is the first) starts; bars past the last known one are as long as it. */
export function barStart(grid: Grid, meter: number, i: number): number {
  const { bars } = grid;
  if (!bars?.length) return grid.start + (i * meter * 60) / grid.bpm;
  if (i < bars.length) return bars[i];
  const last = bars[bars.length - 1];
  const length = last - (bars[bars.length - 2] ?? NaN) || (meter * 60) / grid.bpm;
  return last + (i - bars.length + 1) * length;
}

/** "Bar 1 starts here": the nearest beat, or the nearest bar start when there are bars, with what came before dropped. */
export function startHere(grid: Grid, time: number): Grid {
  if (grid.bars?.length) {
    const near = grid.bars.reduce((best, b) => (Math.abs(b - time) < Math.abs(best - time) ? b : best), grid.bars[0]);
    const bars = grid.bars.filter((b) => b >= near);
    return { ...grid, start: near, bars, by: 'hand' };
  }
  const beat = 60 / grid.bpm;
  return { ...grid, by: 'hand', start: Math.max(0, Math.round((grid.start + Math.round((time - grid.start) / beat) * beat) * 100) / 100) };
}

/** Fixes a grid the model found at half or double the real tempo: `longer` joins bars in pairs, `shorter` splits each bar in two. */
export function rescaleBars(grid: Grid, how: 'longer' | 'shorter'): Grid {
  const up = how === 'shorter';
  const bpm = Math.round(grid.bpm * (up ? 2 : 0.5) * 1000) / 1000;
  const round = (n: number): number => Math.round(n * 100) / 100;
  const old = grid.bars;
  if (!old?.length) return { ...grid, bpm, by: 'hand' };
  let bars: number[];
  if (up) {
    const last = old.length > 1 ? old[old.length - 1] - old[old.length - 2] : (60 / grid.bpm) * (grid.meter ?? 4);
    bars = old.flatMap((b, i) => [b, b + ((old[i + 1] ?? b + last) - b) / 2]).map(round);
  } else {
    bars = old.filter((_, i) => i % 2 === 0).map(round);
  }
  return { ...grid, bpm, bars, start: bars[0] ?? grid.start, by: 'hand' };
}

/** The first beat at or after `time`, for the metronome. Beats before bar 1 are counted back from it; `first` marks beat 1 of a bar. */
export function nextBeat(grid: Grid, meter: number, time: number): { time: number; first: boolean } {
  const spot = barAt(grid, meter, time);
  if (!spot) {
    const start = barStart(grid, meter, 0);
    const gap = 60 / grid.bpm;
    const before = Math.floor((start - time) / gap + 1e-6);
    return { time: start - before * gap, first: before % meter === 0 };
  }
  let bar = spot.bar;
  for (;;) {
    const from = barStart(grid, meter, bar);
    const gap = (barStart(grid, meter, bar + 1) - from) / meter;
    for (let i = 0; i < meter; i++) if (from + i * gap >= time - 1e-6) return { time: from + i * gap, first: i === 0 };
    bar++;
  }
}

/** Seconds to wait before starting, so that a point `offset` into the playback lands on a metronome downbeat (`down`, then every `bar`). */
export function startDelay(down: number, bar: number, offset: number, now: number): number {
  const least = now + offset + 0.2;
  return down + Math.max(0, Math.ceil((least - down) / bar)) * bar - offset - now;
}
