/**
 * Signal processing around the htdemucs ONNX model: the STFT that feeds it and the inverse
 * transform for its output. Ported from the MIT-licensed `demucs-web` package by timcsy
 * (https://github.com/timcsy/demucs-web), keeping its framing and padding exactly, because the
 * model was exported to expect that layout. Pure functions with no DOM or ONNX access.
 */
import { SEGMENT_SAMPLES } from './aiChunks';

export const FFT_SIZE = 4096;
export const HOP = 1024;
export const SPEC_BINS = 2048;
export const SPEC_FRAMES = 336;
export const SOURCES = ['drums', 'bass', 'other', 'vocals'] as const;
export const VOCALS_INDEX = 3;

const twiddleCache = new Map<number, { cos: Float32Array; sin: Float32Array }>();
const windowCache = new Map<number, Float32Array>();

function twiddles(n: number): { cos: Float32Array; sin: Float32Array } {
  let found = twiddleCache.get(n);
  if (!found) {
    const cos = new Float32Array(n / 2);
    const sin = new Float32Array(n / 2);
    for (let k = 0; k < n / 2; k++) {
      cos[k] = Math.cos((-2 * Math.PI * k) / n);
      sin[k] = Math.sin((-2 * Math.PI * k) / n);
    }
    found = { cos, sin };
    twiddleCache.set(n, found);
  }
  return found;
}

export function hann(size: number): Float32Array {
  let found = windowCache.get(size);
  if (!found) {
    found = new Float32Array(size);
    for (let i = 0; i < size; i++) found[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / size));
    windowCache.set(size, found);
  }
  return found;
}

/** In-place radix-2 FFT (inverse when `inverse`, scaled by 1/n). Arrays must be a power-of-two long. */
export function fftInPlace(re: Float32Array, im: Float32Array, inverse = false): void {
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
  const { cos, sin } = twiddles(n);
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step];
        const wi = sign * sin[j * step];
        const a = start + j;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function reflectPad(signal: Float32Array, padLeft: number, padRight: number): Float32Array {
  const length = signal.length;
  const out = new Float32Array(padLeft + length + padRight);
  for (let i = 0; i < padLeft; i++) out[i] = signal[Math.min(padLeft - i, length - 1)];
  out.set(signal, padLeft);
  for (let i = 0; i < padRight; i++) out[padLeft + length + i] = signal[Math.max(0, length - 2 - i)];
  return out;
}

export interface Spectrogram {
  real: Float32Array;
  imag: Float32Array;
  frames: number;
  bins: number;
}

/** Hann-windowed STFT scaled by 1/sqrt(fftSize). Layout: [frame][bin]. */
export function stft(signal: Float32Array, fftSize = FFT_SIZE, hop = HOP): Spectrogram {
  const frames = Math.floor((signal.length - fftSize) / hop) + 1;
  const bins = fftSize / 2 + 1;
  const window = hann(fftSize);
  const scale = 1 / Math.sqrt(fftSize);
  const real = new Float32Array(frames * bins);
  const imag = new Float32Array(frames * bins);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * hop;
    for (let i = 0; i < fftSize; i++) {
      re[i] = signal[start + i] * window[i];
      im[i] = 0;
    }
    fftInPlace(re, im);
    for (let k = 0; k < bins; k++) {
      real[frame * bins + k] = re[k] * scale;
      imag[frame * bins + k] = im[k] * scale;
    }
  }
  return { real, imag, frames, bins };
}

