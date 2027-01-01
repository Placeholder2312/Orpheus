import { describe, expect, it } from 'vitest';
import { mashupBars } from './mashupBars';

const bar = (name: string) => ({ label: '', beats: [name, '', '', ''] });
const sheet = (names: string[]) => ({ capo: 0, strum: '', bars: names.map(bar) });

describe('mashupBars', () => {
  it('times each song from where it starts in the joined recording', () => {
    const one = { sheet: sheet(['C', 'G']), grid: { bpm: 120, start: 1, meter: 4 }, offset: 0, from: 0, to: 10 };
    const two = { sheet: sheet(['D', 'A']), grid: { bpm: 120, start: 0, meter: 4 }, offset: 20, from: 0, to: 10 };
    const out = mashupBars([one, two])!;
    expect(out.sheet.bars.map((b) => b.beats[0])).toEqual(['C', 'G', 'D', 'A']);
    expect(out.grid.bars).toEqual([1, 3, 20, 22]);
  });
  it('drops bars cut away and shifts the rest', () => {
    const one = { sheet: sheet(['C', 'G', 'F']), grid: { bpm: 120, start: 0, meter: 4 }, offset: 0, from: 2, to: 5 };
    const out = mashupBars([one])!;
    expect(out.sheet.bars.map((b) => b.beats[0])).toEqual(['G', 'F']);
    expect(out.grid.bars).toEqual([0, 2]);
  });
  it('skips songs without a grid', () => {
    expect(mashupBars([{ sheet: sheet(['C']), grid: null, offset: 0, from: 0, to: 9 }])).toBeNull();
  });
});
