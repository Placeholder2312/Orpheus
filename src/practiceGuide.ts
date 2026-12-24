// The singer's notes, read from the Vocals MP3 (ported from Eurydice's audio.ts), and the start check.
import { buildBlocks, type NoteBlock, type PitchFrame } from './blocks';
import { NOTE_MAX, NOTE_MIN, hzToMidi } from './note';
import { detectPitch } from './pitch';

/** A lower rate keeps the analysis fast enough on phones. */
const SAMPLE_RATE = 11025;
const FRAME = 2048;
const HOP = 512;
const MIN_CLARITY = 0.6;

/** The first note held long enough to be a sung note rather than a breath or click. */
export function firstNote(notes: readonly NoteBlock[]): NoteBlock | null {
  return notes.find((note) => note.end - note.start >= 0.25) ?? notes[0] ?? null;
}

const pc = (midi: number): number => ((Math.round(midi) % 12) + 12) % 12;

/** The note in the octave from middle C up, which phone speakers can play clearly. */
export function middleOctave(midi: number): number {
  return 60 + pc(midi);
}

/** The first sung note of a Vocals MP3, stopping as soon as it is known. */
export async function findFirstPc(buffer: AudioBuffer): Promise<number | null> {
  let found: number | null = null;
  await analyzeVocals(
    buffer,
    (notes, done) => {
      const first = firstNote(notes);
      if (found === null && first && (done || notes[notes.length - 1].end > first.end + 1)) found = pc(first.midi);
    },
    () => found !== null,
  );
  return found;
}

/** Reads the notes. `progress` is called along the way so the start of the song is usable early. */
export async function analyzeVocals(
  buffer: AudioBuffer,
  progress: (notes: NoteBlock[], done: boolean) => void,
  cancelled: () => boolean,
): Promise<void> {
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration * SAMPLE_RATE)), SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const frames: PitchFrame[] = [];
  let count = 0;
  for (let at = 0; at + FRAME <= samples.length; at += HOP) {
    count++;
    if (count % 12 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return;
    }
    if (count % 300 === 0) progress(buildBlocks(frames, HOP / SAMPLE_RATE, 3), false);
    const found = detectPitch(samples.subarray(at, at + FRAME), SAMPLE_RATE);
    if (!found || found.clarity < MIN_CLARITY) continue;
    const midi = hzToMidi(found.freq);
    if (midi >= NOTE_MIN - 0.5 && midi <= NOTE_MAX + 0.5) frames.push({ time: (at + FRAME / 2) / SAMPLE_RATE, midi });
  }
  if (!cancelled()) progress(buildBlocks(frames, HOP / SAMPLE_RATE, 3), true);
}

/** The same note in the octave nearest to `near`, so a lower or higher voice lines up with the song. */
export function foldToward(midi: number, near: number): number {
  return midi - 12 * Math.round((midi - near) / 12);
}

export type Verdict = 'got' | 'low' | 'high';

/** Judges a sung note against the wanted one, in any octave. Within about half a semitone counts. */
export function judgeStart(sung: number, target: number): Verdict {
  const off = foldToward(sung, target) - target;
  if (Math.abs(off) <= 0.6) return 'got';
  return off < 0 ? 'low' : 'high';
}

const DONE_KEY = 'orpheus.start.';

/** `version` names the key and recording, so progress starts again when either changes. */
export function isLearnt(id: string, version: string): boolean {
  try {
    const [saved, count] = JSON.parse(localStorage.getItem(DONE_KEY + id) ?? '[]') as [string?, number?];
    return saved === version && Number(count) > 0;
  } catch {
    return false;
  }
}

export function markLearnt(id: string, version: string): void {
  try {
    localStorage.setItem(DONE_KEY + id, JSON.stringify([version, 1]));
  } catch {
    // progress is a convenience only
  }
}

/** Seconds of being on the note that count as a match. */
export const HOLD_SECONDS = 1;

/** Copying: the singer may move their voice until they have held the note for long enough. */
export class HoldMatcher {
  private recent: number[] = [];
  private last: number | null = null;
  private held = 0;

  constructor(private readonly target: number) {}

  push(time: number, midi: number): { verdict: Verdict; progress: number } {
    const gap = this.last === null ? 0 : time - this.last;
    this.last = time;
    // a breath starts the smoothing again, and earns nothing
    if (gap > 0.3) this.recent = [];
    this.recent.push(foldToward(midi, this.target));
    if (this.recent.length > 7) this.recent.shift();
    const verdict = judgeStart(median(this.recent), this.target);
    const step = gap > 0.3 ? 0 : gap;
    this.held = verdict === 'got' ? this.held + step : Math.max(0, this.held - step);
    return { verdict, progress: Math.min(1, this.held / HOLD_SECONDS) };
  }
}

/** From memory: only the first try counts, so it is judged once, on the steady part. */
export class FirstTry {
  private readings: { time: number; midi: number }[] = [];

  constructor(private readonly target: number) {}

  push(time: number, midi: number): { verdict: Verdict | null; progress: number } {
    const last = this.readings[this.readings.length - 1];
    // a cough or a false start does not use up the try
    if (last && time - last.time > 0.5) this.readings = [];
    this.readings.push({ time, midi: foldToward(midi, this.target) });
    const start = this.readings[0].time;
    const progress = Math.min(1, (time - start) / 0.9);
    if (progress < 1 || this.readings.length < 8) return { verdict: null, progress };
    const steady = this.readings.filter((r) => r.time - start > 0.25).map((r) => r.midi);
    return { verdict: judgeStart(median(steady), this.target), progress };
  }
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
