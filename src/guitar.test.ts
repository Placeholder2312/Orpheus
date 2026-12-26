import { describe, expect, it } from 'vitest';
import { chordSteps, isChordLine, transposeChords } from './guitar';

describe('chords', () => {
  it('tells chord lines from lyric lines', () => {
    for (const line of ['C  G  Am  F', 'Intro: Dm7 | G/B (x2)', 'F#m - Bbmaj7 - Asus4 - Cadd9']) expect(isChordLine(line)).toBe(true);
    for (const line of ['Am I the one', 'Dil ko', 'A day in the life', '', 'Verse:']) expect(isChordLine(line)).toBe(false);
  });
  it('moves chords and leaves words alone', () => {
    expect(transposeChords('C    G/B\nA day', 2)).toBe('D    A/C#\nA day');
    expect(transposeChords('C G', 1, true)).toBe('Db Ab');
  });
  it('keeps the next chord in its column when a name grows or shrinks', () => {
    expect(transposeChords('C   G   F', 1)).toBe('C#  G#  F#');
    expect(transposeChords('C#  G#  F#', -1)).toBe('C   G   F');
  });
  it('counts a changed set key and Lower / Higher', () => {
    expect(chordSteps(0, 2, -1)).toBe(1);
    expect(chordSteps(null, 2, 3)).toBe(3);
  });
});
