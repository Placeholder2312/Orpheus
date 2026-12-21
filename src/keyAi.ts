import type { KeyGuess } from './key';
import type { AnalysisConfidence, KeyAnalysisOk, KeyAnalysisResult } from './keyAudio';

/**
 * Neural key detection: Deezer's S-KEY (MIT licence), exported to ONNX by musetric.
 * A 340 KB file that takes audio and returns 24 key probabilities. The URL is pinned to an
 * exact commit so it can never change under us.
 */
export const KEY_MODEL_URL =
  'https://huggingface.co/musetric/skey-onnx/resolve/9d90d2a9ff6679df1d64000f4fa750643f247643/skey.onnx';
export const KEY_MODEL_BYTES = 338482;
export const KEY_MODEL_CACHE = 'orpheus-key-model-v1';
export const KEY_SAMPLE_RATE = 22050;
/** Only the middle of a long song is analysed: keeps memory low and skips intros and outros. */
export const KEY_MAX_SECONDS = 120;
export const KEY_MIN_SECONDS = 3;

/** Output order from the model's config.json. */
const KEY_MAP = [
  'A Major', 'Bb Major', 'B Major', 'C Major', 'C# Major', 'D Major', 'D# Major', 'E Major',
  'F Major', 'F# Major', 'G Major', 'G# Major', 'B minor', 'C minor', 'C# minor', 'D minor',
  'D# minor', 'E minor', 'F minor', 'F# minor', 'G minor', 'G# minor', 'A minor', 'Bb minor',
] as const;

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Class index to tonic pitch class (C = 0) and mode. */
export function keyFromClass(index: number): KeyGuess {
  const name = KEY_MAP[index];
  if (!name) throw new Error(`Unknown key class ${index}`);
  const [note, mode] = name.split(' ');
  let pc = LETTER_PC[note[0]];
  if (note[1] === '#') pc += 1;
  else if (note[1] === 'b') pc -= 1;
  return { tonic: (pc + 12) % 12, mode: mode === 'minor' ? 'minor' : 'major' };
}

/** The middle KEY_MAX_SECONDS of the audio (all of it when shorter). */
export function centreWindow(samples: Float32Array, rate: number = KEY_SAMPLE_RATE): Float32Array {
  const max = Math.round(KEY_MAX_SECONDS * rate);
  if (samples.length <= max) return samples;
  const start = Math.floor((samples.length - max) / 2);
  return samples.subarray(start, start + max);
}

function confidenceFor(top: number, margin: number): AnalysisConfidence {
  if (top >= 0.6 || margin >= 0.35) return 'high';
  if (top >= 0.35 || margin >= 0.15) return 'medium';
  return 'low';
}

/** Turns the model's 24 probabilities into the same result shape the DSP method gives. */
export function resultFromProbs(probs: ArrayLike<number>): KeyAnalysisOk | null {
  if (probs.length !== KEY_MAP.length) return null;
  let best = 0;
  for (let i = 1; i < probs.length; i++) if (probs[i] > probs[best]) best = i;
  let second = best === 0 ? 1 : 0;
  for (let i = 0; i < probs.length; i++) if (i !== best && probs[i] > probs[second]) second = i;
  if (!Number.isFinite(probs[best])) return null;
  const margin = probs[best] - probs[second];
  return {
    status: 'ok',
    best: keyFromClass(best),
    runnerUp: keyFromClass(second),
    margin,
    confidence: confidenceFor(probs[best], margin),
    probs: Array.from(probs),
  };
}

export interface WeightedResult {
  result: KeyAnalysisResult;
  weight: number;
}

/**
 * Combines the key estimates of several recordings of the same song (backing, guitar, vocals).
 * Harmonic instruments say more about the key than a lone voice, so they get a bigger weight.
 */
export function combineResults(items: readonly WeightedResult[]): KeyAnalysisResult {
  const neural = items.filter(
    (item): item is { result: KeyAnalysisOk & { probs: number[] }; weight: number } =>
      item.result.status === 'ok' && Array.isArray(item.result.probs) && item.result.probs.length === KEY_MAP.length,
  );
  if (neural.length > 0) {
    const sum = new Array(KEY_MAP.length).fill(0);
    let total = 0;
    for (const { result, weight } of neural) {
      total += weight;
      result.probs.forEach((p, i) => (sum[i] += p * weight));
    }
    const combined = resultFromProbs(sum.map((v) => v / total));
    if (combined) return combined;
  }
  const ok = items.filter((i) => i.result.status === 'ok').map((i) => i.result as KeyAnalysisOk);
  if (ok.length > 0) return ok.reduce((a, b) => (b.margin > a.margin ? b : a));
  return items[0]?.result ?? { status: 'inconclusive', reason: 'too-short' };
}
