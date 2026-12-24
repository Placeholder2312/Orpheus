import { describe, expect, it } from 'vitest';
import { firstNote, foldToward, judgeStart, median, middleOctave, startAdvice } from './practiceGuide';

describe('start check', () => {
  it('accepts the note in any octave', () => {
    expect(judgeStart(48.3, 60)).toBe('got');
    expect(judgeStart(72, 60)).toBe('got');
  });
  it('says which way to move', () => {
    expect(judgeStart(58, 60)).toBe('low');
    expect(judgeStart(50, 60)).toBe('high');
    expect(judgeStart(61, 60)).toBe('high');
  });
  it('says how far off', () => {
    expect(startAdvice(59, 60)).toBe('A little low. Go up a bit.');
    expect(startAdvice(65, 60)).toBe('Too high. Go lower.');
  });
  it('plays the note from middle C up', () => {
    expect(middleOctave(45)).toBe(69);
    expect(middleOctave(72)).toBe(60);
  });
  it('lines a voice up with the song', () => {
    expect(foldToward(47, 60)).toBe(59);
  });
  it('skips blips and uses the middle reading', () => {
    const blip = { start: 0, end: 0.1, midi: 40, curve: [] };
    const sung = { start: 1, end: 2, midi: 62, curve: [] };
    expect(firstNote([blip, sung])).toBe(sung);
    expect(median([70, 60, 61])).toBe(61);
  });
});
