// Finger positions for the diagrams. Frets are listed from the low E string to the high e; -1 is not played.
import { chordRoot } from './guitar';

type Shape = number[];

/** Familiar open chords, keyed by root pitch class (C = 0) and type. */
const OPEN: Record<string, Shape> = {
  '0': [-1, 3, 2, 0, 1, 0], '2': [-1, -1, 0, 2, 3, 2], '4': [0, 2, 2, 1, 0, 0], '7': [3, 2, 0, 0, 0, 3], '9': [-1, 0, 2, 2, 2, 0],
  '2m': [-1, -1, 0, 2, 3, 1], '4m': [0, 2, 2, 0, 0, 0], '9m': [-1, 0, 2, 2, 1, 0],
  '0:7': [-1, 3, 2, 3, 1, 0], '2:7': [-1, -1, 0, 2, 1, 2], '4:7': [0, 2, 0, 1, 0, 0], '7:7': [3, 2, 0, 0, 0, 1], '9:7': [-1, 0, 2, 0, 2, 0], '11:7': [-1, 2, 1, 2, 0, 2],
  '0:maj7': [-1, 3, 2, 0, 0, 0], '2:maj7': [-1, -1, 0, 2, 2, 2], '5:maj7': [-1, -1, 3, 2, 1, 0], '9:maj7': [-1, 0, 2, 1, 2, 0],
  '2m7': [-1, -1, 0, 2, 1, 1], '4m7': [0, 2, 0, 0, 0, 0], '9m7': [-1, 0, 2, 0, 1, 0],
  '2sus2': [-1, -1, 0, 2, 3, 0], '9sus2': [-1, 0, 2, 2, 0, 0], '2sus4': [-1, -1, 0, 2, 3, 3], '4sus4': [0, 2, 2, 2, 0, 0], '9sus4': [-1, 0, 2, 2, 3, 0],
  '0add9': [-1, 3, 2, 0, 3, 0],
};

/** Movable shapes written at fret 0 on the low E (root E) and the A string (root A). */
const ON_E: Record<string, Shape> = {
  '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], '7': [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], maj7: [0, -1, 1, 1, 0, -1], sus4: [0, 2, 2, 2, 0, 0],
};
const ON_A: Record<string, Shape> = {
  '': [-1, 0, 2, 2, 2, 0], m: [-1, 0, 2, 2, 1, 0], '7': [-1, 0, 2, 0, 2, 0], m7: [-1, 0, 2, 0, 1, 0], maj7: [-1, 0, 2, 1, 2, 0],
  sus2: [-1, 0, 2, 2, 0, 0], sus4: [-1, 0, 2, 2, 3, 0], dim: [-1, 0, 1, 2, 1, -1], add9: [-1, 0, 2, 4, 2, 0],
};

export const TYPES = ['', 'm', '7', 'm7', 'maj7', 'sus2', 'sus4', 'add9', 'dim'] as const;

/** A shape for the chord, or null when there is none to show. A slash bass is left to the player. */
export function shapeFor(name: string): Shape | null {
  const parsed = chordRoot(name);
  if (!parsed) return null;
  const { pc, type } = parsed;
  const open = OPEN[`${pc}${/^(m|m7|sus2|sus4|add9)?$/.test(type) ? type : `:${type}`}`];
  if (open) return open;
  const options: Shape[] = [];
  for (const [table, base] of [[ON_E, 4], [ON_A, 9]] as const) {
    const shape = table[type];
    if (!shape) continue;
    const fret = (pc - base + 12) % 12;
    // An open-string shape at fret 0 is its own open chord.
    options.push(shape.map((f) => (f < 0 ? -1 : f + fret)));
  }
  options.sort((a, b) => Math.max(...a) - Math.max(...b));
  return options[0] ?? null;
}

export function diagramSvg(name: string): string {
  const shape = shapeFor(name);
  if (!shape) return '';
  const pressed = shape.filter((f) => f > 0);
  const top = Math.max(...pressed, 0) <= 4 ? 1 : Math.min(...pressed);
  const rows = Math.max(4, Math.max(...pressed, 0) - top + 1);
  const x = (s: number): number => 10 + s * 10;
  const height = 18 + rows * 12;
  let out = `<svg class="diagram" viewBox="0 0 ${top > 1 ? 82 : 70} ${height + 2}" role="img" aria-label="${name} chord: ${shape.map((f) => (f < 0 ? 'x' : f)).join(' ')}">`;
  for (let s = 0; s < 6; s++) out += `<path d="M${x(s)} 16v${rows * 12}"/>`;
  for (let r = 0; r <= rows; r++) out += `<path d="M10 ${16 + r * 12}h50"${r === 0 && top === 1 ? ' class="nut"' : ''}/>`;
  shape.forEach((f, s) => {
    if (f < 0) out += `<path class="mute" d="M${x(s) - 3} 5l6 6m0-6l-6 6"/>`;
    else if (f === 0) out += `<circle class="open" cx="${x(s)}" cy="8" r="3"/>`;
    else out += `<circle class="dot" cx="${x(s)}" cy="${16 + (f - top) * 12 + 6}" r="4.2"/>`;
  });
  if (top > 1) out += `<text x="64" y="26">${top}fr</text>`;
  return `${out}</svg>`;
}
