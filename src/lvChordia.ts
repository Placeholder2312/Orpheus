// LV-Chordia deep chord pass: pinned revisions, label conversion and small pure helpers.
// Runtime: openmirlab/lv-chordia commit 91f77c5f829cf5839b7a28af84728153eebd7a53 (MIT).
// Model/DSP artifacts are fetched at run time from Hugging Face revision
// 30ca3b290eeed981539a6c8a757da18613972b21 and verified by SHA-256; none are bundled.
import { MAX_CHORD_NAME, MAX_HEARD_ENTRIES } from './analysisSchema';

export const LV_SOURCE_REVISION = '91f77c5f829cf5839b7a28af84728153eebd7a53';
export const LV_ARTIFACT_REVISION = '30ca3b290eeed981539a6c8a757da18613972b21';
export const LV_MODEL = 'lv-chordia-0.1.0';
/** Bump when the model, its post-processing or the label conversion changes, so old deep results are redone. */
export const LV_PROCESSING_VERSION = 'lv-chordia:91f77c5:ort1.22.0:v1';
export const LV_RATE = 22050;

export interface LvChordSpan {
  start_time: number;
  end_time: number;
  chord: string;
}

export type LvWorkerRequest = { type: 'analyze'; id: number; audio: Float32Array };

export type LvWorkerMessage =
  | { type: 'progress'; id: number; stage: string; fraction: number }
  | { type: 'done'; id: number; chords: LvChordSpan[]; seconds: number; tuning: number }
  | { type: 'error'; id: number; message: string; fatal: boolean };

export type LvAnalyzeOutcome =
  | { status: 'done'; heard: [number, string][]; seconds: number; tuning: number }
  | { status: 'error'; message: string; fatal: boolean }
  | { status: 'cancelled' };

const ROOT_PC: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** The 25 native qualities in the pinned 301-state dictionary (12 roots x 25 + N). */
const QUALITIES: Record<string, string> = {
  maj: '',
  min: 'm',
  dim: 'dim',
  aug: 'aug',
  '7': '7',
  maj7: 'maj7',
  min7: 'm7',
  dim7: 'dim7',
  hdim7: 'm7b5',
  maj9: 'maj9',
  min9: 'm9',
  '9': '9',
  '11': '11',
  '13': '13',
  sus2: 'sus2',
  sus4: 'sus4',
  'sus4(b7)': '7sus4',
};

const BASS_STEPS: Record<string, number> = {
  '1': 0, b2: 1, '2': 2, b3: 3, '3': 4, '4': 5, b5: 6, '5': 7, '#5': 8, '6': 9, b7: 10, '7': 11,
};

/** Converts one LV-Chordia dictionary label to Orpheus's chord spelling, or '' for no chord. */
export function convertLvChord(name: string): string {
  const label = name.trim();
  if (!label || label === 'N') return '';
  const match = /^([A-G][#b]?)(?::([^/]+))?(?:\/(.+))?$/.exec(label);
  if (!match) return '';
  const [, root, quality, bass] = match;
  const rootPc = ROOT_PC[root];
  if (rootPc === undefined) return '';
  if (quality !== undefined && !(quality in QUALITIES)) return '';
  if (bass !== undefined && !(bass in BASS_STEPS)) return '';
  let chord = `${root}${quality === undefined ? '' : QUALITIES[quality]}`;
  if (bass !== undefined) chord += `/${NOTE_NAMES[(rootPc + BASS_STEPS[bass]) % 12]}`;
  return chord.length <= MAX_CHORD_NAME ? chord : '';
}

/** Turns LV-Chordia intervals into the "from this moment, this chord" timeline the app stores. */
export function chordsToHeard(chords: readonly LvChordSpan[], maxEntries = MAX_HEARD_ENTRIES): [number, string][] {
  const heard: [number, string][] = [];
  let last: string | null = null;
  for (const span of chords) {
    if (!span || typeof span.start_time !== 'number' || !Number.isFinite(span.start_time)) continue;
    const time = Math.max(0, Math.round(span.start_time * 100) / 100);
    const chord = convertLvChord(typeof span.chord === 'string' ? span.chord : '');
    if (last !== null && chord === last) continue;
    if (heard.length && heard[heard.length - 1][0] === time) {
      heard[heard.length - 1] = [time, chord];
    } else {
      heard.push([time, chord]);
    }
    last = chord;
  }
  if (heard.length <= maxEntries || maxEntries < 2) return heard.slice(0, Math.max(1, maxEntries));
  // Very long, flickery inputs stay within the storage cap; the last chord still starts at its time.
  const stride = Math.ceil(heard.length / maxEntries);
  const reduced: [number, string][] = [];
  for (let i = 0; i < heard.length; i += stride) reduced.push(heard[i]);
  if (reduced[reduced.length - 1][0] !== heard[heard.length - 1][0]) {
    if (reduced.length >= maxEntries) reduced[maxEntries - 1] = heard[heard.length - 1];
    else reduced.push(heard[heard.length - 1]);
  }
  return reduced;
}

export interface LvErrorInfo {
  message: string;
  fatal: boolean;
  clearCache: boolean;
}

/** Turns a worker/runtime failure into a short message for the admin card, and says if retrying makes sense. */
export function lvErrorInfo(raw: string, stage: string): LvErrorInfo {
  const text = String(raw ?? '');
  if (
    /SHA256 mismatch|Soxr binary identity mismatch|tuning-plan metadata mismatch|kernel byte count mismatch|Expected the native submission chord dictionary|LV tensor contract|Expected the complete ordered|Invalid LV |not a model file/i.test(
      text,
    )
  ) {
    return {
      message: 'The chord model files did not pass their safety check. Check your connection and try again.',
      fatal: true,
      clearCache: true,
    };
  }
  const http = /LV artifact download failed: HTTP (\d+)/.exec(text);
  if (http) {
    return {
      message: `Could not load the chord model (HTTP ${http[1]}). Check your connection and try again.`,
      fatal: true,
      clearCache: false,
    };
  }
  if (/SHA256 requires HTTPS/i.test(text)) {
    return { message: 'The chord model needs a secure connection (HTTPS).', fatal: true, clearCache: false };
  }
  if (/Could not download the chord model|Failed to fetch|NetworkError|Load failed/i.test(text)) {
    return {
      message: 'Could not download the chord model. Check your connection and try again.',
      fatal: true,
      clearCache: false,
    };
  }
  if (stage === 'model') {
    return { message: 'The chord model could not start.', fatal: true, clearCache: false };
  }
  return { message: 'Could not hear the chords.', fatal: false, clearCache: false };
}

const STAGE_SPANS: Record<string, [number, number]> = {
  model: [0.02, 0.35],
  tuning: [0.35, 0.38],
  cqt: [0.38, 0.55],
  inference: [0.55, 0.9],
  decoding: [0.9, 0.98],
  complete: [0.98, 1],
};

/** Rough position of a worker progress event inside one song (0 to 1). */
export function lvStageFraction(stage: string, fraction: number): number {
  const value = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  const span = STAGE_SPANS[stage];
  if (!span) return value;
  return span[0] + (span[1] - span[0]) * value;
}
