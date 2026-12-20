import { describe, expect, it } from 'vitest';
import {
  analyzeKeySamples,
  mixAndResample,
  TARGET_SAMPLE_RATE,
  type KeyAnalysisResult,
} from './keyAudio';
import { describeKeyComparison } from './music';

type Chord = readonly number[];

interface NoteEvent {
  start: number;
  duration: number;
  notes: Chord;
}

function midiHz(midi: number, a4 = 440): number {
  return a4 * 2 ** ((midi - 69) / 12);
}

/** Renders non-overlapping mono events (single notes or chords) with short fades. */
function render(events: readonly NoteEvent[], seconds: number, sampleRate: number, a4 = 440): Float32Array {
  const length = Math.round(seconds * sampleRate);
  const samples = new Float32Array(length);
  const fade = Math.min(Math.round(0.01 * sampleRate), 128);
  for (const event of events) {
    const start = Math.round(event.start * sampleRate);
    const count = Math.round(event.duration * sampleRate);
    const perNote = 0.24 / event.notes.length;
    for (let i = 0; i < count; i++) {
      const index = start + i;
      if (index < 0 || index >= length) continue;
      let envelope = 1;
      if (i < fade) envelope = i / fade;
      else if (i > count - fade) envelope = Math.max(0, (count - i) / fade);
      let sample = 0;
      for (const midi of event.notes) {
        sample += Math.sin((2 * Math.PI * midiHz(midi, a4) * i) / sampleRate) * perNote;
      }
      samples[index] += sample * envelope;
    }
  }
  return samples;
}

function scaleEvents(tonic: number, intervals: readonly number[], octave: number, step: number): NoteEvent[] {
  return intervals.map((interval, index) => ({
    start: index * step,
    duration: step,
    notes: [tonic + octave + interval],
  }));
}

function progression(tonic: number, third: number, scale: readonly number[], octave: number): NoteEvent[] {
  const chord = [tonic + octave, tonic + octave + third, tonic + octave + 7];
  const events: NoteEvent[] = [
    { start: 0, duration: 1.2, notes: chord },
    ...scaleEvents(tonic, scale, octave + 12, 0.15),
    { start: 2.4, duration: 1.2, notes: chord },
  ];
  return events;
}

/** Like render, but each note has overtones (a rough organ/guitar-like timbre). */
function renderRich(events: readonly NoteEvent[], seconds: number, sampleRate: number, cents = 0): Float32Array {
  const length = Math.round(seconds * sampleRate);
  const samples = new Float32Array(length);
  const harmonics = [1, 0.8, 0.7, 0.5, 0.4, 0.3];
  for (const event of events) {
    const start = Math.round(event.start * sampleRate);
    const count = Math.round(event.duration * sampleRate);
    const perNote = 0.1 / event.notes.length;
    for (let i = 0; i < count && start + i < length; i++) {
      const fadeIn = Math.min(1, i / 128);
      const fadeOut = Math.min(1, (count - i) / 128);
      let sample = 0;
      for (const midi of event.notes) {
        const base = midiHz(midi + cents / 100);
        harmonics.forEach((level, index) => {
          sample += Math.sin((2 * Math.PI * base * (index + 1) * i) / sampleRate) * level * perNote;
        });
      }
      samples[start + i] += sample * Math.max(0, Math.min(fadeIn, fadeOut));
    }
  }
  return samples;
}

function expectOk(result: KeyAnalysisResult): Extract<KeyAnalysisResult, { status: 'ok' }> {
  expect(result.status).toBe('ok');
  if (result.status !== 'ok') throw new Error('expected a conclusive key');
  return result;
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11] as const;
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10] as const;

