// Guitar mode: finds a song's beat and chords when asked, moves a line through the chord bars as it plays, and keeps the page on it.
import { canGenerate } from './guitar';
import { barAt, barStart, detectGrid, readGrid, startHere, writeGrid, type Grid } from './beats';
import { readHeard, writeHeard } from './chordHeard';
import { METERS, type Sheet } from './chordModel';
import { mountStrip } from './chordStrip';
import { stopAnalysis } from './analysisStop';
import { esc, icon, icons } from './ui';

export interface Follow {
  /** `beat` is the recording to count beats on, `harmony` the ones to hear chords in. */
  audio(beat: AudioBuffer, harmony: AudioBuffer[]): void;
  /** Finds what is not yet known about the song. Nothing is detected until this is asked for. */
  detect(): Promise<void>;
  /** The chords now on the page, for the strip. */
  sheet(sheet: Sheet | null): void;
  tick(time: number): void;
  dispose(): void;
}

interface Options {
  songId: string;
  time: () => number;
  playing: () => boolean;
  seek: (time: number) => void;
  /** The beat or the heard chords changed, so the page's chords may too. */
  changed: () => void;
  /** Loads the recordings without playing them. */
  load: () => Promise<void>;
}

const WORKING = 'Working on the bars…';
const HEARING = 'Listening for the chords…';

