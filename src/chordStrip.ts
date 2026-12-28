// Guitar mode: the song as a row of beat boxes grouped in bars. The box being played is white and
// stays on the left and names the chord sounding; other boxes name one where it starts and at each bar.
import { barStart, type Grid } from './beats';
import type { Sheet } from './chordModel';
import { esc } from './ui';

export interface Strip {
  show(sheet: Sheet | null, grid: Grid | null): void;
  tick(time: number): void;
  remove(): void;
}

export function mountStrip(place: (strip: HTMLElement) => void, seek?: (time: number) => void): Strip {
  const strip = document.createElement('div');
  strip.className = 'chord-strip';
  strip.hidden = true;
  strip.innerHTML = '<div class="strip-track"></div>';
  const track = strip.firstElementChild as HTMLElement;
  place(strip);
  let cells: HTMLElement[] = [];
  let times: number[] = [];
  let signature = '';
  let current = -1;
  let last = 0;

  /** The beat being played; -1 before the first. */
  const beatAt = (time: number): number => {
    let lo = -1;
    let hi = cells.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (times[mid] <= time) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  function tick(time: number): void {
    last = time;
    const beat = beatAt(time);
    if (beat === current) return;
    cells[current]?.classList.remove('now');
    cells[beat]?.classList.add('now');
    current = beat;
    track.style.transform = `translate3d(${-(cells[beat]?.offsetLeft ?? 0) + (cells[0]?.offsetLeft ?? 0)}px,0,0)`;
  }

  if (seek) {
    strip.addEventListener('click', (event) => {
      const at = (event.target as HTMLElement).closest<HTMLElement>('[data-beat]')?.dataset.beat;
      if (at !== undefined) seek(Math.max(0, times[Number(at)]));
    });
  }

  return {
    show(sheet, grid) {
      strip.hidden = !sheet?.bars.length || !grid;
      if (!sheet || !grid || !sheet.bars.length) {
        signature = '';
        times = [];
        cells = [];
        current = -1;
        track.innerHTML = '';
        return;
      }
      const meter = sheet.bars[0].beats.length;
      const next = sheet.bars.map((bar) => bar.beats.join(',')).join('|');
      times = [];
      sheet.bars.forEach((_, i) => {
        const from = barStart(grid, meter, i);
        const beat = (barStart(grid, meter, i + 1) - from) / meter;
        for (let j = 0; j < meter; j++) times.push(from + j * beat);
      });
      if (next !== signature) {
        signature = next;
        let playing = '';
        let n = 0;
        track.innerHTML = sheet.bars
          .map((bar, i) => {
            const beats = bar.beats.map((chord, j) => {
              const name = chord && chord !== playing ? chord : j === 0 ? chord || playing : '';
              if (chord) playing = chord;
              return `<button type="button" class="strip-cell${name.length > 3 ? ' long' : ''}" data-beat="${n++}" data-chord="${esc(playing)}" aria-label="Bar ${i + 1} beat ${j + 1}${name ? `, ${esc(name)}` : ''}">${esc(name)}</button>`;
            });
            return `<div class="strip-bar">${beats.join('')}</div>`;
          })
          .join('');
        cells = [...track.querySelectorAll<HTMLElement>('.strip-cell')];
        current = -1;
        track.style.transform = '';
      }
      tick(last);
    },
    tick,
    remove: () => strip.remove(),
  };
}
