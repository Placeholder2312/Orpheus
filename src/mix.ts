import { PART_ORDER, type PartKind } from './parts';

export const DEFAULT_VOLUME = 100;
const MIX_KEY = 'orpheus.mix.';

/** One 0-100 level per part. */
export type MixLevels = Record<PartKind, number>;

export function defaultMix(): MixLevels {
  return { vocals: DEFAULT_VOLUME, guitar: DEFAULT_VOLUME, track: DEFAULT_VOLUME };
}

function cleanMix(source: Partial<Record<PartKind, unknown>> | null | undefined): MixLevels {
  const levels = defaultMix();
  for (const kind of PART_ORDER) levels[kind] = clampVolume(source?.[kind]);
  return levels;
}

/** Keeps stored levels inside 0-100 even when localStorage holds junk. */
export function clampVolume(value: unknown): number {
  let numeric: number;
  if (typeof value === 'number') numeric = value;
  else if (typeof value === 'string' && value.trim() !== '') numeric = Number(value);
  else return DEFAULT_VOLUME;
  if (!Number.isFinite(numeric)) return DEFAULT_VOLUME;
  return Math.max(0, Math.min(100, Math.round(numeric)));
}

/** Slider percent to a linear GainNode value. */
export function volumeToGain(volume: number): number {
  return clampVolume(volume) / 100;
}

export function readMix(songId: string): MixLevels {
  try {
    const raw = localStorage.getItem(MIX_KEY + songId);
    if (raw) {
      return cleanMix(JSON.parse(raw) as Partial<MixLevels> | null);
    }
  } catch {
    // storage can be unavailable; fall back to full volume
  }
  return defaultMix();
}

export function writeMix(songId: string, levels: MixLevels): void {
  try {
    localStorage.setItem(MIX_KEY + songId, JSON.stringify(cleanMix(levels)));
  } catch {
    // storage can be unavailable; the in-memory levels still work
  }
}
