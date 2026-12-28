// Guitar mode: a small play button and seek bar that float at the bottom once the real ones scroll out of view.
import { formatTime } from './layout';
import { icon, icons } from './ui';

export interface Float {
  state(playing: boolean, loading: boolean): void;
  time(time: number, duration: number): void;
  remove(): void;
}

export function mountFloat(watch: HTMLElement, toggle: () => void, seek: (time: number) => void): Float {
  const bar = document.createElement('div');
  bar.className = 'float-player';
  bar.innerHTML = `<button type="button" class="float-play" aria-label="Play or pause"></button>
    <input class="seek float-seek" type="range" min="0" max="1" step="0.01" value="0" aria-label="Seek" />
    <span class="float-time muted small">0:00</span>`;
  document.body.append(bar);
  const play = bar.querySelector<HTMLButtonElement>('.float-play')!;
  const range = bar.querySelector<HTMLInputElement>('.float-seek')!;
  const label = bar.querySelector<HTMLElement>('.float-time')!;
  let held = false;
  play.innerHTML = icon(icons.play, 22);
  play.addEventListener('click', toggle);
  range.addEventListener('pointerdown', () => (held = true));
  range.addEventListener('pointerup', () => (held = false));
  range.addEventListener('input', () => {
    label.textContent = formatTime(Number(range.value));
    seek(Number(range.value));
  });
  const watcher = new IntersectionObserver(([entry]) => bar.classList.toggle('on', !entry.isIntersecting), { threshold: 0 });
  watcher.observe(watch);
  return {
    state(playing, loading) {
      play.disabled = loading;
      play.innerHTML = icon(loading ? icons.loader : playing ? icons.pause : icons.play, 22);
    },
    time(time, duration) {
      if (held) return;
      range.max = String(duration || 1);
      range.value = String(Math.min(time, duration || 0));
      label.textContent = formatTime(time);
    },
    remove() {
      watcher.disconnect();
      bar.remove();
    },
  };
}
