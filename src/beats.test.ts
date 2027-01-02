import { describe, expect, it } from 'vitest';
import { barAt, barStart, detectGrid, gridFromModel, nextBeat, rescaleBars, regularBars, startHere } from './beats';

/** A drum loop: a low thump on every beat (a heavier one on beat 1) and a click on the off-beats. */
function loop(bpm: number, meter: number, intro: number, seconds = 60) {
  const rate = 22050;
  const data = new Float32Array(rate * seconds);
  const beat = 60 / bpm;
  for (let k = 0; ; k++) {
    const t = intro + k * beat;
    if (t >= seconds - 0.2) break;
    const heavy = k % meter === 0;
    for (let i = 0; i < 2000; i++) data[Math.round(t * rate) + i] += Math.sin(i * 0.05) * Math.exp(-i / 500) * (heavy ? 1 : 0.5);
    for (let i = 0; i < 200; i++) data[Math.round((t + beat / 2) * rate) + i] += (Math.random() - 0.5) * 0.15;
  }
  return { sampleRate: rate, length: data.length, numberOfChannels: 1, getChannelData: () => data };
}

/** The beat model's answer for a steady song. */
function modelMap(bpm: number, meter: number, bars = 8, intro = 0.5) {
  const beat = 60 / bpm;
  const times: number[] = [];
  const downbeats: number[] = [];
  for (let b = 0; b < bars; b++) {
    const start = intro + b * meter * beat;
    downbeats.push(start);
    for (let k = 0; k < meter; k++) times.push(start + k * beat);
  }
  return { beats: times, bars: downbeats };
}

describe('detectGrid', () => {
  it.each([
    [90, 4],
    [120, 4],
    [76, 3],
    [88, 6],
  ])('finds %i bpm in %i', (bpm, meter) => {
    const grid = detectGrid(loop(bpm, meter, 2.5), meter);
    expect(grid).not.toBeNull();
    expect(Math.abs(grid!.bpm - bpm)).toBeLessThan(1);
    expect(Math.abs(grid!.start - 2.5)).toBeLessThan(0.06);
  });
});

describe('model grid', () => {
  it.each([
    [96, 3],
    [120, 4],
    [156, 6],
  ])('keeps %i bpm and %i beats per bar', (bpm, meter) => {
    const map = modelMap(bpm, meter);
    const grid = gridFromModel(map)!;
    expect(grid.meter).toBe(meter);
    expect(grid.bpm).toBeCloseTo(bpm, 0);
    expect(grid.start).toBe(0.5);
    expect(grid.bars).toEqual(map.bars.map((t) => Math.round(t * 100) / 100));
  });

  it('falls back to the song meter for an unsupported bar length', () => {
    const grid = gridFromModel(modelMap(120, 5), 4)!;
    expect(grid.meter).toBe(4);
  });

  it('needs beats and bars', () => {
    expect(gridFromModel({ beats: [1], bars: [1] })).toBeNull();
    expect(gridFromModel({ beats: [1, 2, 3], bars: [] })).toBeNull();
  });

  it('follows bars through a tempo change', () => {
    // Two 4/4 bars at 120 bpm, then four at 160 bpm.
    const starts = [1, 3, 5, 6.5, 8, 9.5, 11];
    const map = { bars: starts, beats: [] as number[] };
    for (let i = 0; i < starts.length - 1; i++) {
      const gap = (starts[i + 1] - starts[i]) / 4;
      for (let k = 0; k < 4; k++) map.beats.push(starts[i] + k * gap);
    }
    const grid = gridFromModel(map)!;
    expect(grid.meter).toBe(4);
    expect(grid.bars).toEqual(starts);
    expect(grid.bpm).toBe(160);
    for (let i = 0; i < starts.length - 1; i++) {
      expect(barStart(grid, 4, i)).toBe(starts[i]);
      const length = starts[i + 1] - starts[i];
      expect(barAt(grid, 4, starts[i] + length * 0.25)).toEqual({ bar: i, at: 0.25 });
      expect(nextBeat(grid, 4, starts[i]).time).toBeCloseTo(starts[i], 6);
      expect(nextBeat(grid, 4, starts[i] + length * 0.3).time).toBeCloseTo(starts[i] + length * 0.5, 6);
    }
    // Past the last known bar the last bar's length carries on.
    expect(barStart(grid, 4, starts.length)).toBeCloseTo(starts[starts.length - 1] + 1.5, 6);
    expect(startHere(grid, 8.2)).toEqual({ ...grid, by: 'hand', start: 8, bars: [8, 9.5, 11] });
  });

  it('walks six beats in a 6/8 bar', () => {
    const map = { bars: [2, 5, 8], beats: [2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5] };
    const grid = gridFromModel(map, 4)!;
    expect(grid.meter).toBe(6);
    const beats = Array.from({ length: 6 }, (_, i) => nextBeat(grid, 6, 2 + i * 0.5 - (i ? 0.001 : 0)).time);
    expect(beats).toEqual([2, 2.5, 3, 3.5, 4, 4.5]);
    expect(nextBeat(grid, 6, 2.499)).toEqual({ time: 2.5, first: false });
    expect(nextBeat(grid, 6, 2)).toEqual({ time: 2, first: true });
  });
});

