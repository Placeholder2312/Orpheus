/**
 * Pure helpers for running the AI separation model on a long song in fixed-size pieces.
 * Neighbouring pieces overlap and are cross-faded with complementary ramps, so the
 * windows of all pieces add up to exactly 1 on every sample and no normalising is needed.
 */

/** Length of one model input: 343,980 samples, about 7.8 s at 44.1 kHz. */
export const SEGMENT_SAMPLES = 343980;
export const OVERLAP_FRACTION = 0.25;

export function overlapSamples(segment = SEGMENT_SAMPLES, fraction = OVERLAP_FRACTION): number {
  return Math.max(1, Math.round(segment * fraction));
}

/** Start sample of every piece. Each piece is `segment` long, except that the last one may be shorter. */
export function planSegments(total: number, segment = SEGMENT_SAMPLES, overlap = overlapSamples(segment)): number[] {
  if (!(total > 0)) return [];
  const stride = segment - overlap;
  const starts = [0];
  while (starts[starts.length - 1] + segment < total) starts.push(starts[starts.length - 1] + stride);
  return starts;
}

/** Fade-in over the first `overlap` samples and fade-out over the last `overlap`, unless that edge has no neighbour. */
export function segmentWindow(valid: number, overlap: number, fadeIn: boolean, fadeOut: boolean): Float32Array {
  const window = new Float32Array(valid).fill(1);
  const fade = Math.min(overlap, valid);
  for (let i = 0; i < fade; i++) {
    const ramp = (i + 0.5) / overlap;
    if (fadeIn) window[i] *= ramp;
    if (fadeOut) window[valid - 1 - i] *= ramp;
  }
  return window;
}

/** target[start + i] += source[i] * window[i], clipped to the end of target. */
export function addWindowed(target: Float32Array, start: number, source: ArrayLike<number>, window: Float32Array): void {
  const count = Math.min(window.length, target.length - start);
  for (let i = 0; i < count; i++) target[start + i] += source[i] * window[i];
}
