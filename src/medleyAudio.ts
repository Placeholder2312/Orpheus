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

/** Joins the songs end to end into one recording, freeing each piece once it is copied. */
export async function joinSongs(
  loaders: readonly (() => Promise<ArrayBuffer>)[],
): Promise<{ buffer: AudioBuffer; joins: number[] }> {
  const pieces: Float32Array[] = [];
  for (const load of loaders) pieces.push(await decodeMono(await load()));
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
  const buffer = new AudioBuffer({ length: Math.max(1, total), numberOfChannels: 1, sampleRate: MEDLEY_RATE });
  const out = buffer.getChannelData(0);
  const joins: number[] = [];
  let at = 0;
  for (let i = 0; i < pieces.length; i++) {
    out.set(pieces[i], at);
    at += pieces[i].length;
    pieces[i] = new Float32Array(0); // free each piece as soon as it is copied
    if (i < loaders.length - 1) joins.push(at / MEDLEY_RATE);
  }
  return { buffer, joins };
}
