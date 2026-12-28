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

/** Notes of each type, in semitones above the root. */
const NOTES: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 2, 4, 7], dim: [0, 3, 6],
};
/** Open strings, low E to high e, as pitch classes. */
const STRINGS = [4, 9, 2, 7, 11, 4];

/** How many fingers a shape takes; one finger can bar the lowest fret. */
function fingers(shape: Shape): number {
  const fretted = shape.filter((f) => f > 0);
  if (!fretted.length) return 0;
  const low = Math.min(...fretted);
  const at = shape.flatMap((f, s) => (f === low ? [s] : []));
  // a bar works when every string from its first to the highest one is pressed at or above it
  const barred = at.length > 1 && shape.slice(at[0]).every((f) => f >= low);
  return barred ? 1 + fretted.filter((f) => f > low).length : fretted.length;
}

/**
 * The ways to hold a chord up the neck, lowest first, the usual shape among them. Each has the root in
 * the bass, every note of the chord (a fifth may be left out of a four-note one), at least four strings,
 * no gap between the strings played, and fits a hand: four fingers within four frets.
 */
export function voicings(name: string, most = 6): Shape[] {
  const parsed = chordRoot(name);
  const usual = shapeFor(name);
  const notes = parsed && NOTES[parsed.type];
  if (!parsed || !usual || !notes) return usual ? [usual] : [];
  const tones = notes.map((n) => (parsed.pc + n) % 12);
  const needed = tones.filter((_, i) => !(notes.length > 3 && notes[i] === 7));
  const position = (shape: Shape): number => (shape.includes(0) ? 0 : Math.min(...shape.filter((f) => f > 0)));
  const best = new Map<number, { shape: Shape; score: number }>();
  for (let low = 1; low <= 10; low++) {
    const choices = STRINGS.map((open) => [-1, 0, low, low + 1, low + 2, low + 3].filter((f) => f < 0 || (f === 0 ? low === 1 : true) && tones.includes((open + f) % 12)));
    const walk = (shape: Shape): void => {
      if (shape.length < 6) {
        for (const f of choices[shape.length]) {
          // once a string sounds, the ones above it sound too
          if (f < 0 && shape.some((x) => x >= 0)) continue;
          walk([...shape, f]);
        }
        return;
      }
      const bass = shape.findIndex((f) => f >= 0);
      if (bass < 0 || bass > 2 || (STRINGS[bass] + shape[bass]) % 12 !== parsed.pc) return;
      const held = fingers(shape);
      if (held > 4) return;
      const sounding = shape.flatMap((f, s) => (f < 0 ? [] : [(STRINGS[s] + f) % 12]));
      if (needed.some((t) => !sounding.includes(t))) return;
      const at = position(shape);
      const score = sounding.length * 10 - held * 3 - Math.max(...shape) + (needed.length < tones.length && sounding.includes(tones[notes.indexOf(7)]) ? 2 : 0);
      if (!best.has(at) || score > best.get(at)!.score) best.set(at, { shape, score });
    };
    walk([]);
  }
  best.set(position(usual), { shape: usual, score: Infinity });
  const found = [...best].sort((a, b) => a[0] - b[0]).map(([, v]) => v.shape);
  // too many to choose from: keep the lowest ones and the usual one
  const kept = found.slice(0, most);
  return kept.includes(usual) ? kept : [...kept.slice(0, most - 1), usual];
}

export function diagramSvg(name: string, shape = shapeFor(name)): string {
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
