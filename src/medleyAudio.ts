/** Decoding for medleys: mono, low rate, one file at a time, so phones are not overloaded. */
import { MEDLEY_RATE } from './medley';

export async function decodeMono(bytes: ArrayBuffer): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, MEDLEY_RATE); // decoding resamples to this rate
  const decoded = await context.decodeAudioData(bytes);
  const out = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const data = decoded.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += data[i] / decoded.numberOfChannels;
  }
  return out;
}

export function toBuffer(samples: Float32Array): AudioBuffer {
  const buffer = new AudioBuffer({ length: Math.max(1, samples.length), numberOfChannels: 1, sampleRate: MEDLEY_RATE });
  buffer.getChannelData(0).set(samples);
  return buffer;
}

/** The part of a song its trim keeps, in seconds of the recording. */
export interface Range {
  start: number;
  end: number;
}

/** A cut made in the middle of a sound clicks, so it is eased over this long. */
const EASE = 0.02;

/**
 * The trimmed part of a recording, always as long as the trim says (silence makes up a shorter file), so that
 * every recording of a song stays in step. A trim that starts past the end is `bad`: the whole recording is kept.
 */
export function cutPiece(samples: Float32Array, range: Range | null, rate = MEDLEY_RATE): { piece: Float32Array; bad: boolean } {
  if (!range) return { piece: samples, bad: false };
  const from = Math.round(range.start * rate);
  const length = Math.round((range.end - range.start) * rate);
  if (!(from >= 0 && from < samples.length && length > 0)) return { piece: samples, bad: true };
  const piece = new Float32Array(length);
  piece.set(samples.subarray(from, from + length));
  const ease = Math.min(Math.round(EASE * rate), Math.floor(length / 2));
  for (let i = 0; i < ease; i++) {
    if (from > 0) piece[i] *= i / ease;
    if (from + length < samples.length) piece[length - 1 - i] *= i / ease;
  }
  return { piece, bad: false };
}

/** Joins the songs end to end into one recording, each cut to its trim, freeing each piece once it is copied. */
export async function joinSongs(
  songs: readonly { load: () => Promise<ArrayBuffer>; range: Range | null; silent?: boolean }[],
): Promise<{ buffer: AudioBuffer; joins: number[]; bad: number[] }> {
  const pieces: Float32Array[] = [];
  const bad: number[] = [];
  for (const [i, song] of songs.entries()) {
    const cut = cutPiece(await decodeMono(await song.load()), song.range);
    if (cut.bad) bad.push(i);
    if (song.silent) cut.piece.fill(0); // this song has no such recording: its stretch stays quiet, in time
    pieces.push(cut.piece);
  }
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
  const buffer = new AudioBuffer({ length: Math.max(1, total), numberOfChannels: 1, sampleRate: MEDLEY_RATE });
  const out = buffer.getChannelData(0);
  const joins: number[] = [];
  let at = 0;
  for (let i = 0; i < pieces.length; i++) {
    out.set(pieces[i], at);
    at += pieces[i].length;
    pieces[i] = new Float32Array(0); // free each piece as soon as it is copied
    if (i < songs.length - 1) joins.push(at / MEDLEY_RATE);
  }
  return { buffer, joins, bad };
}
