// Guitar mode: a line that moves through the chord bars as the song plays, and keeps the page on it.
import { barAt, detectGrid, readGrid, snapToBeat, writeGrid, type Grid } from './beats';
import { esc } from './ui';

export interface Follow {
  audio(buffer: AudioBuffer): void;
  tick(time: number): void;
  dispose(): void;
}

interface Options {
  songId: string;
  time: () => number;
  playing: () => boolean;
}

export function mountFollow(card: HTMLElement, { songId, time, playing }: Options): Follow {
  let grid = readGrid(songId);
  let buffer: AudioBuffer | null = null;
  let status = '';
  let current: HTMLElement | null = null;
  let lastAt = -1;
  let holdUntil = 0;
  let checked = 0;
  let timer = 0;

  const row = document.createElement('div');
  row.className = 'follow';
  row.hidden = true;
  row.innerHTML = `<span class="follow-state" role="status"></span>
    <button type="button" data-f="here">Bar 1 starts here</button>
    <button type="button" data-f="again">Detect again</button>`;
  card.prepend(row);

  const bars = (): HTMLElement[] => [...card.querySelectorAll<HTMLElement>('.chord-grid .bar')];
  const meter = (): number => {
    return Number(/meter-(\d)/.exec(card.querySelector('.chord-grid')?.className ?? '')?.[1] ?? 0);
  };

  function paintRow(): void {
    row.hidden = !meter();
    const text = status || (grid ? `${Math.round(grid.bpm)} BPM` : '');
    row.querySelector('.follow-state')!.innerHTML = esc(text);
    row.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = !grid && b.dataset.f === 'here'));
  }

  function mark(el: HTMLElement | null): void {
    if (el === current) return;
    current?.classList.remove('now');
    current?.style.removeProperty('--p');
    current = el;
    lastAt = -1;
    el?.classList.add('now');
  }

  function find(): void {
    const m = meter();
    if (!buffer || !m) return;
    status = 'Finding the beat…';
    paintRow();
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      try {
        grid = detectGrid(buffer!, m);
      } catch {
        grid = null;
      }
      if (grid) writeGrid(songId, grid);
      status = grid ? '' : 'No clear beat found';
      paintRow();
    }, 200);
  }

  row.addEventListener('click', (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-f]')?.dataset.f;
    if (action === 'again') {
      writeGrid(songId, null);
      grid = null;
      find();
    } else if (action === 'here' && grid) {
      grid = { ...grid, start: snapToBeat(grid, time()) } satisfies Grid;
      writeGrid(songId, grid);
      mark(null);
    }
  });

  // The page only follows while the guitarist is not scrolling it themselves.
  const hold = (): void => void (holdUntil = performance.now() + 4000);
  window.addEventListener('wheel', hold, { passive: true });
  window.addEventListener('touchmove', hold, { passive: true });

  paintRow();
  return {
    audio(next) {
      buffer = next;
      if (!grid) find();
    },
    tick(now) {
      const stamp = performance.now();
      if (stamp - checked > 500) {
        checked = stamp;
        paintRow();
        if (buffer && !grid && !status) find();
      }
      const m = meter();
      const spot = grid && m ? barAt(grid, m, now) : null;
      const el = spot ? (bars()[spot.bar] ?? null) : null;
      if (!el || !spot) return mark(null);
      if (el !== current) {
        mark(el);
        if (playing() && stamp > holdUntil) {
          const top = el.getBoundingClientRect().top;
          if (top < window.innerHeight * 0.2 || top > window.innerHeight * 0.6) window.scrollBy({ top: top - window.innerHeight * 0.3, behavior: 'smooth' });
        }
      }
      if (Math.abs(spot.at - lastAt) > 0.01) {
        lastAt = spot.at;
        el.style.setProperty('--p', spot.at.toFixed(3));
      }
    },
    dispose() {
      window.clearTimeout(timer);
      window.removeEventListener('wheel', hold);
      window.removeEventListener('touchmove', hold);
      row.remove();
    },
  };
}
