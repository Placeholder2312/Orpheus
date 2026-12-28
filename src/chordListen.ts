// Chord listening: the chord model's input, and its answers as "from this moment, this chord".
// The model is BTC (MIT, see public/models). No browser APIs here, so it runs in the worker and in tests.

export const RATE = 22050;
export const WINDOW = 108; // frames the model reads at once (10 s of audio)
export const BINS = 144;
const HOP = 2048;
const CHUNK = RATE * 10;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** The model's 25 answers: C, Cm, C#, C#m ... B, Bm, no chord (''). */
export const CHORDS = [...NAMES.flatMap((n) => [n, `${n}m`]), ''];

// ---------- model input: constant-Q spectrum, as librosa computes it for the training data ----------

interface Kernel {
  start: number;
  cos: Float32Array;
  sin: Float32Array;
}

function cqtKernels(): Kernel[] {
  const r = 2 ** (2 / 24);
  const alpha = (r - 1) / (r + 1);
  return Array.from({ length: BINS }, (_, k) => {
    const f = 32.70319566 * 2 ** (k / 24);
    const length = RATE / (f * alpha);
    const first = Math.floor(-length / 2);
    const size = Math.floor(length / 2) - first;
    const cos = new Float32Array(size);
    const sin = new Float32Array(size);
    let sum = 0;
    for (let i = 0; i < size; i++) sum += 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
    const scale = Math.sqrt(length) / sum;
    for (let i = 0; i < size; i++) {
      const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)) * scale;
      const phase = (2 * Math.PI * f * (first + i)) / RATE;
      cos[i] = w * Math.cos(phase);
      sin[i] = w * Math.sin(phase);
    }
    return { start: first, cos, sin };
  });
}

/** log|CQT| of mono audio at RATE, in windows of WINDOW frames of BINS values (zero frames pad the last). */
export function features(audio: Float32Array, progress?: (done: number) => void): { data: Float32Array; windows: number; frames: number } {
  const kernels = cqtKernels();
  const rows: Float32Array[] = [];
  for (let base = 0; base < audio.length; base += CHUNK) {
    const part = audio.subarray(base, base + CHUNK);
    for (let centre = 0; centre <= part.length; centre += HOP) {
      const row = new Float32Array(BINS);
      for (let k = 0; k < BINS; k++) {
        const { start, cos, sin } = kernels[k];
        const from = Math.max(0, -(centre + start));
        const to = Math.min(cos.length, part.length - centre - start);
        let re = 0;
        let im = 0;
        for (let i = from, j = centre + start + from; i < to; i++, j++) {
          re += part[j] * cos[i];
          im += part[j] * sin[i];
        }
        row[k] = Math.log(Math.sqrt(re * re + im * im) + 1e-6);
      }
      rows.push(row);
    }
    progress?.(Math.min(1, (base + CHUNK) / audio.length));
  }
  const windows = Math.ceil(rows.length / WINDOW);
  const data = new Float32Array(windows * WINDOW * BINS);
  rows.forEach((row, i) => data.set(row, i * BINS));
  return { data, windows, frames: rows.length };
}

/** When frame `i` of the features happens, in seconds (each 10 s chunk starts its own count). */
export function frameTime(i: number): number {
  const perChunk = Math.floor(CHUNK / HOP) + 1;
  return Math.floor(i / perChunk) * 10 + ((i % perChunk) * HOP) / RATE;
}

// The model hears the song a semitone down, as it is, and a semitone up; the three answers are averaged.
export const SHIFTS = [-1, 0, 1];

/** The model input moved by `semitones` (two bins each). Bins that fall off the edge are silent. */
export function shifted(data: Float32Array, semitones: number): Float32Array {
  const out = new Float32Array(data.length).fill(Math.log(1e-6));
  const move = semitones * 2;
  for (let row = 0; row < data.length; row += BINS)
    for (let k = Math.max(0, -move); k < BINS - Math.max(0, move); k++) out[row + k] = data[row + k + move];
  return out;
}

