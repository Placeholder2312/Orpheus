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
const SENT_KEY = 'orpheus.analysisSent';

// Remembered across visits, so a result the server already has is not sent (and re-read there) on every page load.
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

function readSent(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(SENT_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberSent(id: string, value: string | null): void {
  try {
    const all = readSent();
    if (value) all[id] = value;
    else delete all[id];
    localStorage.setItem(SENT_KEY, JSON.stringify(all));
  } catch {
    // Without storage it is simply sent again next visit.
  }
}

/** Sends this device's beat and heard chords for a song; a failure only means another device does the work. */
export function shareAnalysis(id: string): void {
  const grid = readGrid(id);
  const storedHeard = readHeard(id);
  // A still-running pass is device-local only; completed results are shared.
  const heard = storedHeard && storedHeard.complete !== false ? storedHeard : null;
  if ((!grid && !heard) || !navigator.onLine) return;
  const body = JSON.stringify({ id, grid, heard });
  const digest = hash(body);
  if (sent[id] === body || readSent()[id] === digest) return;
  sent[id] = body;
  void fetch('/api/analysis', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15000) })
    .then((response) => {
      if (!response.ok) delete sent[id];
      else rememberSent(id, digest);
    })
    .catch(() => {
      delete sent[id];
    });
}
