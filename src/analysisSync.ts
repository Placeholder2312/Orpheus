// The beat and heard chords are worked out on one device and shared, so no other device does it again.
import { gridMatchesAudio, heardMatchesAudio } from './analysisSchema';
import { analysisAudioFor } from './audioSignature';
import { readGrid, writeGrid } from './beats';
import { readHeard, writeHeard } from './chordHeard';
import type { OrpheusSet } from './types';

/** Keeps what the server already knows on this device, unless this device has its own better result. */
export function seedAnalysis(set: OrpheusSet, id: string): void {
  const known = set.analysis?.[id];
  if (!known) return;
  const signature = analysisAudioFor(set, id);
  if (known.grid && gridMatchesAudio(known.grid, signature)) writeGrid(id, known.grid);
  if (known.heard && heardMatchesAudio(known.heard, signature)) writeHeard(id, known.heard);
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
  void fetch('/api/analysis', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15000) })
    .then((response) => {
      if (!response.ok) delete sent[id];
    })
    .catch(() => {
      delete sent[id];
    });
}
