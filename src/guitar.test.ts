import { describe, expect, it } from 'vitest';
import { atCapo, chordsText, moveSheet, parseChords, segmentsOf, songChords, withMeter } from './chordModel';
import { shapeFor, TYPES } from './chordShapes';
import { chordSteps, isChordLine, moveChord } from './guitar';

const shown = (text: string) => segmentsOf(parseChords(text).bars).map((bar) => bar.map((s) => `${s.name}:${s.beats}${s.held ? 'h' : ''}`).join(' '));

describe('chords', () => {
  it('tells chord lines from lyric lines', () => {
    for (const line of ['C  G  Am  F', 'Intro: Dm7 | G/B (x2)', 'F#m - Bbmaj7 - Asus4 - Cadd9']) expect(isChordLine(line)).toBe(true);
    for (const line of ['Am I the one', 'Dil ko', 'A day in the life', '', 'Verse:']) expect(isChordLine(line)).toBe(false);
  });
  it('round-trips strumming, parts and bars', () => {
    const text = '{D.DU.UDU}\n#Verse\n|D . Bm .|. . . .\n#Chorus\n|G . . .';
    expect(chordsText(parseChords(`${text}|. . . .`))).toBe(text);
    expect(songChords(parseChords(text))).toEqual(['D', 'Bm', 'G']);
  });
  it('shows one chord per bar, and changes on their beat', () => {
    expect(shown('|D . Bm .|. . . .|. . G G')).toEqual(['D:2 Bm:2', 'Bm:4h', 'Bm:2h G:2']);
  });
  it('turns chords saved on words into bars', () => {
    const old = '#Verse\n{D.DU.UDU}[D:2]First [Bm:0.5]of [A:0.5]the [G]song';
    expect(chordsText(parseChords(old))).toBe('{D.DU.UDU}\n#Verse\n|D . . .|. . . .|Bm . A .|G . . .');
    expect(chordsText(parseChords('D        A\nFirst line of it'))).toBe('|D . . .|A . . .');
  });
  it('moves shapes when the capo moves', () => {
    const sheet = parseChords('^2\n|Am . G .|F . E .');
    expect(chordsText(sheet)).toBe('^2\n|Am . G .|F . E .');
    expect(chordsText(atCapo(sheet, 3, 0, false))).toBe('^3\n|G#m . F# .|E . D# .');
    expect(chordsText(atCapo(sheet, 0, 0, false))).toBe('|Bm . A .|G . F# .');
  });
  it('turns a chord list on its own into bars', () => {
    expect(chordsText(parseChords('@Am F'))).toBe('|Am . . .|F . . .');
    expect(chordsText(parseChords('@Am F\n|C . . .'))).toBe('|C . . .');
  });
  it('changes meter and key', () => {
    expect(withMeter(parseChords('|C . . G').bars, 3)[0].beats).toEqual(['C', '', '']);
    expect(chordsText(moveSheet(parseChords('|C . G/B .'), 2, false))).toBe('|D . A/C# .');
    expect(moveChord('C', 1, true)).toBe('Db');
    expect(chordSteps(0, 2, -1)).toBe(1);
    expect(chordSteps(null, 2, 3)).toBe(3);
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

