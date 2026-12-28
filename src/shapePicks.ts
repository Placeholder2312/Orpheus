// The chord shape this phone's guitarist chose for a chord in a song.
import { shapeFor } from './chordShapes';
import { chordRoot } from './guitar';

const KEY = 'orpheus.shapes';
type Picks = Record<string, Record<string, number[]>>;

function readAll(): Picks {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Picks;
  } catch {
    return {};
  }
}

/** The same chord under either spelling (F# or Gb). */
function chordKey(name: string): string {
  const parsed = chordRoot(name);
  return parsed ? `${parsed.pc}:${parsed.type}` : name;
}

/** The chosen shape, or else the usual one. */
export function pickedShape(song: string, name: string): number[] | null {
  return readAll()[song]?.[chordKey(name)] ?? shapeFor(name);
}

export function pickShape(song: string, name: string, shape: number[]): void {
  try {
    const all = readAll();
    const mine = (all[song] ??= {});
    if (String(shape) === String(shapeFor(name))) delete mine[chordKey(name)];
    else mine[chordKey(name)] = shape;
    if (!Object.keys(mine).length) delete all[song];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // the usual shape will show again next time
  }
}