describe('following', () => {
  const grid = { bpm: 120, start: 10 };
  it('says nothing before bar 1', () => expect(barAt(grid, 4, 9)).toBeNull());
  it('times a lone bar start from the tempo, not from where it starts', () => expect(barAt({ bpm: 120, start: 30, bars: [30] }, 4, 31)).toEqual({ bar: 0, at: 0.5 }));
  it('counts bars from the start', () => {
    expect(barAt(grid, 4, 10)).toEqual({ bar: 0, at: 0 });
    expect(barAt(grid, 4, 13)).toEqual({ bar: 1, at: 0.5 });
  });
  it('snaps to the nearest beat', () => expect(startHere(grid, 12.3).start).toBe(12.5));
  it('follows bars of uneven length', () => {
    const bars = { bpm: 100, start: 1, bars: [1, 3, 5.5, 8] };
    expect(barAt(bars, 4, 0.5)).toBeNull();
    expect(barAt(bars, 4, 4)).toEqual({ bar: 1, at: 0.4 });
    expect(barAt(bars, 4, 6.75)).toEqual({ bar: 2, at: 0.5 });
    expect(startHere(bars, 5.2)).toEqual({ bpm: 100, by: 'hand', start: 5.5, bars: [5.5, 8] });
  });
});

describe('rescaleBars', () => {
  const g = { bpm: 120, start: 1, bars: [1, 3, 5, 7], meter: 4 };
  it('joins bars in pairs', () => {
    const r = rescaleBars(g, 'longer');
    expect(r.bars).toEqual([1, 5]);
    expect(r.bpm).toBe(60);
  });
  it('splits each bar in two', () => {
    const r = rescaleBars(g, 'shorter');
    expect(r.bars).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(r.bpm).toBe(240);
  });
});

describe('regularBars', () => {
  const beats = Array.from({ length: 160 }, (_, i) => i * 0.5);
  const bars = (indexes: number[]): number[] => indexes.map((i) => beats[i]);
  it('fills missed downbeats and drops stray ones, keeping the steady count', () => {
    const wrong = [0, 4, 8, 13, 16, 24, 28, 31, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72];
    expect(regularBars({ beats, bars: bars(wrong) }).slice(0, 8)).toEqual(bars([0, 4, 8, 12, 16, 20, 24, 28]));
  });
  it('follows the majority when the model started counting on the wrong beat', () => {
    const shifted = [1, 5, 9, 13, 17, 21, 24, 29, 33, 37, 41, 45, 49, 53, 57, 61, 65];
    const out = regularBars({ beats, bars: bars(shifted) });
    expect(out[0]).toBe(beats[1]);
    expect(out[1] - out[0]).toBe(2);
  });
  it('finds 3 beats to the bar', () => {
    const waltz = Array.from({ length: 40 }, (_, i) => i * 3);
    expect(regularBars({ beats, bars: bars(waltz) })[1]).toBe(beats[3]);
  });
  it('keeps the model\'s own bars when they follow no steady count', () => {
    const mixed = [0, 3, 7, 10, 14, 17, 21, 24, 28, 31, 35, 38, 42, 45, 49];
    expect(regularBars({ beats, bars: bars(mixed) })).toEqual(bars(mixed));
  });
});
