import { describe, expect, it } from 'vitest';
import { firstNote, foldToward, judgeStart, median, middleOctave, HoldMatcher, FirstTry } from './practiceGuide';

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
  it('passes a held note, not a passing one', () => {
    const match = new HoldMatcher(60);
    let last = match.push(0, 57);
    expect(last.verdict).toBe('low');
    for (let i = 1; i <= 80; i++) last = match.push(i * 0.02, 48);
    expect(last).toEqual({ verdict: 'got', progress: 1 });
  });
  it('judges the first try once, after it settles', () => {
    const attempt = new FirstTry(60);
    expect(attempt.push(0, 58).verdict).toBeNull();
    let last = attempt.push(0.02, 58);
    for (let i = 2; i <= 60 && !last.verdict; i++) last = attempt.push(i * 0.02, 62);
    expect(last.verdict).toBe('high');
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
