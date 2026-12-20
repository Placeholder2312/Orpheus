/**
 * Lossless MP3 cutting. MP3 is a stream of independent frames, so cutting at a frame boundary
 * needs no decoding or re-encoding: no quality loss, no extra library, and it is fast on phones.
 * Granularity is one frame (about 26 ms).
 */

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES: Record<number, readonly number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

interface FrameInfo {
  size: number;
  seconds: number;
}

function readFrame(bytes: Uint8Array, at: number): FrameInfo | null {
  if (at + 4 > bytes.length) return null;
  if (bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (bytes[at + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (bytes[at + 1] >> 1) & 3; // 1 = Layer III
  const bitrateIndex = bytes[at + 2] >> 4;
  const rateIndex = (bytes[at + 2] >> 2) & 3;
  const padding = (bytes[at + 2] >> 1) & 1;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const mpeg1 = version === 3;
  const bitrate = (mpeg1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex] * 1000;
  const rate = RATES[version][rateIndex];
  const samples = mpeg1 ? 1152 : 576;
  const size = Math.floor(((mpeg1 ? 144 : 72) * bitrate) / rate) + padding;
  return { size, seconds: samples / rate };
}

function id3Length(bytes: Uint8Array): number {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return 0;
  return 10 + ((bytes[6] & 0x7f) << 21) + ((bytes[7] & 0x7f) << 14) + ((bytes[8] & 0x7f) << 7) + (bytes[9] & 0x7f);
}

function isInfoFrame(bytes: Uint8Array, at: number, size: number): boolean {
  const end = Math.min(bytes.length, at + Math.min(size, 60));
  for (let i = at + 4; i + 4 <= end; i++) {
    const a = bytes[i];
    const b = bytes[i + 1];
    if ((a === 0x58 && b === 0x69) || (a === 0x49 && b === 0x6e)) {
      const tag = String.fromCharCode(a, b, bytes[i + 2], bytes[i + 3]);
      if (tag === 'Xing' || tag === 'Info') return true;
    }
  }
  return false;
}

export interface TrimResult {
  data: Uint8Array<ArrayBuffer>;
  seconds: number;
}

/**
 * Keeps the audio up to `maxSeconds`. Returns null when nothing should change: the file is already
 * shorter, or it is not a plain Layer III MP3 (the original is then used as is).
 */
export function trimMp3(bytes: Uint8Array, maxSeconds: number): TrimResult | null {
  if (!(maxSeconds > 0)) return null;
  const start = id3Length(bytes);
  let at = start;
  let seconds = 0;
  let firstFrame = true;
  let frames = 0;
  const kept: [number, number][] = [];
  while (at < bytes.length) {
    const frame = readFrame(bytes, at);
    if (!frame || at + frame.size > bytes.length) {
      if (frames === 0) {
        at++;
        continue;
      }
      break;
    }
    if (firstFrame && isInfoFrame(bytes, at, frame.size)) {
      // The Xing/Info header holds the original length; drop it so players do not trust it.
      firstFrame = false;
      at += frame.size;
      continue;
    }
    firstFrame = false;
    if (seconds + frame.seconds > maxSeconds) {
      const out = new Uint8Array(new ArrayBuffer(start + kept.reduce((n, [, len]) => n + len, 0)));
      out.set(bytes.subarray(0, start), 0);
      let pos = start;
      for (const [from, len] of kept) {
        out.set(bytes.subarray(from, from + len), pos);
        pos += len;
      }
      return frames > 0 ? { data: out, seconds } : null;
    }
    kept.push([at, frame.size]);
    seconds += frame.seconds;
    frames++;
    at += frame.size;
  }
  return null;
}

/** "2:30" is minutes:seconds, "2.5" is minutes, empty is no cut (0). Anything else is NaN. */
export function parseCutSeconds(text: string): number {
  const value = text.trim();
  if (!value) return 0;
  const clock = /^(\d{1,3}):([0-5]?\d(?:\.\d+)?)$/.exec(value);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 60;
  return Number.NaN;
}
