// Guitar mode: a per-phone switch, and reading / transposing typed chords.
const KEY = 'orpheus.guitar';

export function isGuitarMode(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setGuitarMode(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // storage unavailable: the switch just will not be remembered
  }
}

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORD = /^\(?[A-G][#b]?(?:maj|min|dim|aug|sus|add|m|M|\+)?\d{0,2}(?:(?:sus|add|maj|#|b|\+)\d{1,2})*(?:\([^)\s]*\))?(?:\/[A-G][#b]?)?\)?$/;
/** Bar lines, repeats and labels such as "Intro:" may share a line with chords. */
const FILLER = /^(?:\/+|%|\.+|\(?x\d+\)?|\d+x|N\.?C\.?|.*:)$/i;
const TOKEN = /[^\s|,\-–]+/g;

export function isChordLine(line: string): boolean {
  const words = (line.match(TOKEN) ?? []).filter((word) => !FILLER.test(word));
  return words.length > 0 && words.every((word) => CHORD.test(word));
}

function moveNotes(chord: string, steps: number, flats: boolean): string {
  return chord.replace(/(^\(?|\/)([A-G])([#b]?)/g, (_all, before: string, letter: string, sign: string) => {
    const from = SHARPS.indexOf(letter) + (sign === '#' ? 1 : sign === 'b' ? -1 : 0);
    return before + (flats ? FLATS : SHARPS)[(((from + steps) % 12) + 12) % 12];
  });
}

/** Moves every chord by `steps` semitones, keeping each one over the same word where there is room. */
export function transposeChords(text: string, steps: number, flats = false): string {
  if (((steps % 12) + 12) % 12 === 0) return text;
  return text
    .split('\n')
    .map((line) => {
      if (!isChordLine(line)) return line;
      let out = '';
      let used = 0;
      for (const match of line.matchAll(TOKEN)) {
        const word = match[0];
        const gap = line.slice(used, match.index);
        // Absorb the earlier chords' change in length into the spaces before this one.
        const drift = out.length - used;
        const space = /^ +$/.test(gap) ? ' '.repeat(Math.max(1, gap.length - drift)) : gap;
        out += space + (CHORD.test(word) && !FILLER.test(word) ? moveNotes(word, steps, flats) : word);
        used = match.index + word.length;
      }
      return out + line.slice(used);
    })
    .join('\n');
}

/** Semitones from the key chords were typed in to the key being played now. */
export function chordSteps(typedIn: number | null, tonic: number | null, shift: number): number {
  return (typedIn === null || tonic === null ? 0 : tonic - typedIn) + shift;
}