describe('audio key analysis', () => {
  it('finds A minor from A-C-E chords and the A minor scale', () => {
    const events = progression(9, 3, MINOR_SCALE, 48);
    const result = expectOk(analyzeKeySamples(render(events, 3.6, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE));
    expect(result.best).toEqual({ tonic: 9, mode: 'minor' });
  });

  it('finds C major from C-E-G chords and the C major scale', () => {
    const events = progression(0, 4, MAJOR_SCALE, 48);
    const result = expectOk(analyzeKeySamples(render(events, 3.6, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE));
    expect(result.best).toEqual({ tonic: 0, mode: 'major' });
  });

  it('finds F# minor from F#-A-C# chords and the F# minor scale', () => {
    const events = progression(6, 3, MINOR_SCALE, 48);
    const result = expectOk(analyzeKeySamples(render(events, 3.6, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE));
    expect(result.best).toEqual({ tonic: 6, mode: 'minor' });
  });

  it('detects a triad over its bass note', () => {
    const events: NoteEvent[] = [{ start: 0, duration: 3, notes: [45, 57, 60, 64] }];
    const result = expectOk(
      analyzeKeySamples(render(events, 3, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE),
    );
    expect(result.best).toEqual({ tonic: 9, mode: 'minor' });
  });

  it('uses the set reference pitch when mapping bins', () => {
    const events = progression(0, 4, MAJOR_SCALE, 48);
    const samples = render(events, 3.6, TARGET_SAMPLE_RATE, 432);
    const result = expectOk(analyzeKeySamples(samples, TARGET_SAMPLE_RATE, { a4: 432 }));
    expect(result.best).toEqual({ tonic: 0, mode: 'major' });
  });

  it('is not fooled by the overtones of a rich tone', () => {
    // G major I-IV-V-I with a scale: the 3rd harmonics of G (a fifth up) would otherwise point at D.
    const events: NoteEvent[] = [
      { start: 0, duration: 1, notes: [43, 55, 59, 62] },
      { start: 1, duration: 1, notes: [48, 55, 60, 64] },
      { start: 2, duration: 1, notes: [50, 57, 62, 66] },
      { start: 3, duration: 1, notes: [43, 55, 59, 62] },
      ...scaleEvents(7, MAJOR_SCALE, 67, 0.3).map((e) => ({ ...e, start: e.start + 4 })),
    ];
    const result = expectOk(analyzeKeySamples(renderRich(events, 6.5, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE));
    expect(result.best).toEqual({ tonic: 7, mode: 'major' });
  });

  it('finds the key of audio that is tuned 40 cents flat', () => {
    const events = progression(9, 3, MINOR_SCALE, 48);
    const result = expectOk(analyzeKeySamples(renderRich(events, 3.6, TARGET_SAMPLE_RATE, -40), TARGET_SAMPLE_RATE));
    expect(result.best).toEqual({ tonic: 9, mode: 'minor' });
  });

  it('returns inconclusive for silence', () => {
    const result = analyzeKeySamples(new Float32Array(TARGET_SAMPLE_RATE * 3), TARGET_SAMPLE_RATE);
    expect(result.status).toBe('inconclusive');
    if (result.status === 'inconclusive') expect(result.reason).toBe('too-quiet');
  });

  it('returns inconclusive for a clip that is too short', () => {
    const result = analyzeKeySamples(render([{ start: 0, duration: 0.3, notes: [57, 60, 64] }], 0.3, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE);
    expect(result.status).toBe('inconclusive');
    if (result.status === 'inconclusive') expect(result.reason).toBe('too-short');
  });

  it('returns inconclusive for white noise', () => {
    let seed = 0x12345678;
    const samples = new Float32Array(TARGET_SAMPLE_RATE * 4);
    for (let i = 0; i < samples.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      samples[i] = ((seed >>> 0) / 0xffffffff - 0.5) * 0.4;
    }
    const result = analyzeKeySamples(samples, TARGET_SAMPLE_RATE);
    expect(result.status).toBe('inconclusive');
  });

  it('mixes channels to mono and resamples to the working rate', () => {
    const sourceRate = 44100;
    const seconds = 2;
    const left = new Float32Array(sourceRate * seconds);
    const right = new Float32Array(sourceRate * seconds);
    for (let i = 0; i < left.length; i++) {
      left[i] = 0.2;
      right[i] = 0.2;
    }
    const mono = mixAndResample([left, right], sourceRate, TARGET_SAMPLE_RATE);
    expect(mono.length).toBe(TARGET_SAMPLE_RATE * seconds);
    expect(mono[100]).toBeCloseTo(0.2, 5);
  });
});

describe('key comparison wording', () => {
  it('calls out the relative major and relative minor false alarms', () => {
    const relativeMajor = describeKeyComparison(
      { tonic: 0, mode: 'major' },
      { tonic: 9, mode: 'minor' },
      'sharp',
    );
    expect(relativeMajor.relation).toBe('relative-major');
    expect(relativeMajor.mismatch).toBe(true);
    expect(relativeMajor.note).toBe(
      "Analysis says C major, you set A minor — that's the relative major, a common false alarm.",
    );

    const relativeMinor = describeKeyComparison(
      { tonic: 9, mode: 'minor' },
      { tonic: 0, mode: 'major' },
      'sharp',
    );
    expect(relativeMinor.relation).toBe('relative-minor');
    expect(relativeMinor.mismatch).toBe(true);
    expect(relativeMinor.note).toContain('relative minor');
  });

  it('uses the set accidentals for names', () => {
    const relative = describeKeyComparison(
      { tonic: 1, mode: 'major' },
      { tonic: 10, mode: 'minor' },
      'flat',
    );
    expect(relative.relation).toBe('relative-major');
    expect(relative.note).toContain('Db major');
    expect(relative.note).toContain('Bb minor');
  });

  it('notes matches, differences, and an unset key', () => {
    const match = describeKeyComparison({ tonic: 9, mode: 'minor' }, { tonic: 9, mode: 'minor' });
    expect(match).toEqual({ relation: 'match', mismatch: false, note: 'Matches the key you set.' });

    const different = describeKeyComparison({ tonic: 2, mode: 'major' }, { tonic: 9, mode: 'minor' });
    expect(different.relation).toBe('different');
    expect(different.mismatch).toBe(true);
    expect(different.note).toBe('Analysis says D major, you set A minor.');

    const unset = describeKeyComparison({ tonic: 9, mode: 'minor' }, null);
    expect(unset).toEqual({ relation: 'unset', mismatch: false, note: '' });
  });
});
