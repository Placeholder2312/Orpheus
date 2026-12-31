import { describe, expect, it } from 'vitest';
import { barTimes } from './chordHeard';
import { addOdds, BINS, CHORDS, heardBars, shifted, type Heard } from './chordListen';

const bars = [0, 2, 4, 6, 8];

describe('shifted', () => {
  it('moves a row by two bins a semitone', () => {
    const row = new Float32Array(BINS);
    row[10] = 1;
    expect(shifted(row, 1)[8]).toBe(1);
    expect(shifted(row, -1)[12]).toBe(1);
  });
});

describe('addOdds', () => {
  it('names the chord in the song key after hearing a shifted input', () => {
    const logits = new Float32Array(CHORDS.length);
    logits[CHORDS.indexOf('C')] = 20; // shifted down a semitone, a C# sounds like C
    const into = new Float32Array(CHORDS.length);
    addOdds(into, logits, -1);
    expect(CHORDS[into.indexOf(Math.max(...into))]).toBe('B');
  });
});

describe('heardBars', () => {
  it('puts each change on its beat and repeats the chord at every bar start', () => {
    const heard: Heard = [[0, 'Em'], [2, 'C'], [5, 'D']];
    expect(heardBars(heard, bars, 4, 8)).toEqual([
      ['Em', '', '', ''],
      ['C', '', '', ''],
      ['C', '', 'D', ''],
      ['D', '', '', ''],
    ]);
  });
  it('labels every bar when one chord continues through the song', () => {
    expect(heardBars([[0, 'G']], bars, 4, 8)).toEqual([
      ['G', '', '', ''],
      ['G', '', '', ''],
      ['G', '', '', ''],
      ['G', '', '', ''],
    ]);
  });
  it('moves a change that is one beat off a bar line onto it, and drops a one-beat blip', () => {
    const heard: Heard = [[0, 'Em'], [1.5, 'C'], [4.5, 'G'], [6, 'C'], [6.5, 'A'], [7, 'C']];
    expect(heardBars(heard, bars, 4, 8).slice(0, 3)).toEqual([
      ['Em', '', '', ''],
      ['C', '', '', ''],
      ['G', '', '', ''],
    ]);
  });
  it('leaves silence empty', () => {
    expect(heardBars([[0, ''], [4, 'G']], bars, 4, 8).slice(0, 3)).toEqual([['', '', '', ''], ['', '', '', ''], ['G', '', '', '']]);
  });
});

describe('barTimes', () => {
  it('counts bars to the end of the recording', () => {
    expect(barTimes({ bpm: 120, start: 1 }, 4, 9)).toEqual([1, 3, 5, 7, 9]);
    expect(barTimes({ bpm: 120, start: 0, bars: [0, 2.1, 4] }, 4, 6)).toEqual([0, 2.1, 4, 5.9]);
  });
});
