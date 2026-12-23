/** Play button, seek bar and time in the app's own style, in place of the browser's grey player. */
import { formatTime } from './layout';
import { icon, icons } from './ui';

export function attachMiniPlayer(audio: HTMLAudioElement): void {
  audio.controls = false;
  if (audio.nextElementSibling?.classList.contains('mini-player')) audio.nextElementSibling.remove();
  const bar = document.createElement('div');
  bar.className = 'mini-player';
  bar.innerHTML = `<button type="button" class="btn mini-play"></button>
    <input type="range" class="seek" min="0" max="0" step="0.1" value="0" aria-label="Seek" disabled />
    <span class="mini-time"></span>`;
  audio.after(bar);
  const button = bar.querySelector('button')!;
  const seek = bar.querySelector('input')!;
  const time = bar.querySelector('span')!;

  const update = (): void => {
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
  update();
}
