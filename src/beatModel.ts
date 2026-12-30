// Beat This! (small): finds every beat and bar start of a recording. The model itself runs elsewhere;
// this file turns sound into the spectrogram it expects and its answers into beat times.
export const MODEL_RATE = 22050;
const N_FFT = 1024;
const HOP = 441; // 50 frames a second
const MELS = 128;
const FPS = MODEL_RATE / HOP;
const CHUNK = 1500;
const BORDER = 6;

export type Run = (spectrogram: Float32Array, frames: number) => Promise<{ beat: Float32Array; down: Float32Array }>;
/** Called before the first piece is heard (0 done) and after each one. */
export type OnPiece = (done: number, total: number) => void;
export interface BeatMap {
  beats: number[];
  bars: number[];
}

const slaney = (hz: number): number => (hz < 1000 ? hz / (200 / 3) : 15 + Math.log(hz / 1000) / (Math.log(6.4) / 27));
const slaneyHz = (mel: number): number => (mel < 15 ? mel * (200 / 3) : 1000 * Math.exp((Math.log(6.4) / 27) * (mel - 15)));

let filters: { from: number; weights: Float32Array }[] | null = null;
function melFilters(): { from: number; weights: Float32Array }[] {
  if (filters) return filters;
  const bins = N_FFT / 2 + 1;
  const freqs = Array.from({ length: bins }, (_, i) => (i * MODEL_RATE) / N_FFT);
  const lo = slaney(30);
  const hi = slaney(11000);
  const points = Array.from({ length: MELS + 2 }, (_, i) => slaneyHz(lo + ((hi - lo) * i) / (MELS + 1)));
  filters = [];
  for (let m = 0; m < MELS; m++) {
    const [a, b, c] = [points[m], points[m + 1], points[m + 2]];
    const weights = new Float32Array(bins);
    let from = bins;
    let to = 0;
    for (let i = 0; i < bins; i++) {
      const w = Math.max(0, Math.min((freqs[i] - a) / (b - a), (c - freqs[i]) / (c - b)));
      weights[i] = w;
      if (w > 0) {
        from = Math.min(from, i);
        to = i;
      }
    }
    filters.push({ from, weights: weights.slice(from, to + 1) });
  }
  return filters;
}

/** In-place radix-2 FFT. */
function fft(re: Float32Array, im: Float32Array, cos: Float32Array, sin: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const a = start + k;
        const b = a + half;
        const xr = re[b] * cos[t] + im[b] * sin[t];
        const xi = im[b] * cos[t] - re[b] * sin[t];
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

/** Log-mel spectrogram, frames by 128, laid out one frame after another. */
export function spectrogram(samples: Float32Array): { data: Float32Array; frames: number } {
  const frames = Math.floor(samples.length / HOP) + 1;
  const data = new Float32Array(frames * MELS);
  const window = Float32Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT));
  const cos = Float32Array.from({ length: N_FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N_FFT));
  const sin = Float32Array.from({ length: N_FFT / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / N_FFT));
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  const mag = new Float32Array(N_FFT / 2 + 1);
  const bank = melFilters();
  const last = samples.length - 1;
  const norm = 1 / Math.sqrt(N_FFT);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N_FFT; i++) {
      let at = f * HOP + i - N_FFT / 2; // frames are centred, with the edges mirrored
      if (at < 0) at = -at;
      if (at > last) at = 2 * last - at;
      re[i] = (samples[Math.max(0, at)] ?? 0) * window[i];
      im[i] = 0;
    }
    fft(re, im, cos, sin);
    for (let i = 0; i < mag.length; i++) mag[i] = Math.hypot(re[i], im[i]) * norm;
    for (let m = 0; m < MELS; m++) {
      const { from, weights } = bank[m];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += weights[i] * mag[from + i];
      data[f * MELS + m] = Math.log1p(1000 * sum);
    }
  }
  return { data, frames };
}

/** Runs the model over the whole piece in overlapping chunks, keeping each frame from the earliest chunk that saw it. */
async function predict(spec: Float32Array, frames: number, run: Run, onPiece?: OnPiece): Promise<{ beat: Float32Array; down: Float32Array }> {
  const beat = new Float32Array(frames);
  const down = new Float32Array(frames);
  const starts: number[] = [];
  for (let s = -BORDER; s < frames - BORDER; s += CHUNK - 2 * BORDER) starts.push(s);
  if (frames > CHUNK - 2 * BORDER) starts[starts.length - 1] = frames - (CHUNK - BORDER);
  const results: { beat: Float32Array; down: Float32Array }[] = [];
  onPiece?.(0, starts.length);
  for (const start of starts) {
    const from = Math.max(start, 0);
    const to = Math.min(start + CHUNK, frames);
    const left = Math.max(0, -start);
    const right = Math.max(0, Math.min(BORDER, start + CHUNK - frames));
    const length = left + (to - from) + right;
    const input = new Float32Array(length * MELS);
    input.set(spec.subarray(from * MELS, to * MELS), left * MELS);
    results.push(await run(input, length));
    onPiece?.(results.length, starts.length);
  }
  for (let c = starts.length - 1; c >= 0; c--) {
    const { beat: b, down: d } = results[c];
    for (let j = BORDER; j < b.length - BORDER; j++) {
      const g = starts[c] + j;
      if (g >= 0 && g < frames) {
        beat[g] = b[j];
        down[g] = d[j];
      }
    }
  }
  return { beat, down };
}

