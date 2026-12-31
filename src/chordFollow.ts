// Guitar mode: finds a song's beat and chords when asked, moves a line through the chord bars as it plays, and keeps the page on it.
import { canGenerate } from './guitar';
import { barAt, barStart, detectGrid, gridFromModel, readGrid, rescaleBars, startHere, writeGrid, type Grid } from './beats';
import type { BeatMap } from './beatModel';
import { readHeard, writeHeard } from './chordHeard';
import type { Sheet } from './chordModel';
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
  let notice = '';
  let failure: 'download' | 'size' | null = null;
  let work: 'idle' | 'working' | 'downloading' = 'idle';
  let progress = -1;
  let shownPercent = -1;
  let current: HTMLElement | null = null;
  let lastAt = -1;
  let checked = 0;
  let running: Promise<void> | null = null;
  let runController: AbortController | null = null;

  const row = document.createElement('div');
  row.className = 'follow';
  row.hidden = true;
  row.innerHTML = `<span class="follow-state" role="status" aria-live="polite"></span>
    <button type="button" data-f="again">Try again</button>
    <button type="button" data-f="file">Choose model file</button>
    <button type="button" data-f="stop">Stop</button>
    <div class="follow-progress" hidden><span role="progressbar" aria-label="Model download" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></span></div>
    <input type="file" accept=".onnx" hidden />`;
  card.prepend(row);
  const stateEl = row.querySelector<HTMLElement>('.follow-state')!;
  const stopButton = row.querySelector<HTMLElement>('[data-f="stop"]')!;
  const againButton = row.querySelector<HTMLElement>('[data-f="again"]')!;
  const fileButton = row.querySelector<HTMLElement>('[data-f="file"]')!;
  const progressEl = row.querySelector<HTMLElement>('.follow-progress')!;
  const progressBar = progressEl.querySelector<HTMLElement>('[role="progressbar"]')!;
  const fileInput = row.querySelector<HTMLInputElement>('input[type="file"]')!;

  const menu = document.createElement('details');
  menu.className = 'timing';
  menu.innerHTML = `<summary>${icon(icons.timing, 14)} <span>Timing</span></summary>
    <div class="timing-menu">
      <p class="muted small"></p>
      <button type="button" data-f="here">Bar 1 starts here</button>
      <button type="button" data-f="longer">Make bars longer</button>
      <button type="button" data-f="shorter">Make bars shorter</button>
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
  // The open grid doubles as a seek bar, so the bar being played is kept a third of the way down, so what comes next is in view, unless the reader is scrolling.
  let scrolled = -Infinity;
  const userScroll = (): void => void (scrolled = performance.now());
  window.addEventListener('wheel', userScroll, { passive: true });
  window.addEventListener('touchmove', userScroll, { passive: true });
  function center(): void {
    if (!current?.closest('.full-grid[open]') || performance.now() - scrolled < 4000) return;
    const box = current.getBoundingClientRect();
    const off = box.top + box.height / 2 - window.innerHeight / 3;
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
    const working = work !== 'idle';
    const text = status || notice;
    row.hidden = !text && !working;
    stateEl.innerHTML = working && status ? `${icon(icons.loader, 14)} ${esc(status)}` : esc(text);
    stopButton.hidden = !working;
    againButton.hidden = working || (!text && !failure);
    fileButton.hidden = failure === null || working;
    const downloading = work === 'downloading' && progress >= 0;
    progressEl.hidden = !downloading;
    if (downloading) {
      const percent = Math.max(0, Math.min(100, Math.round(progress * 100)));
      progressBar.style.width = `${percent}%`;
      progressBar.setAttribute('aria-valuenow', String(percent));
    }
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
    work = 'working';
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
    work = 'idle';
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
    work = 'working';
    progress = -1;
    shownPercent = -1;
    status = WORKING;
    notice = '';
    paintRow();
    // let the message show before the quick method keeps the page busy
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    if (stopped || gone) return;
    let found: Grid | null = null;
    try {
      found = detectGrid(buffer!, meter());
    } catch {
      found = null;
    }
    // The beat model follows the band through tempo changes and finds the bars itself. The quick grid is only the fallback.
    let map: BeatMap | null = null;
    const abort = new AbortController();
    runController = abort;
    try {
      const { modelBeats } = await import('./beatRun');
      map = await modelBeats(
        buffer!,
        (text) => {
          if (stopped || gone) return;
          if (text.startsWith('Getting')) {
            work = 'downloading';
            if (progress < 0) progress = 0;
            shownPercent = -1;
          } else {
            work = 'working';
            progress = -1;
          }
          status = text;
          paintRow();
        },
        {
          signal: abort.signal,
          onProgress: (loaded, total) => {
            if (stopped || gone) return;
            const fraction = total > 0 ? Math.max(0, Math.min(1, loaded / total)) : 0;
            const percent = Math.round(fraction * 100);
            progress = fraction;
            work = 'downloading';
            if (percent === shownPercent) return;
            shownPercent = percent;
            status = `Getting the accurate model (83 MB) ${percent}%`;
            paintRow();
          },
          onModelError: (error) => {
            failure = error;
          },
        },
      );
    } catch {
      map = null;
    } finally {
      if (runController === abort) runController = null;
    }
    if (stopped || gone) return;
    work = 'idle';
    progress = -1;
    const fromModel = map ? gridFromModel(map, meter()) : null;
    if (fromModel) found = fromModel;
    grid = found;
    if (grid) writeGrid(songId, grid);
    if (failure) {
      notice = failure === 'download' ? 'The accurate model did not download.' : 'The accurate model file was not the right size.';
      if (map) notice += ' Using the small model.';
      status = grid ? '' : notice;
    } else {
      notice = '';
      status = grid ? '' : 'No clear beat found';
    }
    paintRow();
    changed();
    await listen();
  }

  async function useFile(file: File): Promise<void> {
    if (work !== 'idle') return;
    stopped = false;
    failure = null;
    notice = '';
    work = 'working';
    status = 'Reading the model file.';
    paintRow();
    let error: 'download' | 'size' | null = null;
    try {
      const { storeModelFile } = await import('./accurateModel');
      const outcome = await storeModelFile(file);
      error = outcome.error === 'download' ? 'download' : outcome.error ? 'size' : null;
    } catch {
      error = 'size';
    }
    if (gone) return;
    work = 'idle';
    if (error) {
      failure = error === 'download' ? 'download' : 'size';
      status = 'That file is not the accurate model.';
      paintRow();
      return;
    }
    writeGrid(songId, null);
    writeHeard(songId, null);
    grid = null;
    changed();
    status = '';
    void detect();
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file && !gone) void useFile(file);
  });

  async function run(): Promise<void> {
    stopped = false;
    failure = null;
    notice = '';
    if (!buffer) {
      work = 'working';
      status = WORKING;
      paintRow();
      await load();
      if (gone) return;
      if (!buffer) {
        work = 'idle';
        status = 'The song is not loaded yet.';
        paintRow();
        return;
      }
    }
    if (grid) {
      work = 'idle';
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
      runController?.abort();
      stopAnalysis();
      work = 'idle';
      progress = -1;
      status = 'Stopped.';
      paintRow();
    } else if (action === 'file') {
      fileInput.click();
    } else if (action === 'again') {
      menu.open = false;
      stopped = false;
      failure = null;
      notice = '';
      writeGrid(songId, null);
      writeHeard(songId, null);
      grid = null;
      changed();
      void detect();
    } else if ((action === 'longer' || action === 'shorter') && grid) {
      menu.open = false;
      grid = rescaleBars(grid, action);
      writeGrid(songId, grid);
      mark(null);
      changed();
      paintRow();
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
      runController?.abort();
      window.removeEventListener('wheel', userScroll);
      window.removeEventListener('touchmove', userScroll);
      row.remove();
      menu.remove();
      document.removeEventListener('click', outside);
      strip.remove();
    },
  };
}
