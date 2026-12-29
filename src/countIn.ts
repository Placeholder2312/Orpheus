// The count-in itself: loads the song, clicks one bar, then starts it. Whether it is on is remembered on this device.
import { readGrid } from './beats';
import { countPlan } from './countInPlan';
import { clickAt } from './metronome';
import type { PlayerLoad, TrackPlayer } from './player';

const KEY = 'orpheus.countin';

export function countInOn(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setCountIn(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // it just will not be remembered
  }
}

function ownTempo(songId: string): number | null {
  try {
    return Number(localStorage.getItem(`orpheus.metro.${songId}`)) || null;
  } catch {
    return null;
  }
}

interface Options {
  player: TrackPlayer;
  load: PlayerLoad;
  songId: string;
  /** Each count as it sounds; 0 while the song is still loading. */
  show: (count: number) => void;
  /** Starts the song. */
  play: () => void;
}

/** Must be called from a tap or key press, so the clicks are allowed to sound. Returns the cancel. */
export function countIn({ player, load, songId, show, play }: Options): () => void {
  const context = new AudioContext();
  void context.resume().catch(() => {});
  const timers: number[] = [];
  let over = false;
  const close = (): void => void context.close().catch(() => {});
  show(0);
  void player.preload(load).then(() => {
    if (over) return;
    const { beats, gap } = countPlan(readGrid(songId), ownTempo(songId));
    const first = context.currentTime + 0.1;
    const after = (seconds: number, run: () => void): void => void timers.push(window.setTimeout(run, seconds * 1000));
    for (let i = 0; i < beats; i++) {
      clickAt(context, first + i * gap, i === 0);
      after(0.1 + i * gap, () => show(i + 1));
    }
    after(0.1 + beats * gap, play);
    after(0.3 + beats * gap, () => {
      over = true;
      close();
    });
  });
  return () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    if (!over) close();
    over = true;
  };
}