export function mountFollow(card: HTMLElement, { songId, time, seek, changed, load }: Options): Follow {
  let grid = readGrid(songId);
  let buffer: AudioBuffer | null = null;
  let harmony: AudioBuffer[] = [];
  let shownSheet: Sheet | null = null;
  let gone = false;
  let stopped = false;
  let status = '';
  let current: HTMLElement | null = null;
  let lastAt = -1;
  let checked = 0;
  let running: Promise<void> | null = null;

  const row = document.createElement('div');
  row.className = 'follow';
  row.hidden = true;
  row.innerHTML = `<span class="follow-state" role="status"></span>
    <button type="button" data-f="again">Try again</button>
    <button type="button" data-f="stop">Stop</button>`;
  card.prepend(row);

  const menu = document.createElement('details');
  menu.className = 'timing';
  menu.innerHTML = `<summary>${icon(icons.timing, 14)} <span>Timing</span></summary>
    <div class="timing-menu">
      <p class="muted small"></p>
      <button type="button" data-f="here">Bar 1 starts here</button>
      <button type="button" data-f="again">Detect again</button>
    </div>`;
  if (!canGenerate()) menu.querySelector<HTMLElement>('[data-f="again"]')!.hidden = true;
  const outside = (event: Event): void => {
    if (!menu.contains(event.target as Node)) menu.open = false;
  };
  document.addEventListener('click', outside);

  // The strip sits right above the play button.
  const strip = mountStrip((el) => (card.closest('.page') ?? document).querySelector('#play-button')?.before(el), seek);

  const bars = (): HTMLElement[] => [...card.querySelectorAll<HTMLElement>('.chord-grid .bar')];
  // The open grid doubles as a seek bar, so the bar being played is kept mid-screen, unless the reader is scrolling.
  let scrolled = -Infinity;
  const userScroll = (): void => void (scrolled = performance.now());
  window.addEventListener('wheel', userScroll, { passive: true });
  window.addEventListener('touchmove', userScroll, { passive: true });
  function center(): void {
    if (!current?.closest('.full-grid[open]') || performance.now() - scrolled < 4000) return;
    const box = current.getBoundingClientRect();
    const off = box.top + box.height / 2 - window.innerHeight / 2;
    if (Math.abs(off) > 8) window.scrollBy({ top: off, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  // `toggle` does not bubble, so it is caught on the way down.
  card.addEventListener(
    'toggle',
    () => {
      scrolled = -Infinity;
      center();
    },
    true,
  );
  const meter = (): number => shownSheet?.bars[0]?.beats.length ?? grid?.meter ?? 4;

  function paintRow(): void {
    strip.show(shownSheet, grid);
    const working = status === WORKING || status === HEARING || status.startsWith('Getting');
    row.hidden = !status;
    row.querySelector('.follow-state')!.innerHTML = working ? `${icon(icons.loader, 14)} ${status}` : esc(status);
    row.querySelector<HTMLElement>('[data-f="stop"]')!.hidden = !working;
    row.querySelector<HTMLElement>('[data-f="again"]')!.hidden = working;
    const head = card.querySelector('.lyrics-head');
    if (!grid || working) menu.remove();
    else if (head) {
      menu.querySelector('p')!.textContent = `${Math.round(grid.bpm)} BPM. For the first button, tap as bar 1 begins.`;
      if (menu.parentElement !== head) head.append(menu);
    }
  }

  function mark(el: HTMLElement | null): void {
    if (el === current) return;
    current?.classList.remove('now');
    current?.style.removeProperty('--p');
    current = el;
    lastAt = -1;
    el?.classList.add('now');
    center();
  }

  /** Hears the chords once per recording; what was heard is remembered on this phone. */
  async function listen(): Promise<void> {
    if (!harmony.length || stopped) return;
    const seconds = Math.max(...harmony.map((b) => b.duration));
    const known = readHeard(songId);
    if (grid && known && Math.abs(known.seconds - seconds) < 0.5) return;
    status = HEARING;
    paintRow();
    let result = null;
    try {
      const { hearChords } = await import('./chordRun');
      result = await hearChords(harmony, meter());
    } catch {
      result = null;
    }
    if (gone) return;
    if (stopped) {
      status = 'Stopped.';
      paintRow();
      return;
    }
    if (result) {
      writeHeard(songId, { seconds, heard: result.heard });
      // Where the beat model found no bars, the chord changes say where they are.
      if (result.own && !grid?.bars) {
        grid = { ...result.own, start: result.own.bars[0], meter: meter() };
        writeGrid(songId, grid);
      }
    }
    status = result ? '' : 'Could not hear the chords.';
    paintRow();
    if (result) changed();
  }

  async function find(): Promise<void> {
    if (!buffer) return;
    status = WORKING;
    paintRow();
    // let the message show before the quick method keeps the page busy
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    let found: Grid | null = null;
    try {
      found = detectGrid(buffer!, meter());
    } catch {
      found = null;
    }
    // The beat model follows the band through tempo changes and finds the bars itself. It has to agree with the quick method on the tempo.
    try {
      const { modelBeats } = await import('./beatRun');
      const map = await modelBeats(buffer!, (text) => {
        status = text;
        paintRow();
      });
      status = WORKING;
      if (map) {
        const middle = (gaps: number[]): number => gaps.sort((x, y) => x - y)[Math.floor(gaps.length / 2)];
        const gap = middle(map.beats.slice(1).map((b, i) => b - map.beats[i]));
        const beats = Math.round(middle(map.bars.slice(1).map((b, i) => b - map.bars[i])) / gap);
        const ratio = found ? 60 / gap / found.bpm : 1;
        if ([1, 2, 0.5, 1.5, 2 / 3].some((r) => Math.abs(ratio / r - 1) < 0.08))
          found = { bpm: Math.round((60 / gap) * 1000) / 1000, start: map.bars[0], bars: map.bars.map((t) => Math.round(t * 100) / 100), meter: METERS.find((m) => m === beats) ?? 4 };
      }
    } catch {
      // the quick method's answer stands
    }
    if (gone) return;
    grid = found;
    if (grid) writeGrid(songId, grid);
    status = grid ? '' : 'No clear beat found';
    paintRow();
    changed();
    await listen();
  }

  async function run(): Promise<void> {
    stopped = false;
    if (!buffer) {
      status = WORKING;
      paintRow();
      await load();
      if (gone) return;
      if (!buffer) {
        status = 'The song is not loaded yet.';
        paintRow();
        return;
      }
    }
    if (grid) {
      status = '';
      await listen();
    } else await find();
    paintRow();
  }

  const detect = (): Promise<void> => (running ??= run().finally(() => (running = null)));

  // Tap a chord in the grid to play from there.
  card.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const bar = target.closest<HTMLElement>('.chord-grid .bar');
    if (!grid || !bar || bar.closest('.place') || target.closest('button')) return;
    const i = bars().indexOf(bar);
    if (i < 0) return;
    const m = meter();
    const seg = target.closest<HTMLElement>('.seg');
    let beat = 0;
    for (const s of bar.querySelectorAll<HTMLElement>('.seg')) {
      if (s === seg) break;
      beat += Number(/span (\d+)/.exec(s.style.gridColumn)?.[1] ?? 1);
    }
    const from = barStart(grid, m, i);
    seek(Math.max(0, from + (beat / m) * (barStart(grid, m, i + 1) - from)));
  });

  card.addEventListener('click', (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-f]')?.dataset.f;
    if (action === 'stop') {
      stopped = true;
      stopAnalysis();
    } else if (action === 'again') {
      menu.open = false;
      stopped = false;
      writeGrid(songId, null);
      writeHeard(songId, null);
      grid = null;
      changed();
      void detect();
    } else if (action === 'here' && grid) {
      menu.open = false;
      grid = startHere(grid, time());
      writeGrid(songId, grid);
      mark(null);
      changed();
      paintRow();
    }
  });

  paintRow();
  return {
    audio(next, parts) {
      buffer = next;
      harmony = parts;
    },
    detect,
    sheet(next) {
      shownSheet = next;
      paintRow();
    },
    tick(now) {
      const stamp = performance.now();
      if (stamp - checked > 500) {
        checked = stamp;
        paintRow();
      }
      strip.tick(now);
      const spot = grid ? barAt(grid, meter(), now) : null;
      const el = spot ? (bars()[spot.bar] ?? null) : null;
      if (!el || !spot) return mark(null);
      if (el !== current) mark(el);
      if (Math.abs(spot.at - lastAt) > 0.01) {
        lastAt = spot.at;
        el.style.setProperty('--p', spot.at.toFixed(3));
      }
    },
    dispose() {
      gone = true;
      window.removeEventListener('wheel', userScroll);
      window.removeEventListener('touchmove', userScroll);
      row.remove();
      menu.remove();
      document.removeEventListener('click', outside);
      strip.remove();
    },
  };
}
