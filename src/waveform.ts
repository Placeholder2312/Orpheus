/** Loudness of each slice of the audio (0..1), for the small waveform above the seek bar. */
export function computePeaks(buffer: AudioBuffer, bins = 72): Float32Array {
  const peaks = new Float32Array(bins);
  const size = Math.max(1, Math.floor(buffer.length / bins));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let b = 0; b < bins; b++) {
      const end = Math.min(data.length, (b + 1) * size);
      let max = 0;
      // sampling every 16th value is plenty for a picture and keeps phones fast
      for (let i = b * size; i < end; i += 16) {
        const v = Math.abs(data[i]);
        if (v > max) max = v;
      }
      if (max > peaks[b]) peaks[b] = max;
    }
  }
  let top = 0;
  for (const v of peaks) if (v > top) top = v;
  if (top > 0) for (let b = 0; b < bins; b++) peaks[b] = Math.sqrt(peaks[b] / top);
  return peaks;
}

export function drawWaveform(canvas: HTMLCanvasElement, peaks: Float32Array | null, progress: number): void {
  const faint = peaks === PLACEHOLDER_PEAKS;
  canvas.classList.toggle('on', !!peaks);
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  if (!peaks) return;
  const style = getComputedStyle(canvas);
  const idle = style.getPropertyValue('--wave-idle').trim() || '#3a3f4a';
  const done = style.getPropertyValue('--wave-done').trim() || '#d6ff4a';
  ctx.globalAlpha = faint ? 0.6 : 1;
  const step = width / peaks.length;
  const barWidth = Math.max(1, step * 0.6);
  const played = Math.max(0, Math.min(1, progress)) * peaks.length;
  for (let i = 0; i < peaks.length; i++) {
    const h = Math.max(2 * ratio, peaks[i] * height);
    ctx.fillStyle = i < played ? done : idle;
    ctx.fillRect(i * step + (step - barWidth) / 2, (height - h) / 2, barWidth, h);
  }
}

/**
 * An even row of equal bars, shown until the real waveform is worked out. It takes the same space and spacing
 * as the real one so the page looks the same, but it is flat on purpose: it must not look like the song's audio.
 */
export const PLACEHOLDER_PEAKS = new Float32Array(72).fill(0.3);
