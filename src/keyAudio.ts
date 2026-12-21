import { scoreChroma, type KeyGuess } from './key';

/** Audio kept in memory for analysis is mixed to mono and resampled to this rate. */
export const TARGET_SAMPLE_RATE = 11025;
export const FFT_SIZE = 4096;
export const HOP_SIZE = 2048;
export const MIN_HZ = 55;
export const MAX_HZ = 1800;
export const BASS_MAX_HZ = 200;
/** Low notes help find the tonic, so they get a little extra weight. */
export const BASS_WEIGHT = 1.5;
/** Clips shorter than this cannot give a reliable whole-song estimate. */
export const MIN_ANALYSIS_SECONDS = 1;
/** Below this overall RMS the clip is treated as silence. */
const SILENCE_RMS = 0.001;
/** Frames much quieter than the rest of the clip are skipped. */
const FRAME_RELATIVE_RMS = 0.1;
/** White noise has a flat magnitude spectrum; musical frames have peaks. */
const MAX_SPECTRAL_FLATNESS = 0.62;
const LOG_MAGNITUDE_SCALE = 100;
const MIN_TONAL_FRAMES = 2;
/** A pitch-class histogram this close to uniform has no tonal centre to trust. */
const MIN_CHROMA_PEAK_SHARE = 0.095;
const HIGH_CONFIDENCE_MARGIN = 0.1;
const MEDIUM_CONFIDENCE_MARGIN = 0.04;

export type AnalysisConfidence = 'high' | 'medium' | 'low';

export type InconclusiveReason = 'too-short' | 'too-quiet' | 'no-clear-pitch';

export interface KeyAnalysisOk {
  status: 'ok';
  best: KeyGuess;
  runnerUp: KeyGuess;
  margin: number;
  confidence: AnalysisConfidence;
  /** Neural model only: probability of each of the 24 keys, used to combine several recordings. */
  probs?: number[];
}

export interface KeyAnalysisInconclusive {
  status: 'inconclusive';
  reason: InconclusiveReason;
}

export type KeyAnalysisResult = KeyAnalysisOk | KeyAnalysisInconclusive;

export interface AnalyzeOptions {
  /** Reference pitch for A4 in Hz. Defaults to 440. */
  a4?: number;
}

interface FftPlan {
  cos: Float64Array[];
  sin: Float64Array[];
}

const plans = new Map<number, FftPlan>();

function fftPlan(n: number): FftPlan {
  let plan = plans.get(n);
  if (plan) return plan;
  const cos: Float64Array[] = [];
  const sin: Float64Array[] = [];
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stageCos = new Float64Array(half);
    const stageSin = new Float64Array(half);
    for (let j = 0; j < half; j++) {
      const angle = (-2 * Math.PI * j) / size;
      stageCos[j] = Math.cos(angle);
      stageSin[j] = Math.sin(angle);
    }
    cos.push(stageCos);
    sin.push(stageSin);
  }
  plan = { cos, sin };
  plans.set(n, plan);
  return plan;
}

