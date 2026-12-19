export const MIN_BOX_WIDTH = 84;
export const BOX_GAP = 6;
export const PX_PER_SECOND = 4;

/** Proportional to duration, never narrower than a readable minimum. */
export function boxWidth(
  duration: number,
  minWidth = MIN_BOX_WIDTH,
  pxPerSecond = PX_PER_SECOND,
): number {
  const seconds = Number.isFinite(duration) && duration > 0 ? duration : 0;
  return Math.max(minWidth, Math.ceil(seconds * pxPerSecond));
}

/** Start time of each song in the running order, in seconds. */
export function songStartTimes(songs: readonly { duration: number }[]): number[] {
  const starts: number[] = [];
  let elapsed = 0;
  for (const song of songs) {
    starts.push(elapsed);
    const duration = Number.isFinite(song.duration) && song.duration > 0 ? song.duration : 0;
    elapsed += duration;
  }
  return starts;
}

export function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const total = Math.floor(safe);
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

/**
 * Widths that fill `available` pixels exactly in proportion to song length,
 * so the whole set is visible at once. A song never gets narrower than
 * `minWidth`; if even that cannot fit, every box gets `minWidth` and the strip scrolls.
 */
export function fitBoxWidths(
  durations: readonly number[],
  available: number,
  gap = BOX_GAP,
  minWidth = MIN_BOX_WIDTH,
): number[] {
  const count = durations.length;
  if (count === 0) return [];
  const safe = durations.map((d) => (Number.isFinite(d) && d > 0 ? d : 0));
  const room = Math.max(0, available - gap * (count - 1));
  if (!(room > 0) || room < count * minWidth) return safe.map(() => minWidth);
  const clamped = new Set<number>();
  let perSecond = 0;
  for (let round = 0; round <= count; round++) {
    const free = room - minWidth * clamped.size;
    let total = 0;
    safe.forEach((d, i) => {
      if (!clamped.has(i)) total += d;
    });
    if (total <= 0) {
      perSecond = 0;
      break;
    }
    perSecond = free / total;
    let added = false;
    safe.forEach((d, i) => {
      if (!clamped.has(i) && d * perSecond < minWidth) {
        clamped.add(i);
        added = true;
      }
    });
    if (!added) break;
  }
  return safe.map((d, i) => (clamped.has(i) || perSecond === 0 ? minWidth : Math.floor(d * perSecond)));
}
