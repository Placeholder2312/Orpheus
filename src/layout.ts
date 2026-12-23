export const MIN_BOX_WIDTH = 92;
export const BOX_GAP = 6;
/** Extra room left where a break falls between two songs. */
export const BREAK_GAP = 46;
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

export type SetView = 'horizontal' | 'vertical';

export const HORIZONTAL_BOX_HEIGHT = 188;
export const VERTICAL_MIN_HEIGHT = 76;
export const VERTICAL_PX_PER_SECOND = 0.6;

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SetLayout {
  boxes: BoxRect[];
  width: number;
  height: number;
}

/**
 * Positions every song box for one of the two views of the same set.
 * Horizontal: boxes side by side, width follows song length.
 * Vertical: boxes stacked, height follows song length, full width.
 */
/** A gap can shrink to nothing but never grow: positive values are ignored. */
function clampExtra(value: number | undefined): number {
  return Math.max(-BOX_GAP, Math.min(0, value ?? 0));
}

export function layoutSet(
  view: SetView,
  durations: readonly number[],
  available: number,
  /** Change to the gap after box i; negative pulls songs linked by a transition closer together. */
  extraGaps: readonly number[] = [],
  /** True at i when a break follows box i: its gap grows by BREAK_GAP. */
  breaks: readonly boolean[] = [],
): SetLayout {
  const breakAt = (i: number): number => (i < durations.length - 1 && breaks[i] ? BREAK_GAP : 0);
  const inset = 0;
  const room = Math.max(0, available - inset * 2);
  if (view === 'horizontal') {
    const extra = durations.map((_, i) => (i < durations.length - 1 ? clampExtra(extraGaps[i]) : 0));
    const extraTotal = extra.reduce((sum, value) => sum + value, 0) + durations.reduce((sum, _, i) => sum + breakAt(i), 0);
    const widths = fitBoxWidths(durations, Math.max(0, room - extraTotal), BOX_GAP);
    let x = inset;
    const boxes = widths.map((width, i) => {
      const rect = { left: x, top: inset, width, height: HORIZONTAL_BOX_HEIGHT };
      x += width + BOX_GAP + extra[i] + breakAt(i);
      return rect;
    });
    const end = boxes.length ? x - BOX_GAP + inset : available;
    return { boxes, width: Math.max(available, end), height: HORIZONTAL_BOX_HEIGHT + inset * 2 };
  }
  let y = inset;
  const boxes = durations.map((duration, index) => {
    const seconds = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const height = Math.max(VERTICAL_MIN_HEIGHT, Math.ceil(seconds * VERTICAL_PX_PER_SECOND));
    const rect = { left: inset, top: y, width: room, height };
    y += height + BOX_GAP + breakAt(index) + (index < durations.length - 1 ? clampExtra(extraGaps[index]) : 0);
    return rect;
  });
  const end = boxes.length ? y - BOX_GAP + inset : inset * 2;
  return { boxes, width: available, height: end };
}