/** Frames whose logit is over the threshold and the largest within three frames either side; touching peaks become one. */
function peaks(logits: Float32Array, threshold = 0, smooth = 0): number[] {
  const width = smooth > 1 ? Math.floor(smooth / 2) : 0;
  const value = (at: number): number => {
    if (!width) return logits[at];
    let sum = 0;
    for (let k = -width; k <= width; k++) sum += logits[Math.max(0, Math.min(logits.length - 1, at + k))];
    return sum / (2 * width + 1);
  };
  const found: number[] = [];
  for (let i = 0; i < logits.length; i++) {
    const current = value(i);
    if (current <= threshold) continue;
    let top = true;
    for (let k = Math.max(0, i - 3); k <= Math.min(logits.length - 1, i + 3); k++) if (value(k) > current) top = false;
    if (top) found.push(i);
  }
  const merged: number[] = [];
  let group: number[] = [];
  for (const frame of found) {
    if (group.length && frame - group[group.length - 1] > 1) {
      merged.push(Math.round(group.reduce((a, b) => a + b, 0) / group.length));
      group = [];
    }
    group.push(frame);
  }
  if (group.length) merged.push(Math.round(group.reduce((a, b) => a + b, 0) / group.length));
  return merged;
}

const median = (values: number[]): number => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)] ?? 0;

/** Real music has steady beats and bars of a few beats; anything else means the model was guessing. */
export function plausible(map: BeatMap): boolean {
  const gaps = map.beats.slice(1).map((b, i) => b - map.beats[i]);
  const beat = median(gaps);
  if (beat < 0.25 || beat > 1.3) return false;
  if (gaps.filter((g) => Math.abs(g - beat) < beat * 0.15).length < gaps.length * 0.75) return false;
  const bar = median(map.bars.slice(1).map((b, i) => b - map.bars[i]));
  return map.bars.length >= 4 && bar > beat * 1.8 && bar < beat * 6.5;
}

export interface BeatLogits {
  beat: Float32Array;
  down: Float32Array;
  frames: number;
  spectrogram: Float32Array;
}

export interface DecodeOptions {
  /** Logit threshold; 0 is a 0.5 probability. */
  threshold?: number;
  /** Moving-average window in frames before peak picking; 0 or 1 leaves the logits alone. */
  smooth?: number;
  /** Drop bars before the music starts. */
  trimSilence?: boolean;
  /** Reject maps that do not look like real music. Off by default: the model's maps beat the quick grid even when uneven. */
  checkPlausible?: boolean;
  minBeats?: number;
}

/** Spectrogram and chunked model output, for comparing post-processing without running the model again. */
export async function predictLogits(samples: Float32Array, run: Run, onPiece?: OnPiece): Promise<BeatLogits> {
  const { data, frames } = spectrogram(samples);
  if (frames < 200) return { beat: new Float32Array(), down: new Float32Array(), frames, spectrogram: data };
  const out = await predict(data, frames, run, onPiece);
  return { ...out, frames, spectrogram: data };
}

/** Beat and bar-start times in seconds. Bars are the downbeats, each moved onto its nearest beat. */
export function decodeBeats(logits: BeatLogits, options: DecodeOptions = {}): BeatMap | null {
  const { threshold = 0, smooth = 0, trimSilence = true, checkPlausible = false, minBeats = 8 } = options;
  const { beat: beatLogits, down: downLogits, frames, spectrogram: data } = logits;
  if (frames < 200) return null;
  const beats = peaks(beatLogits, threshold, smooth);
  if (beats.length < minBeats) return null;
  let bars = [...new Set(peaks(downLogits, threshold, smooth).map((d) => beats.reduce((best, b) => (Math.abs(b - d) < Math.abs(best - d) ? b : best), beats[0])))].sort((a, b) => a - b);
  if (trimSilence) {
    // Bar 1 is the first bar with music in it, not the silence before.
    const loud = (from: number, to: number): number => {
      let sum = 0;
      for (let i = from * MELS; i < Math.min(to, frames) * MELS; i++) sum += data[i];
      return sum / Math.max(1, (Math.min(to, frames) - from) * MELS);
    };
    const levels = bars.map((b, i) => loud(b, bars[i + 1] ?? b + 100));
    const quiet = 0.5 * median(levels);
    const first = levels.findIndex((l) => l >= quiet);
    bars = first > 0 ? bars.slice(first) : bars;
  }
  const map = { beats: beats.map((f) => f / FPS), bars: bars.map((f) => f / FPS) };
  return !checkPlausible || plausible(map) ? map : null;
}

/** Beat and bar-start times in seconds, or null when the model is unsure or has too little audio. */
export async function findBeats(samples: Float32Array, run: Run, onPiece?: OnPiece): Promise<BeatMap | null> {
  return decodeBeats(await predictLogits(samples, run, onPiece));
}
