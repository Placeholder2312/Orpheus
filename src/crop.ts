import type { Song } from './types';

/** Where a song starts and stops in the show. The recording itself is never changed. */
export interface Crop {
  start: number;
  end: number;
}

const KEY = 'orpheus.crops';
const MIN_LENGTH = 1;

function readAll(): Record<string, Crop> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Partial<Crop>>;
    const out: Record<string, Crop> = {};
    for (const [id, c] of Object.entries(parsed)) {
      if (typeof c?.start === 'number' && typeof c.end === 'number' && Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end - c.start >= MIN_LENGTH) out[id] = { start: c.start, end: c.end };
    }
    return out;
  } catch {
    return {};
  }
}

export function readCrop(song: Song): Crop | null {
  const c = readAll()[song.id];
  if (!c) return null;
  const duration = song.duration || 0;
  return { start: c.start, end: duration > 0 ? Math.min(c.end, duration) : c.end };
}

/** Trims the server has not accepted yet; `null` is a trim being removed. */
const PENDING = 'orpheus.cropsPending';

function readPending(): Record<string, Crop | null> {
  try {
    return JSON.parse(localStorage.getItem(PENDING) ?? '{}') as Record<string, Crop | null>;
  } catch {
    return {};
  }
}

function markPending(id: string, crop: Crop | null, waiting: boolean): void {
  try {
    const all = readPending();
    if (waiting) all[id] = crop;
    // a newer edit made while this one was being sent stays waiting
    else if (JSON.stringify(all[id]) === JSON.stringify(crop)) delete all[id];
    localStorage.setItem(PENDING, JSON.stringify(all));
  } catch {
    // without storage there is nothing to retry from
  }
}

/** False when the server did not take it; the trim is then kept and sent again at the next load. */
async function send(id: string, crop: Crop | null): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    const response = await fetch('/api/crops', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, crop }), signal: AbortSignal.timeout(15000) });
    if (response.ok) markPending(id, crop, false);
    return response.ok;
  } catch {
    return false;
  }
}

/** What the server has is what every device sees, except a trim made here that it has not taken yet. */
export function replaceCrops(all: Record<string, Crop>): void {
  const merged = { ...all };
  for (const [id, crop] of Object.entries(readPending())) {
    if (crop) merged[id] = crop;
    else delete merged[id];
    void send(id, crop);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(merged));
  } catch {
    // kept only on the server
  }
}

/** `null` puts the whole song back, for everyone. Resolves false when it is only saved on this device so far. */
export function writeCrop(id: string, crop: Crop | null): Promise<boolean> {
  try {
    const all = readAll();
    if (crop) all[id] = crop;
    else delete all[id];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // the trim simply is not remembered
  }
  markPending(id, crop, true);
  return send(id, crop);
}

/** How long the song plays in the show. */
export function playLength(song: Song): number {
  const c = readCrop(song);
  const duration = song.duration || 0;
  // a trim that starts past the end of the song is ignored, as it is when playing
  return c && c.end > c.start ? c.end - c.start : duration;
}

export function clampCrop(start: number, end: number, duration: number): Crop | null {
  const s = Math.max(0, Math.min(start, duration - MIN_LENGTH));
  const e = Math.max(s + MIN_LENGTH, Math.min(end, duration));
  const tidy = (n: number): number => Math.round(n * 100) / 100;
  return s < 0.05 && e > duration - 0.05 ? null : { start: tidy(s), end: tidy(e) };
}
