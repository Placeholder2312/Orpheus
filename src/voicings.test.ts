import { describe, expect, it } from 'vitest';
import { shapeFor, TYPES, voicings } from './chordShapes';
import { chordRoot } from './guitar';

const STRINGS = [4, 9, 2, 7, 11, 4];
const NOTES: Record<string, number[]> = { '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 2, 4, 7], dim: [0, 3, 6] };
const ROOTS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

describe('voicings', () => {
  it('offers only shapes made of the chord, for every chord the editor can write', () => {
    for (const root of ROOTS)
      for (const type of TYPES) {
        const name = root + type;
        const tones = NOTES[type].map((n) => (chordRoot(name)!.pc + n) % 12);
        const all = voicings(name);
        if (shapeFor(name)) expect(all.map(String), name).toContain(String(shapeFor(name)));
        expect(all.length, name).toBeLessThanOrEqual(6);
        for (const shape of all) {
          if (String(shape) === String(shapeFor(name))) continue;
          const heard = shape.flatMap((f, s) => (f < 0 ? [] : [(STRINGS[s] + f) % 12]));
          expect(heard.filter((n) => !tones.includes(n)), `${name} ${shape}`).toEqual([]);
          expect(heard[0], `${name} ${shape} bass`).toBe(tones[0]);
          const pressed = shape.filter((f) => f > 0);
          expect(Math.max(...pressed) - Math.min(...pressed), `${name} ${shape} span`).toBeLessThanOrEqual(3);
        }
      }
  });
  it('finds the well known places for A minor', () => {
    const am = voicings('Am').map(String);
    expect(am).toContain('-1,0,2,2,1,0');
    expect(am).toContain('5,7,7,5,5,5');
    expect(am.length).toBeGreaterThan(2);
  });
});