/** Turns the model's scores for a shifted input into chances in the song's own key and adds them to `into`. */
export function addOdds(into: Float32Array, logits: Float32Array, semitones: number): void {
  const size = CHORDS.length;
  for (let at = 0; at < logits.length; at += size) {
    const row = logits.subarray(at, at + size);
    const top = Math.max(...row);
    const odds = Array.from(row, (v) => Math.exp(v - top));
    const total = odds.reduce((a, b) => a + b, 0);
    for (let c = 0; c < size; c++) {
      const real = c === size - 1 ? c : (c + semitones * 2 + 24) % 24;
      into[at + real] += odds[c] / total / SHIFTS.length;
    }
  }
}

/** From each moment (seconds) the chord heard until the next one; '' for none. */
export type Heard = [number, string][];

export type Run = (windows: Float32Array) => Promise<Float32Array>;

/** Listens to mono audio at RATE and says which chord plays when. */
export async function listen(audio: Float32Array, run: Run): Promise<Heard> {
  const { data, windows, frames } = features(audio);
  const size = CHORDS.length;
  const odds = new Float32Array(windows * WINDOW * size);
  for (const semitones of SHIFTS) {
    const input = semitones ? shifted(data, semitones) : data;
    // one window at a time keeps a long song within a phone's memory
    for (let w = 0; w < windows; w++) {
      const logits = await run(input.subarray(w * WINDOW * BINS, (w + 1) * WINDOW * BINS));
      addOdds(odds.subarray(w * WINDOW * size, (w + 1) * WINDOW * size), logits, semitones);
    }
  }
  const heard: Heard = [];
  for (let f = 0; f < frames; f++) {
    let pick = size - 1;
    for (let c = 0; c < size; c++) if (odds[f * size + c] > odds[f * size + pick]) pick = c;
    if (CHORDS[pick] !== heard[heard.length - 1]?.[1]) heard.push([Math.round(frameTime(f) * 100) / 100, CHORDS[pick]]);
  }
  return heard;
}

/** The chord that fills most of the stretch from `from` to `to`; '' when that is silence or nothing. */
export function mostly(heard: Heard, from: number, to: number, end: number): string {
  const held = new Map<string, number>();
  heard.forEach(([at, chord], i) => {
    const overlap = Math.min(to, heard[i + 1]?.[0] ?? end) - Math.max(from, at);
    if (overlap > 0) held.set(chord, (held.get(chord) ?? 0) + overlap);
  });
  return [...held].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/**
 * Bars of `meter` beats from the bar start times (the last time closes the last bar). A beat holds a
 * chord name where the chord changes and at the start of the last bar, else ''.
 */
export function heardBars(heard: Heard, times: number[], meter: number, end: number): string[][] {
  const chords: string[] = [];
  for (let bar = 0; bar + 1 < times.length; bar++) {
    const beat = (times[bar + 1] - times[bar]) / meter;
    for (let i = 0; i < meter; i++) chords.push(mostly(heard, times[bar] + i * beat, times[bar] + (i + 1) * beat, end));
  }
  // A single odd beat inside one chord is noise.
  for (let i = 1; i < chords.length - 1; i++) if (chords[i - 1] === chords[i + 1]) chords[i] = chords[i - 1];
  // Chords almost always change on a bar line: a change one beat either side of it is moved onto it.
  for (let i = 1; i < chords.length; i++) {
    if (chords[i] === chords[i - 1]) continue;
    if (i % meter === 1 && chords[i - 2] === chords[i - 1]) chords[i - 1] = chords[i];
    else if (i % meter === meter - 1 && chords[i + 1] === chords[i]) chords[i] = chords[i - 1];
  }
  let playing = '';
  return Array.from({ length: chords.length / meter }, (_, bar) =>
    Array.from({ length: meter }, (_, i) => {
      const chord = chords[bar * meter + i];
      // the last bar always names its chord, so that saving does not drop the bars that only hold it
      const last = i === 0 && bar === chords.length / meter - 1;
      if (!chord || (chord === playing && !last)) return '';
      playing = chord;
      return chord;
    }),
  );
}
