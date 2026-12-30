// The beat and heard chords are worked out on one device and shared, so no other device does it again.
import { readGrid, writeGrid } from './beats';
import { readHeard, writeHeard } from './chordHeard';
import type { OrpheusSet } from './types';

/** Keeps what the server already knows on this device, unless this device has its own. */
export function seedAnalysis(set: OrpheusSet, id: string): void {
  const known = set.analysis?.[id];
  if (!known) return;
  if (known.grid) {
    const own = readGrid(id);
    // a newer beat from the server replaces this device's older one, unless this device's was corrected by hand
    if (!own || (own.by !== 'hand' && (known.grid.model ?? 0) > (own.model ?? 0))) writeGrid(id, known.grid);
  }
  if (known.heard && !readHeard(id)) writeHeard(id, known.heard);
}

const sent: Record<string, string> = {};

/** Sends this device's beat and heard chords for a song; a failure only means another device does the work. */
export function shareAnalysis(id: string): void {
  const grid = readGrid(id);
  const heard = readHeard(id);
  if ((!grid && !heard) || !navigator.onLine) return;
  const body = JSON.stringify({ id, grid, heard });
  if (sent[id] === body) return;
  sent[id] = body;
  void fetch('/api/analysis', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15000) }).catch(() => {
    delete sent[id];
  });
}
