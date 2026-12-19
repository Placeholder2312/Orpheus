import { describe, expect, it } from 'vitest';
import { followLow, GRAPH_ROWS, pushPoint, startLow } from './graph';

describe('graph window', () => {
  it('centres the tonic near middle C', () => {
    expect(startLow({ tonic: 0, mode: 'major' })).toBe(48);
    expect(startLow({ tonic: 9, mode: 'minor' })).toBe(57 - 12);
    expect(startLow(null)).toBe(48);
  });

  it('keeps the window when the note is inside, moves by octaves otherwise', () => {
    expect(followLow(48, 60)).toBe(48);
    expect(followLow(48, 48 + GRAPH_ROWS - 1)).toBe(48);
    expect(followLow(48, 40)).toBe(36);
    expect(followLow(48, 84)).toBe(60);
  });

  it('drops frames older than the visible window', () => {
    const pts = [{ time: 0, midi: 60 }];
    pushPoint(pts, { time: 5, midi: 61 });
    expect(pts).toHaveLength(2);
    pushPoint(pts, { time: 20, midi: 62 });
    expect(pts).toEqual([{ time: 20, midi: 62 }]);
  });
});
