/** Play button, seek bar and time in the app's own style, in place of the browser's grey player. */
import { formatTime } from './layout';
import { icon, icons } from './ui';
import { computePeaks, drawWaveform } from './waveform';

/** One picture per recording, so a redrawn card does not decode it again. */
const pictures = new Map<string, Promise<Float32Array | null>>();

function picture(src: string): Promise<Float32Array | null> {
  let found = pictures.get(src);
  if (!found) {
    found = (async () => {
      const bytes = await (await fetch(src)).arrayBuffer();
      // a low sample rate is enough for a picture and keeps phone memory small
      return computePeaks(await new OfflineAudioContext(1, 1, 8000).decodeAudioData(bytes));
    })().catch(() => {
      pictures.delete(src);
      return null;
    });
    pictures.set(src, found);
  }
  return found;
}

export function attachMiniPlayer(audio: HTMLAudioElement, options: { wave?: boolean } = {}): void {
  const wave = options.wave !== false;
  audio.controls = false;
  if (audio.nextElementSibling?.classList.contains('mini-player')) audio.nextElementSibling.remove();
  const bar = document.createElement('div');
  bar.className = 'mini-player';
  bar.innerHTML = `<button type="button" class="btn mini-play"></button>
    <div class="mini-track">
      ${wave ? '<canvas class="wave" aria-hidden="true"></canvas>' : ''}
      <input type="range" class="seek" min="0" max="0" step="0.1" value="0" aria-label="Seek" disabled />
    </div>
    <span class="mini-time"></span>`;
  audio.after(bar);
  const button = bar.querySelector('button')!;
  const seek = bar.querySelector('input')!;
  const time = bar.querySelector('span')!;
  const canvas = bar.querySelector('canvas');
  let peaks: Float32Array | null = null;
  let shown = '';
  const paint = (): void => {
    if (canvas) drawWaveform(canvas, peaks, audio.duration ? audio.currentTime / audio.duration : 0);
  };

  const update = (): void => {
    // Only once the player has loaded the file, so an unplayed one in the bin is not downloaded.
    const src = audio.readyState ? audio.currentSrc : '';
    if (src !== shown) {
      shown = src;
      peaks = null;
      if (src && wave) {
        void picture(src).then((found) => {
          if (shown !== src) return;
          peaks = found;
          paint();
        });
      }
    }
    paint();
    const total = Number.isFinite(audio.duration) ? audio.duration : 0;
    seek.max = String(total);
    seek.disabled = !total;
    seek.value = String(audio.currentTime);
    time.textContent = total ? `${formatTime(audio.currentTime)} / ${formatTime(total)}` : '0:00';
    button.innerHTML = icon(audio.paused ? icons.play : icons.pause);
    button.setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  };
  // Properties, not listeners: a redrawn card moves the same audio element and binds it again.
  audio.onloadedmetadata = audio.ondurationchange = audio.ontimeupdate = audio.onplay = audio.onpause = audio.onended = audio.onemptied = update;
  button.addEventListener('click', () => {
    if (audio.paused) void audio.play().catch(() => update());
    else audio.pause();
  });
  seek.addEventListener('input', () => {
    audio.currentTime = Number(seek.value);
  });
  // the card can be folded shut when the picture arrives
  if (canvas) new ResizeObserver(paint).observe(canvas);
  update();
}
