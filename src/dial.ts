import { midiToHz } from './note';

/** Time constant for easing the needle, in seconds. Larger is calmer. */
const SMOOTHING_SECONDS = 0.1;
/** A new note is shown only once the pitch is this far (in semitones) from the current one. */
const NOTE_HYSTERESIS = 0.62;
/** Jumps bigger than this (semitones) snap instead of easing. */
const SNAP_SEMITONES = 2;
const IN_TUNE_CENTS = 5;

/**
 * Turns raw, jumpy pitch readings into a calm needle position and a stable note name.
 * Feed it the latest reading with `setTarget` (null for silence) and call `step` every frame.
 */
export class DialState {
  /** Smoothed pitch as a fractional MIDI note. */
  midi = 60;
  /** Note currently shown (whole MIDI number), changes only with hysteresis. */
  note = 60;
  /** Whether a pitch was ever heard since the last reset. */
  heard = false;
  /** True while a voice is currently being detected. */
  live = false;
  /** 0 to 1, how visible the needle is; fades while silent. */
  strength = 0;
  private target: number | null = null;

  setTarget(midi: number | null): void {
    this.target = midi;
  }

  reset(): void {
    this.target = null;
    this.heard = false;
    this.live = false;
    this.strength = 0;
    this.midi = 60;
    this.note = 60;
  }

  step(dtSeconds: number): void {
    const dt = Math.max(0, Math.min(0.25, dtSeconds));
    if (this.target !== null) {
      if (!this.heard || Math.abs(this.target - this.midi) > SNAP_SEMITONES) {
        this.midi = this.target;
        this.note = Math.round(this.midi);
      } else {
        this.midi += (this.target - this.midi) * (1 - Math.exp(-dt / SMOOTHING_SECONDS));
      }
      this.heard = true;
      this.live = true;
      if (Math.abs(this.midi - this.note) > NOTE_HYSTERESIS) this.note = Math.round(this.midi);
    } else {
      this.live = false;
    }
    const goal = this.live ? 1 : 0;
    this.strength += (goal - this.strength) * (1 - Math.exp(-dt / (this.live ? 0.06 : 0.35)));
  }

  /** Distance from the shown note in cents, limited to the dial range. */
  get cents(): number {
    return Math.max(-50, Math.min(50, (this.midi - this.note) * 100));
  }

  get inTune(): boolean {
    return this.live && Math.abs(this.cents) <= IN_TUNE_CENTS;
  }

  get hz(): number {
    return midiToHz(this.midi);
  }
}

export function describeCents(cents: number): string {
  const rounded = Math.round(cents);
  if (Math.abs(rounded) <= IN_TUNE_CENTS) return 'In tune';
  return rounded > 0 ? `${rounded} cents sharp` : `${-rounded} cents flat`;
}

const MAJOR_TICK_EVERY = 10;
const MINOR_TICK_EVERY = 2;
const SWEEP_DEGREES = 52;
const STRIP_SPACING = 64;
const ACCENT = '#d7ff64';

