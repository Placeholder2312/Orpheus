// Guitar mode: a per-phone switch, and naming and transposing chords.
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
export function isChordName(word: string): boolean {
  return CHORD.test(word);
}

export function moveChord(chord: string, steps: number, flats = false): string {
  return chord.replace(/(^\(?|\/)([A-G])([#b]?)/g, (_all, before: string, letter: string, sign: string) => {
    const from = SHARPS.indexOf(letter) + (sign === '#' ? 1 : sign === 'b' ? -1 : 0);
    return before + (flats ? FLATS : SHARPS)[(((from + steps) % 12) + 12) % 12];
  });
}

/** Semitones from the key chords were typed in to the key being played now. */
export function chordSteps(typedIn: number | null, tonic: number | null, shift: number): number {
  return (typedIn === null || tonic === null ? 0 : tonic - typedIn) + shift;
}
