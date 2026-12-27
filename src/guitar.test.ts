import { describe, expect, it } from 'vitest';
import { chordsText, moveBars, parseChords, segmentsOf, withMeter } from './chordModel';
import { chordSteps, isChordName, moveChord } from './guitar';

describe('chords', () => {
  it('knows chord names', () => {
    for (const name of ['C', 'Dm7', 'G/B', 'F#m', 'Bbmaj7', 'Asus4', 'Cadd9']) expect(isChordName(name)).toBe(true);
    for (const word of ['.', 'Dil', 'H', '']) expect(isChordName(word)).toBe(false);
  });
  it('stores bars of beats and drops empty bars at the end', () => {
    const text = '|D . Bm .|. . . .|G . . .';
    expect(chordsText(parseChords(`${text}|. . . .`))).toBe(text);
    expect(parseChords('[D]old words')).toEqual([]);
  });
  it('shows one chord per bar, and changes on their beat', () => {
    const shown = segmentsOf(parseChords('|D . Bm .|. . . .|. . G G')).map((bar) => bar.map((s) => `${s.name}:${s.beats}${s.held ? 'h' : ''}`).join(' '));
    expect(shown).toEqual(['D:2 Bm:2', 'Bm:4h', 'Bm:2h G:2']);
  });
  it('changes meter and key', () => {
    expect(withMeter(parseChords('|C . . G'), 3)).toEqual([['C', '', '']]);
    expect(chordsText(moveBars(parseChords('|C . G/B .'), 2, false))).toBe('|D . A/C# .');
    expect(moveChord('C', 1, true)).toBe('Db');
    expect(chordSteps(0, 2, -1)).toBe(1);
    expect(chordSteps(null, 2, 3)).toBe(3);
  });
});
