// Guitar mode: a click for practice. While the song plays it lands on the song's own beats; otherwise it runs at the tempo shown.
import { nextBeat, readGrid, type Grid } from './beats';
import { icon, icons } from './ui';

interface Options {
  songId: string;
  playing: () => boolean;
  time: () => number;
}

export interface Metronome {
  dispose(): void;
}

const MIN = 30;
const MAX = 260;
const AHEAD = 0.15;
const clamp = (bpm: number): number => Math.min(MAX, Math.max(MIN, Math.round(bpm)));

export function mountMetronome(after: Element, { songId, playing, time }: Options): Metronome {
  const key = `orpheus.metro.${songId}`;
  let mine: number | null = null;
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved) mine = clamp(saved);
  } catch {
    // start from the song's tempo
  }

  const row = document.createElement('div');
  row.className = 'metronome';
  row.innerHTML = `<button type="button" class="metro-toggle" aria-pressed="false">${icon(icons.metronome, 16)} <span>Metronome</span></button>
    <div class="metro-tempo" hidden>
      <button type="button" data-bpm="-1" aria-label="Slower">${icon(icons.minus, 16)}</button>
      <label><input type="number" inputmode="numeric" min="${MIN}" max="${MAX}" aria-label="Beats per minute" /> BPM</label>
      <button type="button" data-bpm="1" aria-label="Faster">${icon(icons.plus, 16)}</button>
      <p class="muted small" hidden>with the song</p>
    </div>`;
  after.after(row);
  const toggle = row.querySelector<HTMLButtonElement>('.metro-toggle')!;
  const tempo = row.querySelector<HTMLElement>('.metro-tempo')!;
  const input = row.querySelector<HTMLInputElement>('input')!;
  const note = row.querySelector<HTMLElement>('p')!;

  let context: AudioContext | null = null;
  let timer = 0;
  let grid: Grid | null = null;
  let read = 0;
  let last = -Infinity; // song time of the last click sent out
  let due = 0; // clock time of the next free-running click
  let count = 0;

  const bpm = (): number => mine ?? clamp(grid?.bpm ?? 80);

  function click(at: number, first: boolean): void {
    if (!context) return;
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = first ? 1600 : 1000;
    gain.gain.setValueAtTime(0.6, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    tone.connect(gain).connect(context.destination);
    tone.start(at);
    tone.stop(at + 0.06);
  }

  function paint(following: boolean): void {
    const value = String(following ? Math.round(grid!.bpm) : bpm());
    if (document.activeElement !== input && input.value !== value) input.value = value;
    input.disabled = following;
    tempo.querySelectorAll('button').forEach((b) => (b.hidden = following));
    note.hidden = !following;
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
      const now = time();
      if (now < last - 0.5) last = -Infinity; // went back
      const meter = grid!.meter ?? 4;
      let beat = nextBeat(grid!, meter, Math.max(now, last + 0.05));
      while (beat.time < now + AHEAD) {
        click(clock + Math.max(0, beat.time - now), beat.first);
        last = beat.time;
        beat = nextBeat(grid!, meter, last + 0.05);
      }
      due = 0;
      return;
    }
    last = -Infinity;
    if (due < clock) {
      due = clock + 0.05;
      count = 0;
    }
    while (due < clock + AHEAD) {
      click(due, count++ % (grid?.meter ?? 4) === 0);
      due += 60 / bpm();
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
    tempo.hidden = !on;
    if (!on) {
      note.hidden = true;
      return stop();
    }
    context = new AudioContext();
    void context.resume().catch(() => {});
    read = 0;
    timer = window.setInterval(step, 25);
    step();
  });
  row.querySelectorAll<HTMLButtonElement>('[data-bpm]').forEach((button) => button.addEventListener('click', () => set(bpm() + Number(button.dataset.bpm))));
  input.addEventListener('change', () => (Number(input.value) ? set(Number(input.value)) : paint(false)));

  return {
    dispose() {
      stop();
      row.remove();
    },
  };
}