/** In-place radix-2 FFT. The arrays must have the same power-of-two length. */
function fft(re: Float64Array, im: Float64Array): void {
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
  const plan = fftPlan(n);
  for (let size = 2, stage = 0; size <= n; size <<= 1, stage++) {
    const half = size >> 1;
    const stageCos = plan.cos[stage];
    const stageSin = plan.sin[stage];
    for (let start = 0; start < n; start += size) {
      for (let j = 0; j < half; j++) {
        const a = start + j;
        const b = a + half;
        const wr = stageCos[j];
        const wi = stageSin[j];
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


/** A peak that sits on a harmonic (2nd to 6th) of a clearly audible lower peak is mostly that note's overtone. */
const HARMONIC_ORDERS = 6;
const HARMONIC_TOLERANCE = 0.02;
const HARMONIC_PARENT_SHARE = 0.3;
/** Weight kept by an overtone peak, so a real note that shares the frequency still counts a little. */
const HARMONIC_KEEP = 0.05;

interface SpectralPeak {
  frequency: number;
  weight: number;
}

/** Spectral peaks with parabolic interpolation; harmonics of lower peaks are discounted. */
function pickPeaks(
  magnitudes: Float64Array,
  kMin: number,
  kMax: number,
  sampleRate: number,
): SpectralPeak[] {
  const binHz = sampleRate / FFT_SIZE;
  const found: { frequency: number; magnitude: number; weight: number }[] = [];
  for (let k = kMin; k <= kMax; k++) {
    const m = magnitudes[k];
    if (m < magnitudes[k - 1] || m < magnitudes[k + 1] || m <= 0) continue;
    // Parabolic interpolation on the log magnitudes gives a sub-bin frequency.
    let delta = 0;
    const a = Math.log(magnitudes[k - 1] + 1e-12);
    const b = Math.log(m + 1e-12);
    const c = Math.log(magnitudes[k + 1] + 1e-12);
    const denom = a - 2 * b + c;
    if (denom < 0) delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
    const frequency = (k + delta) * binHz;
    found.push({
      frequency,
      magnitude: m,
      weight: Math.log1p(m * LOG_MAGNITUDE_SCALE) * (frequency < BASS_MAX_HZ ? BASS_WEIGHT : 1),
    });
  }
  for (const peak of found) {
    for (let h = 2; h <= HARMONIC_ORDERS; h++) {
      const target = peak.frequency / h;
      if (target < MIN_HZ) break;
      const parent = found.find(
        (other) =>
          other !== peak &&
          Math.abs(other.frequency / target - 1) < HARMONIC_TOLERANCE &&
          other.magnitude > peak.magnitude * HARMONIC_PARENT_SHARE,
      );
      if (parent) {
        peak.weight *= HARMONIC_KEEP;
        break;
      }
    }
  }
  return found;
}

/** Mean deviation (in semitones) of peaks from the equal-tempered grid, weighted by strength. */
function estimateTuning(peaks: readonly SpectralPeak[], a4: number): number {
  let x = 0;
  let y = 0;
  for (const p of peaks) {
    const midi = 69 + 12 * Math.log2(p.frequency / a4);
    const angle = 2 * Math.PI * (midi - Math.round(midi));
    x += p.weight * Math.cos(angle);
    y += p.weight * Math.sin(angle);
  }
  if (x === 0 && y === 0) return 0;
  return Math.atan2(y, x) / (2 * Math.PI);
}

function validChannelCount(channels: readonly Float32Array[]): number {
  let count = 0;
  for (const channel of channels) {
    if (channel && channel.length > 0) count++;
  }
  return count;
}

function mixAt(channels: readonly Float32Array[], index: number, count: number): number {
  let sum = 0;
  for (const channel of channels) {
    if (index < channel.length) sum += channel[index];
  }
  return sum / count;
}

/**
 * Mixes decoded channels to mono and resamples to `targetRate` (about 11 kHz).
 * Downsampling averages each source window, which also keeps high-frequency
 * aliases out of the chroma analysis.
 */
export function mixAndResample(
  channels: readonly Float32Array[],
  sourceRate: number,
  targetRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
  if (
    !Number.isFinite(sourceRate) ||
    sourceRate <= 0 ||
    !Number.isFinite(targetRate) ||
    targetRate <= 0
  ) {
    return new Float32Array(0);
  }
  const count = validChannelCount(channels);
  if (count === 0) return new Float32Array(0);
  let length = Infinity;
  for (const channel of channels) {
    if (channel && channel.length > 0) length = Math.min(length, channel.length);
  }
  if (!Number.isFinite(length) || length <= 0) return new Float32Array(0);

  const outputLength = Math.floor((length * targetRate) / sourceRate);
  if (outputLength <= 0) return new Float32Array(0);
  const out = new Float32Array(outputLength);
  const step = sourceRate / targetRate;

  if (step <= 1) {
    // Upsampling: linear interpolation between source samples.
    for (let i = 0; i < outputLength; i++) {
      const position = i * step;
      const first = Math.floor(position);
      const second = Math.min(length - 1, first + 1);
      const fraction = position - first;
      const a = mixAt(channels, first, count);
      const b = mixAt(channels, second, count);
      out[i] = a + (b - a) * fraction;
    }
    return out;
  }

  // Downsampling: area-average the source window for each output sample.
  for (let i = 0; i < outputLength; i++) {
    const start = i * step;
    const end = Math.min(length, start + step);
    const first = Math.floor(start);
    const last = Math.min(length, Math.ceil(end));
    let sum = 0;
    for (let j = first; j < last; j++) {
      const overlap = Math.min(j + 1, end) - Math.max(j, start);
      if (overlap <= 0) continue;
      sum += mixAt(channels, j, count) * overlap;
    }
    out[i] = sum / (end - start);
  }
  return out;
}

function rmsOf(samples: Float32Array, start = 0, length = samples.length): number {
  if (length <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < length; i++) {
    const value = samples[start + i];
    sum += value * value;
  }
  return Math.sqrt(sum / length);
}

function hannWindow(size: number): Float64Array {
  const window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / size));
  return window;
}

/**
 * Estimates the key of decoded mono audio using short-time FFT chroma and the
 * shared Krumhansl-Schmuckler scoring. Pure DSP: no DOM or Web Audio access.
 */
export function analyzeKeySamples(
  samples: Float32Array,
  sampleRate: number,
  options: AnalyzeOptions = {},
): KeyAnalysisResult {
  if (
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(samples.length / sampleRate) ||
    samples.length / sampleRate < MIN_ANALYSIS_SECONDS ||
    samples.length < FFT_SIZE
  ) {
    return { status: 'inconclusive', reason: 'too-short' };
  }

  const overallRms = rmsOf(samples);
  if (!Number.isFinite(overallRms) || overallRms < SILENCE_RMS) {
    return { status: 'inconclusive', reason: 'too-quiet' };
  }

  const a4 =
    typeof options.a4 === 'number' && Number.isFinite(options.a4) && options.a4 > 0
      ? options.a4
      : 440;
  const hann = hannWindow(FFT_SIZE);
  let hannSum = 0;
  for (const value of hann) hannSum += value;

  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const magnitudes = new Float64Array(FFT_SIZE / 2 + 1);
  const chroma = new Float64Array(12);
  const kMin = Math.max(1, Math.ceil((MIN_HZ * FFT_SIZE) / sampleRate));
  const kMax = Math.min(FFT_SIZE / 2, Math.floor((MAX_HZ * FFT_SIZE) / sampleRate));
  if (kMin > kMax) return { status: 'inconclusive', reason: 'no-clear-pitch' };

  const frameQuietRms = Math.max(SILENCE_RMS, overallRms * FRAME_RELATIVE_RMS);
  let tonalFrames = 0;
  const allPeaks: SpectralPeak[] = [];

  for (let offset = 0; offset + FFT_SIZE <= samples.length; offset += HOP_SIZE) {
    if (rmsOf(samples, offset, FFT_SIZE) < frameQuietRms) continue;

    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = samples[offset + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);

    for (let k = 0; k <= FFT_SIZE / 2; k++) {
      magnitudes[k] = (2 * Math.hypot(re[k], im[k])) / hannSum;
    }
    let magnitudeSum = 0;
    let logMagnitudeSum = 0;
    let binCount = 0;
    for (let k = kMin; k <= kMax; k++) {
      const safe = magnitudes[k] + 1e-12;
      magnitudeSum += safe;
      logMagnitudeSum += Math.log(safe);
      binCount++;
    }
    if (binCount === 0 || magnitudeSum <= 0) continue;
    const spectralFlatness = Math.exp(logMagnitudeSum / binCount) / (magnitudeSum / binCount);
    if (!Number.isFinite(spectralFlatness) || spectralFlatness > MAX_SPECTRAL_FLATNESS) continue;

    for (const peak of pickPeaks(magnitudes, kMin, kMax, sampleRate)) allPeaks.push(peak);
    tonalFrames++;
  }

  if (tonalFrames < MIN_TONAL_FRAMES) {
    return { status: 'inconclusive', reason: 'no-clear-pitch' };
  }

  const tuningOffset = estimateTuning(allPeaks, a4);
  for (const p of allPeaks) {
    const midi = 69 + 12 * Math.log2(p.frequency / a4) - tuningOffset;
    chroma[((Math.round(midi) % 12) + 12) % 12] += p.weight;
  }

  let total = 0;
  let peak = 0;
  for (const value of chroma) {
    total += value;
    if (value > peak) peak = value;
  }
  if (!(total > 0) || peak / total < MIN_CHROMA_PEAK_SHARE) {
    return { status: 'inconclusive', reason: 'no-clear-pitch' };
  }

  const estimate = scoreChroma(Array.from(chroma));
  const confidence: AnalysisConfidence =
    estimate.margin >= HIGH_CONFIDENCE_MARGIN
      ? 'high'
      : estimate.margin >= MEDIUM_CONFIDENCE_MARGIN
        ? 'medium'
        : 'low';
  return {
    status: 'ok',
    best: estimate.best,
    runnerUp: estimate.runnerUp,
    margin: estimate.margin,
    confidence,
  };
}
