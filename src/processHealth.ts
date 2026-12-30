// Tells a run that is working from one that is stuck, by how long it has been since it last moved.
export type Health = 'working' | 'slow' | 'stuck';

/** A sign of life: how far the whole step is (0 to 1), and how long the next sign may take before it is slow or stuck. */
export interface Pulse {
  done: number;
  slowAfter: number;
  stuckAfter: number;
}

export function health(quietMs: number, pulse: Pulse): Health {
  return quietMs >= pulse.stuckAfter ? 'stuck' : quietMs >= pulse.slowAfter ? 'slow' : 'working';
}

/** Limits for a step of listening, from the slowest one seen so far on this device (0 before the first). */
export function listenLimits(slowestMs: number): { slowAfter: number; stuckAfter: number } {
  // before the first piece is heard the model also has to start up, and there is nothing to compare with
  if (!slowestMs) return { slowAfter: 90_000, stuckAfter: 240_000 };
  return { slowAfter: Math.max(20_000, slowestMs * 2), stuckAfter: Math.max(60_000, slowestMs * 4) };
}

/** "8 s", "1 min 20 s" */
export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
