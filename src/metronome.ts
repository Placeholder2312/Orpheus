// Guitar mode: a click for practice. It always plays the song's own tempo and lands on its beats; if the tempo found is wrong, tapping the beat sets the right one.
import { nextBeat, readGrid, rescaleBars, startDelay, writeGrid, type Grid } from './beats';
import { shareAnalysis } from './analysisSync';
import { icon, icons } from './ui';

interface Options {
  songId: string;
  playing: () => boolean;
  time: () => number;
  /** The word on the on/off button. */
  name?: string;
}

export interface Metronome {
  /** When the metronome is running and the beat is known: how long to hold a start from `from`, so bar 1 falls on its high click. */
  align(from: number): (() => number) | null;
  /** Keeps it silent while something else is counting; it comes back by itself once the song plays. */
  quiet(on: boolean): void;
  dispose(): void;
}

const MIN = 30;
const MAX = 260;
const AHEAD = 0.15;
const clamp = (bpm: number): number => Math.min(MAX, Math.max(MIN, Math.round(bpm)));
const TAP_RESET = 2.5;
const TAP_KEEP = 8;

/** The tempo of a run of taps (times in seconds), once there are three; a long pause starts a new run. */
export function tapTempo(taps: number[]): number | null {
  const run: number[] = [];
  for (const tap of taps) {
    if (run.length && tap - run[run.length - 1] > TAP_RESET) run.length = 0;
    run.push(tap);
  }
  const recent = run.slice(-TAP_KEEP);
  if (recent.length < 3) return null;
  const gaps = recent.slice(1).map((time, i) => time - recent[i]).sort((a, b) => a - b);
  const bpm = 60 / gaps[Math.floor(gaps.length / 2)];
  return Number.isFinite(bpm) ? clamp(bpm) : null;
}

/**
 * The song's grid once the person says its tempo is `bpm`. A grid found at half or double the real tempo keeps
 * its bars and is just split or joined; anything else becomes an even beat, starting at `at` (where the last tap fell).
 */
export function gridFromTaps(grid: Grid | null, bpm: number, at: number | null): Grid {
  if (grid) {
    const ratio = bpm / grid.bpm;
    if (Math.abs(ratio - 2) < 0.16) return rescaleBars(grid, 'shorter');
    if (Math.abs(ratio - 0.5) < 0.04) return rescaleBars(grid, 'longer');
    if (Math.abs(ratio - 1) < 0.04) return grid;
  }
  const beat = 60 / bpm;
  const start = at === null ? 0 : Math.round((at % (beat * (grid?.meter ?? 4))) * 100) / 100;
  return { bpm, start, by: 'hand', ...(grid?.meter ? { meter: grid.meter } : {}) };
}

/** One metronome click at clock time `at`; the first beat of a bar is higher. */
export function clickAt(context: AudioContext, at: number, first: boolean): void {
  const tone = context.createOscillator();
  const gain = context.createGain();
  tone.frequency.value = first ? 1600 : 1000;
  gain.gain.setValueAtTime(0.6, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
  tone.connect(gain).connect(context.destination);
  tone.start(at);
  tone.stop(at + 0.06);
}

export function mountMetronome(container: Element, { songId, playing, time, name = 'Click' }: Options): Metronome {
  const row = document.createElement('div');
  // Laid out like a volume row, so it reads as one more channel.
  row.className = 'mix-row metronome';
  row.innerHTML = `<span class="mix-label">Tap</span>
    <div class="metro-tempo">
      <button type="button" class="metro-tap" aria-label="Tap the beat to set the tempo"><output>–</output></button>
    </div>
    <button type="button" class="mix-mute metro-toggle" aria-pressed="false" aria-label="Metronome">${icon(icons.metronome, 18)}<span>${name}</span></button>`;
  container.append(row);
  const toggle = row.querySelector<HTMLButtonElement>('.metro-toggle')!;
  const tap = row.querySelector<HTMLButtonElement>('.metro-tap')!;
  const shown = row.querySelector<HTMLOutputElement>('output')!;

  let context: AudioContext | null = null;
  let timer = 0;
  let grid: Grid | null = readGrid(songId);
  let read = 0;
  let last = -Infinity; // song time of the last click sent out
  let due = 0; // clock time of the next free-running click
  let count = 0;
  let held = false;

  const gap = (): number => 60 / (grid?.bpm ?? 80);

  function paint(): void {
    const value = grid ? String(Math.round(grid.bpm)) : '–';
    if (shown.textContent !== value) shown.textContent = value;
    toggle.disabled = !grid && !context;
  }

  function step(): void {
    if (!context) return;
    const stamp = performance.now();
    if (stamp - read > 500) {
      read = stamp;
      grid = readGrid(songId);
    }
    const following = playing() && !!grid;
    paint();
    const clock = context.currentTime;
    if (following) {
      held = false;
      const now = time();
      // taking over from its own clicks: the one already sent out must not sound twice
      if (due && last === -Infinity) last = now + (due - gap() - clock) + gap() / 2;
      if (now < last - 0.5) last = -Infinity; // went back
      const meter = grid!.meter ?? 4;
      let beat = nextBeat(grid!, meter, Math.max(now - 0.03, last + 0.05));
      while (beat.time < now + AHEAD) {
        clickAt(context, clock + Math.max(0, beat.time - now), beat.first);
        last = beat.time;
        beat = nextBeat(grid!, meter, last + 0.05);
      }
      due = 0;
      return;
    }
    last = -Infinity;
    if (held || !grid) {
      due = 0;
      return;
    }
    if (due < clock) {
      due = clock + 0.05;
      count = 0;
    }
    while (due < clock + AHEAD) {
      clickAt(context, due, count++ % (grid?.meter ?? 4) === 0);
      due += gap();
    }
  }

  function stop(): void {
    window.clearInterval(timer);
    void context?.close().catch(() => {});
    context = null;
    due = 0;
    last = -Infinity;
  }

  let taps: number[] = [];
  tap.addEventListener('click', () => {
    const stamp = performance.now() / 1000;
    taps.push(stamp);
    taps = taps.slice(-TAP_KEEP * 2);
    const bpm = tapTempo(taps);
    if (!bpm) return;
    // where the last tap fell in the song, so the clicks line up with the person's tapping
    const here = playing() ? time() : null;
    grid = gridFromTaps(grid ?? readGrid(songId), bpm, here);
    writeGrid(songId, grid);
    shareAnalysis(songId);
    paint();
  });

  toggle.addEventListener('click', () => {
    const on = !context;
    toggle.setAttribute('aria-pressed', String(on));
    if (!on) {
      stop();
      return paint();
    }
    context = new AudioContext();
    void context.resume().catch(() => {});
    read = 0;
    timer = window.setInterval(step, 25);
    step();
  });
  paint();

  return {
    align(from) {
      grid = readGrid(songId);
      if (!context || !grid) return null;
      const meter = grid.meter ?? 4;
      let down = nextBeat(grid, meter, from);
      while (!down.first) down = nextBeat(grid, meter, down.time + 0.05);
      const offset = down.time - from;
      return () => {
        if (!context || !due) return 0;
        const beat = gap();
        return startDelay(due + ((meter - (count % meter)) % meter) * beat, meter * beat, offset, context.currentTime);
      };
    },
    quiet(on) {
      held = on;
    },
    dispose() {
      stop();
      row.remove();
    },
  };
}
