import { describe, expect, it } from 'vitest';
import { barsOf, chordsText, moveLines, parseChords, songChords } from './chordModel';
import { shapeFor, TYPES } from './chordShapes';
import { chordSteps, isChordLine, moveChord } from './guitar';

describe('chords', () => {
  it('tells chord lines from lyric lines', () => {
    for (const line of ['C  G  Am  F', 'Intro: Dm7 | G/B (x2)', 'F#m - Bbmaj7 - Asus4 - Cadd9']) expect(isChordLine(line)).toBe(true);
    for (const line of ['Am I the one', 'Dil ko', 'A day in the life', '', 'Verse:']) expect(isChordLine(line)).toBe(false);
  });
  it('keeps chords on their words, with lengths', () => {
    const text = '[D][A:0.5]\n\n[Chorus] first [G:2]line [A]';
    expect(chordsText(parseChords(text))).toBe(text);
    expect(parseChords(text)[2][0]).toEqual({ text: '[Chorus]', chords: [] });
  });
  it('reads chords typed above the words', () => {
    expect(chordsText(parseChords('D        A\nFirst line of it\nBm  G'))).toBe('[D]First [A]line of it\n[Bm][G]');
  });
  it('moves chords to another key', () => {
    expect(chordsText(moveLines(parseChords('[C]a [G/B]b'), 2, false))).toBe('[D]a [A/C#]b');
    expect(moveChord('C', 1, true)).toBe('Db');
    expect(chordSteps(0, 2, -1)).toBe(1);
    expect(chordSteps(null, 2, 3)).toBe(3);
  });
  it('lays chords into bars, per verse', () => {
    const verses = barsOf(parseChords('[C:0.5]a [G:2]b\n\n[F]c')).map((v) => v.bars);
    expect(verses).toHaveLength(2);
    expect(verses[0].map((bar) => bar.map((s) => `${s.name}${s.size}${s.held ? 'h' : ''}`).join(' '))).toEqual(['C0.5 G0.5', 'G1h', 'G0.5h']);
  });
  it('draws only shapes whose notes belong to the chord', () => {
    const tones: Record<string, number[]> = { '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 2, 4, 7], dim: [0, 3, 6] };
    const open = [4, 9, 2, 7, 11, 4];
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    for (const type of TYPES) {
      names.forEach((root, pc) => {
        const shape = shapeFor(root + type);
        expect(shape, root + type).not.toBeNull();
        const notes = shape!.flatMap((fret, s) => (fret < 0 ? [] : [(open[s] + fret - pc + 12) % 12]));
        for (const note of notes) expect(tones[type], `${root}${type} ${shape}`).toContain(note);
        expect(notes, root + type).toContain(0);
        // The third (or its replacement) is what names the chord.
        expect(notes, root + type).toContain(tones[type][1]);
      });
    }
  });
});

describe('strumming pattern', () => {
  it('sits on a word like a chord and survives a round trip', () => {
    const text = '[D]{D.DU.UDU}Hello [A]world';
    const lines = parseChords(text);
    expect(lines[0][0].strum).toBe('D.DU.UDU');
    expect(lines[0][1].strum).toBeUndefined();
    expect(chordsText(lines)).toBe('{D.DU.UDU}[D]Hello [A]world');
    expect(chordsText(moveLines(lines, 2, false))).toBe('{D.DU.UDU}[E]Hello [B]world');
  });
  it('names parts of the song', () => {
    const lines = parseChords('#Verse\n[C]a b\n#Chorus\n[G]c');
    expect(chordsText(lines)).toBe('#Verse\n[C]a b\n#Chorus\n[G]c');
    expect(barsOf(lines).map((v) => v.label)).toEqual(['Verse', 'Chorus']);
  });
});

describe('chords in song', () => {
  it('is a list line that stays out of the words and bars', () => {
    const text = '@Am F C G\n#Verse\n[Am]hi';
    const lines = parseChords(text);
    expect(songChords(lines)).toEqual(['Am', 'F', 'C', 'G']);
    expect(chordsText(lines)).toBe(text);
    expect(songChords(moveLines(lines, 2, false))).toEqual(['Bm', 'G', 'D', 'A']);
    expect(barsOf(lines)).toHaveLength(1);
  });
});
