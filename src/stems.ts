/**
 * Vocal / backing split that runs on the phone with no download: it keeps what sits in the
 * centre of the stereo picture inside the vocal range (usually the singer) and treats the rest
 * as backing. It works well on typical stereo songs and cannot work on mono recordings.
 * Pure functions, so they run in a worker and can be unit-tested.
 */

const FRAME = 2048;
const HOP = 512;
const VOCAL_LOW_FADE = [120, 250]; // Hz: below this stays in the backing (bass, kick)
const VOCAL_HIGH_FADE = [7000, 10000]; // Hz: above this stays in the backing (cymbals)
const CENTRE_LOW = 0.55; // how centred a bin must be before any of it counts as vocal
const CENTRE_HIGH = 0.9;
const SMOOTHING = 0.4; // weight of the previous frame, reduces warbly artefacts

/** In-place radix-2 FFT. */
export function fft(re: Float32Array, im: Float32Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** True when both channels carry (almost) the same signal, so there is nothing to separate. */
export function isEffectivelyMono(left: Float32Array, right: Float32Array): boolean {
  let mid = 0;
  let side = 0;
  const step = Math.max(1, Math.floor(left.length / 200000));
  for (let i = 0; i < left.length; i += step) {
    const m = (left[i] + right[i]) / 2;
    const s = (left[i] - right[i]) / 2;
    mid += m * m;
    side += s * s;
  }
  return side <= mid * 1e-4;
}

export interface SplitResult {
  /** Mono vocals. */
  vocals: Float32Array;
  /** Left and right backing, written into the input arrays (no extra copies). */
  backingLeft: Float32Array;
  backingRight: Float32Array;
}

/** Splits in place: left and right become the backing. Reports progress from 0 to 1. */
export function splitVocals(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  onProgress?: (fraction: number) => void,
): SplitResult {
  const length = left.length;
  const vocals = new Float32Array(length);
  const window = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));

  const bins = FRAME / 2 + 1;
  const band = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    const hz = (k * sampleRate) / FRAME;
    band[k] = smoothstep(VOCAL_LOW_FADE[0], VOCAL_LOW_FADE[1], hz) * (1 - smoothstep(VOCAL_HIGH_FADE[0], VOCAL_HIGH_FADE[1], hz));
  }
  const previous = new Float32Array(bins);

  const lr = new Float32Array(FRAME);
  const li = new Float32Array(FRAME);
  const rr = new Float32Array(FRAME);
  const ri = new Float32Array(FRAME);
  const vr = new Float32Array(FRAME);
  const vi = new Float32Array(FRAME);
  // Sum of the squared window over the overlapping frames (sqrt-Hann at 75% overlap is 2).
  const norm = 1 / 2;

  const frames = Math.max(1, Math.ceil((length + FRAME) / HOP));
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * HOP - FRAME + HOP; // first frame starts before the signal so the edges are covered
    for (let i = 0; i < FRAME; i++) {
      const at = start + i;
      const inside = at >= 0 && at < length;
      lr[i] = inside ? left[at] * window[i] : 0;
      rr[i] = inside ? right[at] * window[i] : 0;
      li[i] = 0;
      ri[i] = 0;
    }
    fft(lr, li);
    fft(rr, ri);
    vr.fill(0);
    vi.fill(0);
    for (let k = 0; k < bins; k++) {
      const midRe = (lr[k] + rr[k]) / 2;
      const midIm = (li[k] + ri[k]) / 2;
      const sideRe = (lr[k] - rr[k]) / 2;
      const sideIm = (li[k] - ri[k]) / 2;
      const mid = midRe * midRe + midIm * midIm;
      const side = sideRe * sideRe + sideIm * sideIm;
      const centred = mid / (mid + side + 1e-12);
      let mask = band[k] * smoothstep(CENTRE_LOW, CENTRE_HIGH, centred);
      mask = mask * (1 - SMOOTHING) + previous[k] * SMOOTHING;
      previous[k] = mask;
      vr[k] = midRe * mask;
      vi[k] = midIm * mask;
      if (k > 0 && k < FRAME / 2) {
        vr[FRAME - k] = vr[k];
        vi[FRAME - k] = -vi[k];
      }
    }
    fft(vr, vi, true);
    for (let i = 0; i < FRAME; i++) {
      const at = start + i;
      if (at >= 0 && at < length) vocals[at] += (vr[i] / FRAME) * window[i] * norm;
    }
    if (onProgress && frame % 256 === 0) onProgress(frame / frames);
  }

  for (let i = 0; i < length; i++) {
    left[i] -= vocals[i];
    right[i] -= vocals[i];
  }
  onProgress?.(1);
  return { vocals, backingLeft: left, backingRight: right };
}

/** Cuts [startSeconds, endSeconds) out of each channel. */
export function trimChannels(channels: Float32Array[], sampleRate: number, startSeconds: number, endSeconds: number): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  const from = Math.min(length, Math.max(0, Math.round(startSeconds * sampleRate)));
  const to = endSeconds > 0 ? Math.min(length, Math.round(endSeconds * sampleRate)) : length;
  if (from === 0 && to === length) return channels;
  return channels.map((channel) => channel.slice(from, Math.max(from, to)));
}
