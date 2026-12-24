// Scrolling note graph, a trimmed version of Eurydice's: orange is the song, blue is the singer.
import type { NoteBlock, PitchFrame } from './blocks';
import { MIC_GAP_SECONDS } from './mic';

const VISIBLE_SECONDS = 8;
const PLAYHEAD = 0.3;

export interface RollState {
  notes: readonly NoteBlock[];
  mic: readonly PitchFrame[];
  time: number;
  /** Semitones the song is moved to the group's key. */
  shift: number;
  /** Lowest row shown, and how many rows. */
  low: number;
  rows: number;
}

/** Rows that fit this song's notes. */
export function rollRange(notes: readonly NoteBlock[], shift: number): { low: number; rows: number } {
  if (!notes.length) return { low: 48, rows: 24 };
  const sorted = notes.map((note) => note.midi + shift).sort((a, b) => a - b);
  // the odd wrong reading should not squash everything else
  const bottom = sorted[Math.floor(sorted.length * 0.02)];
  const top = sorted[Math.floor((sorted.length - 1) * 0.98)];
  const rows = Math.max(18, Math.min(30, top - bottom + 5));
  return { low: Math.round((bottom + top) / 2 - rows / 2), rows };
}

export function drawRoll(canvas: HTMLCanvasElement, state: RollState): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const ctx = canvas.getContext('2d');
  if (!w || !h || !ctx) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const rowH = h / state.rows;
  const pps = w / VISIBLE_SECONDS;
  const head = w * PLAYHEAD;
  const x = (time: number): number => head + (time - state.time) * pps;
  const y = (midi: number): number => (state.low + state.rows - 0.5 - midi) * rowH;

  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  for (let row = 0; row < state.rows; row += 2) ctx.fillRect(0, row * rowH, w, rowH);

  const barH = Math.max(4, rowH * 0.8);
  ctx.fillStyle = '#f08a1c';
  for (const note of state.notes) {
    const x1 = x(note.start);
    if (x1 > w) break;
    const x2 = x(note.end);
    if (x2 < 0) continue;
    ctx.beginPath();
    ctx.roundRect(x1, y(note.midi + state.shift) - barH / 2, Math.max(2, x2 - x1), barH, 3);
    ctx.fill();
  }

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let last = -Infinity;
  for (const point of state.mic) {
    if (point.time - last > MIC_GAP_SECONDS || point.time < last) ctx.moveTo(x(point.time), y(point.midi));
    ctx.lineTo(x(point.time), y(point.midi));
    last = point.time;
  }
  ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.fillRect(head, 0, 1.5, h);
}
