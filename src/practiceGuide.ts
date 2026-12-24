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

export function startAdvice(sung: number, target: number): string {
  const verdict = judgeStart(sung, target);
  if (verdict === 'got') return 'Got it!';
  const little = Math.abs(foldToward(sung, target) - target) <= 1.6;
  if (verdict === 'low') return little ? 'A little low. Go up a bit.' : 'Too low. Go higher.';
  return little ? 'A little high. Go down a bit.' : 'Too high. Go lower.';
}

/** Right starts in a row, from memory, before a song counts as learnt. */
export const LEARNT = 3;

const STREAK_KEY = 'orpheus.start.';

export function readStreak(id: string): number {
  try {
    return Math.min(LEARNT, Math.max(0, Number(localStorage.getItem(STREAK_KEY + id)) || 0));
  } catch {
    return 0;
  }
}

export function saveStreak(id: string, streak: number): void {
  try {
    localStorage.setItem(STREAK_KEY + id, String(streak));
  } catch {
    // progress is a convenience only
  }
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
