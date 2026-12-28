// Guitar mode: a line that moves through the chord bars as the song plays, and keeps the page on it.
import { barAt, detectGrid, readGrid, startHere, writeGrid, type Grid } from './beats';
import { esc, icon, icons } from './ui';

export interface Follow {
  audio(buffer: AudioBuffer): void;
  tick(time: number): void;
  dispose(): void;
}

interface Options {
  songId: string;
  time: () => number;
  playing: () => boolean;
  seek: (time: number) => void;
}

const WORKING = 'Working on the bars…';

export function mountFollow(card: HTMLElement, { songId, time, playing, seek }: Options): Follow {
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

  // The strip at the top of the page: one cell per bar, scrolling past a fixed playhead on the left.
  const CELL = 72;
  const strip = document.createElement('div');
  strip.className = 'chord-strip';
  strip.hidden = true;
  strip.innerHTML = '<div class="strip-track"></div>';
  const track = strip.firstElementChild as HTMLElement;
  (card.closest('.page') ?? card).prepend(strip);
  let cells: HTMLElement[] = [];
  let signature = '';
  let shown = -1;
  let offset = -1;

  const bars = (): HTMLElement[] => [...card.querySelectorAll<HTMLElement>('.chord-grid .bar')];
  const meter = (): number => {
    return Number(/meter-(\d)/.exec(card.querySelector('.chord-grid')?.className ?? '')?.[1] ?? 0);
  };

  const barName = (bar: HTMLElement): string => {
    const names = [...bar.querySelectorAll<HTMLElement>('.seg')].filter((seg) => !seg.classList.contains('held')).map((seg) => seg.textContent?.trim() ?? '').filter(Boolean);
    return names.join(' ') || bar.querySelector('.seg')?.textContent?.trim() || '';
  };

  function paintStrip(): void {
    const list = bars();
    const names = list.map(barName);
    const next = names.join('|');
    strip.hidden = !list.length || !grid;
    if (next === signature) return;
    signature = next;
    track.innerHTML = names.map((n, i) => `<button type="button" class="strip-cell" data-bar="${i}" aria-label="Bar ${i + 1}${n ? `, ${esc(n)}` : ''}">${esc(n)}</button>`).join('');
    cells = [...track.children] as HTMLElement[];
    shown = -1;
  }

  function barTime(i: number): number | null {
    const m = meter();
    if (!grid || !m) return null;
    return grid.bars?.[i] ?? grid.start + (i * m * 60) / grid.bpm;
  }

  function paintRow(): void {
    paintStrip();
    row.hidden = !meter();
    const working = status === WORKING;
    const html = working
      ? `${icon(icons.loader, 14)} ${WORKING}`
      : status
        ? esc(status)
        : grid
          ? `${icon(icons.check, 14)} Bars ready · ${Math.round(grid.bpm)} BPM`
          : '';
    row.querySelector('.follow-state')!.innerHTML = html;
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
    status = WORKING;
    paintRow();
    window.clearTimeout(timer);
    const song = songId;
    timer = window.setTimeout(async () => {
      let found: Grid | null = null;
      try {
        found = detectGrid(buffer!, m);
      } catch {
        found = null;
      }
      // The beat model follows the band through tempo changes and finds the bars itself. It has to agree with the quick method on the tempo.
      try {
        const { modelBeats } = await import('./beatRun');
        const map = await modelBeats(buffer!);
        if (map) {
          const gap = map.beats.slice(1).map((b, i) => b - map.beats[i]).sort((x, y) => x - y)[Math.floor((map.beats.length - 1) / 2)];
          const ratio = found ? 60 / gap / found.bpm : 1;
          if ([1, 2, 0.5, 1.5, 2 / 3].some((r) => Math.abs(ratio / r - 1) < 0.08)) found = { bpm: Math.round((60 / gap) * 1000) / 1000, start: map.bars[0], bars: map.bars.map((t) => Math.round(t * 100) / 100) };
        }
      } catch {
        // the quick method's answer stands
      }
      if (song !== songId) return;
      grid = found;
      if (grid) writeGrid(songId, grid);
      status = grid ? '' : 'No clear beat found';
      paintRow();
    }, 200);
  }

  strip.addEventListener('click', (event) => {
    const at = (event.target as HTMLElement).closest<HTMLElement>('[data-bar]')?.dataset.bar;
    const t = at === undefined ? null : barTime(Number(at));
    if (t !== null) seek(Math.max(0, t));
  });

  row.addEventListener('click', (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-f]')?.dataset.f;
    if (action === 'again') {
      writeGrid(songId, null);
      grid = null;
      find();
    } else if (action === 'here' && grid) {
      grid = startHere(grid, time());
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
      if (spot && cells.length) {
        const x = Math.round(Math.min(spot.bar + spot.at, cells.length) * CELL);
        if (x !== offset) {
          offset = x;
          track.style.transform = `translate3d(${-x}px,0,0)`;
        }
        if (spot.bar !== shown) {
          cells[shown]?.classList.remove('now');
          cells[spot.bar]?.classList.add('now');
          shown = spot.bar;
        }
      } else if (cells.length && shown >= 0) {
        cells[shown]?.classList.remove('now');
        shown = -1;
        offset = 0;
        track.style.transform = '';
      }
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
      strip.remove();
    },
  };
}