/** Draws the note strip and the speedometer-style gauge. */
export function drawDial(
  canvas: HTMLCanvasElement,
  state: DialState,
  noteNames: readonly string[],
  targetPc: number | null = null,
): void {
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

  const cx = w / 2;

  // Before a voice is heard, centre the strip on the song's starting note so it is visible.
  const nearestTarget = (from: number): number => {
    for (let d = 0; d < 12; d++) {
      for (const n of [from + d, from - d]) if (((n % 12) + 12) % 12 === targetPc) return n;
    }
    return from;
  };
  const view = state.heard || targetPc === null ? state.midi : nearestTarget(Math.round(state.midi));
  const viewNote = state.heard || targetPc === null ? state.note : Math.round(view);

  // Note strip: neighbours slide past as the pitch moves, the shown note is large.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const stripY = 34;
  for (let n = viewNote - 4; n <= viewNote + 4; n++) {
    const x = cx + (n - view) * STRIP_SPACING;
    if (x < -30 || x > w + 30) continue;
    const pc = ((n % 12) + 12) % 12;
    const isNote = n === viewNote;
    const fromCentre = Math.min(1, Math.abs(x - cx) / (w / 2));
    ctx.globalAlpha = (isNote ? 1 : 0.55) * (1 - fromCentre * 0.6) * (state.heard ? 1 : 0.6);
    ctx.fillStyle = isNote && state.heard ? (state.inTune ? ACCENT : '#e8eaed') : '#8d97a5';
    ctx.font = `${isNote ? 700 : 600} ${isNote ? 44 : 26}px Figtree, system-ui, sans-serif`;
    ctx.fillText(noteNames[pc], x, stripY);
    if (isNote && state.heard) {
      ctx.font = '600 15px Figtree, system-ui, sans-serif';
      ctx.textAlign = 'left';
      const octave = Math.floor(n / 12) - 1;
      ctx.fillText(String(octave), x + ctx.measureText(noteNames[pc]).width * 0.5 + 18, stripY + 12);
      ctx.textAlign = 'center';
    }
  }
  ctx.globalAlpha = 1;

  // Song's starting note: the nearest one to the needle gets a lime bar, or an edge arrow when off-screen.
  if (targetPc !== null) {
    const t = nearestTarget(Math.round(view));
    const tx = cx + (t - view) * STRIP_SPACING;
    ctx.fillStyle = ACCENT;
    ctx.strokeStyle = ACCENT;
    ctx.textAlign = 'center';
    if (tx >= 24 && tx <= w - 24) {
      const isNow = t === state.note && state.heard;
      const half = isNow ? 30 : 20;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(tx - half, stripY + 32);
      ctx.lineTo(tx + half, stripY + 32);
      ctx.stroke();
      ctx.font = '700 10px Figtree, system-ui, sans-serif';
      ctx.fillText('SCALE', tx, stripY + 44);
    } else {
      const left = tx < 24;
      ctx.font = '700 12px Figtree, system-ui, sans-serif';
      ctx.textAlign = left ? 'left' : 'right';
      ctx.fillText(left ? `◀ ${noteNames[targetPc]}` : `${noteNames[targetPc]} ▶`, left ? 8 : w - 8, stripY + 40);
    }
    ctx.textAlign = 'center';
  }

  // Gauge
  const radius = Math.min(150, w * 0.4);
  const pivotY = h - 12;
  const angleOf = (cents: number) => ((cents / 50) * SWEEP_DEGREES * Math.PI) / 180;
  const point = (cents: number, r: number): [number, number] => {
    const a = angleOf(cents);
    return [cx + Math.sin(a) * r, pivotY - Math.cos(a) * r];
  };

  ctx.lineCap = 'round';
  for (let c = -50; c <= 50; c += MINOR_TICK_EVERY) {
    const major = c % MAJOR_TICK_EVERY === 0;
    const centre = c === 0;
    const len = centre ? 36 : major ? 26 : 10;
    const [x1, y1] = point(c, radius);
    const [x2, y2] = point(c, radius + len);
    ctx.strokeStyle = centre ? ACCENT : major ? 'rgba(232,234,237,0.85)' : 'rgba(232,234,237,0.4)';
    ctx.lineWidth = centre ? 4 : major ? 3 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  // Arc line under the ticks
  ctx.strokeStyle = 'rgba(232,234,237,0.3)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, pivotY, radius, -Math.PI / 2 + angleOf(-50), -Math.PI / 2 + angleOf(50));
  ctx.stroke();

  // Edge labels
  ctx.fillStyle = '#8d97a5';
  ctx.font = '600 13px Figtree, system-ui, sans-serif';
  const [lx, ly] = point(-50, radius + 48);
  const [rx, ry] = point(50, radius + 48);
  ctx.textAlign = 'center';
  ctx.fillText('Flat', lx, ly);
  ctx.fillText('Sharp', rx, ry);

  // Needle
  if (state.heard) {
    ctx.globalAlpha = 0.25 + 0.75 * state.strength;
    ctx.strokeStyle = state.inTune ? ACCENT : '#ffffff';
    ctx.lineWidth = 3.5;
    const [nx, ny] = point(state.cents, radius + 22);
    ctx.beginPath();
    ctx.moveTo(cx, pivotY);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = '#3a4150';
  ctx.beginPath();
  ctx.arc(cx, pivotY, 6, 0, Math.PI * 2);
  ctx.fill();
}
