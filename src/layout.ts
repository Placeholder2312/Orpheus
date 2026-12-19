export const MIN_BOX_WIDTH = 128;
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
