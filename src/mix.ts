export const DEFAULT_VOLUME = 100;
const MIX_KEY = 'orpheus.mix.';

export interface MixLevels {
  track: number;
  vocals: number;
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
      const parsed = JSON.parse(raw) as Partial<MixLevels> | null;
      return {
        track: clampVolume(parsed?.track),
        vocals: clampVolume(parsed?.vocals),
      };
    }
  } catch {
    // storage can be unavailable; fall back to full volume
  }
  return { track: DEFAULT_VOLUME, vocals: DEFAULT_VOLUME };
}

export function writeMix(songId: string, levels: MixLevels): void {
  try {
    localStorage.setItem(
      MIX_KEY + songId,
      JSON.stringify({
        track: clampVolume(levels.track),
        vocals: clampVolume(levels.vocals),
      }),
    );
  } catch {
    // storage can be unavailable; the in-memory levels still work
  }
}
