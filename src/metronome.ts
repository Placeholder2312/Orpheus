// Guitar mode: a click for practice. While the song plays it lands on the song's own beats; otherwise it runs at the tempo shown.
import { nextBeat, readGrid, startDelay, type Grid } from './beats';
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
  const key = `orpheus.metro.${songId}`;
  let mine: number | null = null;
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved) mine = clamp(saved);
  } catch {
    // start from the song's tempo
  }

  const row = document.createElement('div');
  // Laid out like a volume row, so it reads as one more channel.
  row.className = 'mix-row metronome';
  row.innerHTML = `<span class="mix-label">BPM</span>
    <div class="metro-tempo">
      <button type="button" data-bpm="-1" aria-label="Slower">${icon(icons.minus, 16)}</button>
      <input type="number" inputmode="numeric" min="${MIN}" max="${MAX}" aria-label="Beats per minute" />
      <button type="button" data-bpm="1" aria-label="Faster">${icon(icons.plus, 16)}</button>
    </div>
    <button type="button" class="mix-mute metro-toggle" aria-pressed="false" aria-label="Metronome">${icon(icons.metronome, 18)}<span>${name}</span></button>`;
  container.append(row);
  const toggle = row.querySelector<HTMLButtonElement>('.metro-toggle')!;
  const tempo = row.querySelector<HTMLElement>('.metro-tempo')!;
  const input = row.querySelector<HTMLInputElement>('input')!;
  const unit = row.querySelector<HTMLElement>('.mix-label')!;

  let context: AudioContext | null = null;
  let timer = 0;
  let grid: Grid | null = readGrid(songId);
  let read = 0;
  let last = -Infinity; // song time of the last click sent out
  let due = 0; // clock time of the next free-running click
  let count = 0;
  let held = false;

  const bpm = (): number => mine ?? clamp(grid?.bpm ?? 80);
  const gap = (): number => 60 / (mine ?? grid?.bpm ?? 80);

  function paint(following: boolean): void {
    const value = String(following ? Math.round(grid!.bpm) : bpm());
    if (document.activeElement !== input && input.value !== value) input.value = value;
    input.disabled = following;
    tempo.querySelectorAll('button').forEach((b) => (b.disabled = following));
    unit.textContent = following ? 'Song' : 'BPM';
  }

  function step(): void {
    if (!context) return;
    const stamp = performance.now();
    if (stamp - read > 500) {
      read = stamp;
      grid = readGrid(songId);
    }
    const following = playing() && !!grid;
    paint(following);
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
    if (held) {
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

  function set(value: number): void {
    mine = clamp(value);
    try {
      localStorage.setItem(key, String(mine));
    } catch {
      // the tempo just will not be remembered
    }
    paint(false);
  }

  toggle.addEventListener('click', () => {
    const on = !context;
    toggle.setAttribute('aria-pressed', String(on));
    if (!on) {
      stop();
      return paint(false);
    }
    context = new AudioContext();
    void context.resume().catch(() => {});
    read = 0;
    timer = window.setInterval(step, 25);
    step();
  });
  row.querySelectorAll<HTMLButtonElement>('[data-bpm]').forEach((button) => button.addEventListener('click', () => set(bpm() + Number(button.dataset.bpm))));
  input.addEventListener('change', () => (Number(input.value) ? set(Number(input.value)) : paint(false)));

  paint(false);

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
