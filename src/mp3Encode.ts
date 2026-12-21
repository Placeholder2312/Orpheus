import lamejs from './vendor/lame.js';

/** Encodes 1 or 2 float channels to MP3. Loaded only inside the worker, so the main app never carries it. */
export function encodeMp3(
  channels: Float32Array[],
  sampleRate: number,
  kbps: number,
  onProgress?: (fraction: number) => void,
): Uint8Array<ArrayBuffer> {
  const count = channels.length === 1 ? 1 : 2;
  const encoder = new lamejs.Mp3Encoder(count, sampleRate, kbps);
  const length = channels[0].length;
  const block = 1152 * 10;
  const toInt16 = (source: Float32Array, from: number, to: number): Int16Array => {
    const out = new Int16Array(to - from);
    for (let i = from; i < to; i++) {
      const v = Math.max(-1, Math.min(1, source[i]));
      out[i - from] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    return out;
  };
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let from = 0; from < length; from += block) {
    const to = Math.min(length, from + block);
    const left = toInt16(channels[0], from, to);
    const chunk = count === 1 ? encoder.encodeBuffer(left) : encoder.encodeBuffer(left, toInt16(channels[1], from, to));
    if (chunk.length) {
      parts.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
      total += chunk.length;
    }
    if (onProgress && (from / block) % 40 === 0) onProgress(from / length);
  }
  const tail = encoder.flush();
  if (tail.length) {
    parts.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.length));
    total += tail.length;
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  onProgress?.(1);
  return out;
}
