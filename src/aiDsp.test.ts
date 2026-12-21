import { describe, expect, it } from 'vitest';
import { FFT_SIZE, HOP, fftInPlace, istft, prepareModelInput, reflectPad, stft, SPEC_BINS, SPEC_FRAMES } from './aiDsp';
import { SEGMENT_SAMPLES } from './aiChunks';

describe('AI signal processing', () => {
  it('FFT then inverse FFT gives the signal back', () => {
    const re = Float32Array.from({ length: 64 }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1));
    const im = new Float32Array(64);
    const original = Float32Array.from(re);
    fftInPlace(re, im);
    fftInPlace(re, im, true);
    for (let i = 0; i < 64; i++) expect(re[i]).toBeCloseTo(original[i], 4);
  });

  it('puts a sine at the expected bin', () => {
    const signal = Float32Array.from({ length: FFT_SIZE * 2 }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / FFT_SIZE));
    const spec = stft(signal);
    let best = 0;
    for (let k = 1; k < spec.bins; k++) {
      if (Math.hypot(spec.real[k], spec.imag[k]) > Math.hypot(spec.real[best], spec.imag[best])) best = k;
    }
    expect(best).toBe(100);
  });

  it('STFT then inverse STFT rebuilds the middle of the signal', () => {
    const signal = Float32Array.from({ length: FFT_SIZE * 6 }, (_, i) => Math.sin(i * 0.05) * 0.5 + Math.sin(i * 0.31) * 0.2);
    const spec = stft(signal);
    const back = istft(spec.real, spec.imag, spec.frames, spec.bins);
    for (let i = FFT_SIZE; i < signal.length - FFT_SIZE; i += 97) expect(back[i]).toBeCloseTo(signal[i], 3);
    expect(HOP).toBe(1024);
  });

  it('reflect-pads without repeating the edge sample', () => {
    expect(Array.from(reflectPad(Float32Array.from([1, 2, 3, 4]), 2, 2))).toEqual([3, 2, 1, 2, 3, 4, 3, 2]);
  });

  it('builds model inputs with the shapes the model expects', () => {
    const left = Float32Array.from({ length: 50000 }, (_, i) => Math.sin(i * 0.02));
    const input = prepareModelInput(left, left);
    expect(input.waveform.length).toBe(2 * SEGMENT_SAMPLES);
    expect(input.spectrum.length).toBe(4 * SPEC_BINS * SPEC_FRAMES);
    expect(input.waveform[100]).toBeCloseTo(left[100], 6);
    expect(input.waveform[SEGMENT_SAMPLES + 100]).toBeCloseTo(left[100], 6);
    expect(input.waveform[SEGMENT_SAMPLES - 1]).toBe(0);
  });
});
