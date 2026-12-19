import { SCALE_STEPS, type KeyGuess } from './key';
import { MIC_GAP_SECONDS } from './mic';
import { midiToName } from './note';

export interface LivePoint {
  /** AudioContext time of the frame, in seconds. */
  time: number;
  midi: number;
}

/** Rows shown: two octaves plus the top note. */
export const GRAPH_ROWS = 25;
export const VISIBLE_SECONDS = 8;
const KEEP_SECONDS = VISIBLE_SECONDS + 2;
const GUTTER = 40;
const CYAN = '#38bdf8';
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

/** Lowest row for the starting view: the key's tonic sits in the middle of the window. */
export function startLow(key: KeyGuess | null): number {
  if (!key) return 60 - 12;
  const tonic = ((Math.round(key.tonic) % 12) + 12) % 12;
  // Tonic nearest to middle C (C4 = 60), so the window sits in a normal singing range.
  const reference = 60 + (tonic > 6 ? tonic - 12 : tonic);
  return reference - 12;
}

/** Moves the window by whole octaves until `midi` is inside it; unchanged if already inside. */
export function followLow(low: number, midi: number): number {
  const high = low + GRAPH_ROWS - 1;
  const note = Math.round(midi);
  if (note >= low && note <= high) return low;
  const octaves = note < low ? -Math.ceil((low - note) / 12) : Math.ceil((note - high) / 12);
  return low + octaves * 12;
}

/** Appends a frame and drops frames too old to be drawn. Returns the same array. */
export function pushPoint(points: LivePoint[], point: LivePoint): LivePoint[] {
  points.push(point);
  const cutoff = point.time - KEEP_SECONDS;
  let drop = 0;
  while (drop < points.length && points[drop].time < cutoff) drop++;
  if (drop > 0) points.splice(0, drop);
  return points;
}

export interface GraphState {
  points: readonly LivePoint[];
  /** AudioContext time that maps to the right edge of the graph. */
  now: number;
  low: number;
  key: KeyGuess | null;
}

export function drawGraph(canvas: HTMLCanvasElement, state: GraphState): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const graphW = w - GUTTER;
  const rowH = h / GRAPH_ROWS;
  const high = state.low + GRAPH_ROWS - 1;
  const yOf = (midi: number) => (high - midi + 0.5) * rowH;
  const pps = graphW / VISIBLE_SECONDS;
  const xOf = (time: number) => w + (time - state.now) * pps;

  const steps = state.key ? new Set(SCALE_STEPS[state.key.mode]) : null;
  const tonic = state.key ? ((Math.round(state.key.tonic) % 12) + 12) % 12 : 0;
  ctx.font = `600 ${Math.max(8, Math.min(11, rowH * 0.8))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < GRAPH_ROWS; i++) {
    const midi = high - i;
    const y = i * rowH;
    const pc = ((midi % 12) + 12) % 12;
    const step = (pc - tonic + 12) % 12;
    const inScale = steps?.has(step) ?? false;
    if (BLACK_KEYS.has(pc)) {
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(GUTTER, y, graphW, rowH);
    }
    if (inScale) {
      ctx.fillStyle = step === 0 ? 'rgba(215,255,100,0.22)' : 'rgba(215,255,100,0.09)';
      ctx.fillRect(GUTTER, y, graphW, rowH);
    }
    ctx.strokeStyle = pc === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(GUTTER, Math.round(y + rowH) + 0.5);
    ctx.lineTo(w, Math.round(y + rowH) + 0.5);
    ctx.stroke();
    // Label the scale notes (or every C when no key) so rows are easy to read.
    if (steps ? inScale : pc === 0) {
      ctx.fillStyle = step === 0 && steps ? '#d7ff64' : '#8d97a5';
      ctx.fillText(midiToName(midi), GUTTER / 2, y + rowH / 2 + 0.5);
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(GUTTER, 0, graphW, h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = CYAN;
  ctx.lineWidth = 3;
  ctx.fillStyle = CYAN;
  let prev: LivePoint | null = null;
  let run: LivePoint[] = [];
  const flush = () => {
    if (run.length === 1) {
      ctx.beginPath();
      ctx.arc(xOf(run[0].time), yOf(run[0].midi), 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (run.length > 1) {
      ctx.beginPath();
      run.forEach((p, i) => {
        const x = xOf(p.time);
        const y = yOf(p.midi);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    run = [];
  };
  for (const p of state.points) {
    if (prev && p.time - prev.time > MIC_GAP_SECONDS) flush();
    run.push(p);
    prev = p;
  }
  flush();
  ctx.restore();

  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath();
  ctx.moveTo(GUTTER + 0.5, 0);
  ctx.lineTo(GUTTER + 0.5, h);
  ctx.stroke();
}