/** Inverse of `stft` with window-sum normalisation. */
export function istft(real: Float32Array, imag: Float32Array, frames: number, bins: number, fftSize = FFT_SIZE, hop = HOP): Float32Array {
  const length = (frames - 1) * hop + fftSize;
  const out = new Float32Array(length);
  const windowSum = new Float32Array(length);
  const window = hann(fftSize);
  const scale = Math.sqrt(fftSize);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  for (let frame = 0; frame < frames; frame++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < bins; k++) {
      re[k] = real[frame * bins + k];
      im[k] = imag[frame * bins + k];
    }
    for (let k = 1; k < bins - 1; k++) {
      re[fftSize - k] = re[k];
      im[fftSize - k] = -im[k];
    }
    fftInPlace(re, im, true);
    const start = frame * hop;
    for (let i = 0; i < fftSize; i++) {
      out[start + i] += re[i] * window[i] * scale;
      windowSum[start + i] += window[i] * window[i];
    }
  }
  for (let i = 0; i < length; i++) if (windowSum[i] > 1e-8) out[i] /= windowSum[i];
  return out;
}

export interface ModelInput {
  /** [1, 2, SEGMENT_SAMPLES]: left channel then right channel. */
  waveform: Float32Array;
  /** [1, 4, SPEC_BINS, SPEC_FRAMES]: real/imag of left, then real/imag of right. */
  spectrum: Float32Array;
}

/** Builds the two model inputs from one piece of stereo audio (zero-padded to the model length). */
export function prepareModelInput(left: Float32Array, right: Float32Array): ModelInput {
  const n = SEGMENT_SAMPLES;
  const padded = [left, right].map((channel) => {
    const out = new Float32Array(n);
    out.set(channel.subarray(0, Math.min(channel.length, n)));
    return out;
  });
  const frames = Math.ceil(n / HOP);
  const pad = Math.floor(HOP / 2) * 3;
  const padRight = pad + frames * HOP - n;
  const specs = padded.map((channel) => stft(reflectPad(reflectPad(channel, pad, padRight), FFT_SIZE / 2, FFT_SIZE / 2)));

  const plane = SPEC_BINS * SPEC_FRAMES;
  const spectrum = new Float32Array(4 * plane);
  specs.forEach((spec, c) => {
    for (let f = 0; f < SPEC_FRAMES; f++) {
      const source = (f + 2) * spec.bins;
      for (let b = 0; b < SPEC_BINS; b++) {
        spectrum[(2 * c) * plane + b * SPEC_FRAMES + f] = spec.real[source + b];
        spectrum[(2 * c + 1) * plane + b * SPEC_FRAMES + f] = spec.imag[source + b];
      }
    }
  });
  const waveform = new Float32Array(2 * n);
  waveform.set(padded[0], 0);
  waveform.set(padded[1], n);
  return { waveform, spectrum };
}

/**
 * One source's stereo audio for a piece: the model's time-domain branch plus the inverse STFT of its
 * frequency branch.
 * @param freq model output [1, 4 sources, 4, SPEC_BINS, SPEC_FRAMES]
 * @param time model output [1, 4 sources, 2, SEGMENT_SAMPLES]
 */
export function extractSource(freq: Float32Array, time: Float32Array, source: number): [Float32Array, Float32Array] {
  const n = SEGMENT_SAMPLES;
  const plane = SPEC_BINS * SPEC_FRAMES;
  const paddedBins = SPEC_BINS + 1;
  const paddedFrames = SPEC_FRAMES + 4;
  const offset = FFT_SIZE / 2 + Math.floor(HOP / 2) * 3;
  const channels = [0, 1].map((c) => {
    const real = new Float32Array(paddedFrames * paddedBins);
    const imag = new Float32Array(paddedFrames * paddedBins);
    const base = source * 4 * plane + 2 * c * plane;
    for (let f = 0; f < SPEC_FRAMES; f++) {
      for (let b = 0; b < SPEC_BINS; b++) {
        real[(f + 2) * paddedBins + b] = freq[base + b * SPEC_FRAMES + f];
        imag[(f + 2) * paddedBins + b] = freq[base + plane + b * SPEC_FRAMES + f];
      }
    }
    const spectral = istft(real, imag, paddedFrames, paddedBins).subarray(offset, offset + n);
    const timeBase = (source * 2 + c) * n;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = time[timeBase + i] + (spectral[i] || 0);
    return out;
  });
  return [channels[0], channels[1]];
}
