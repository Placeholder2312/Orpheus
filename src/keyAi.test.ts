import { describe, expect, it } from 'vitest';
import { centreWindow, keyFromClass, resultFromProbs } from './keyAi';

describe('neural key mapping', () => {
  it('maps class indexes to tonic and mode', () => {
    expect(keyFromClass(0)).toEqual({ tonic: 9, mode: 'major' }); // A Major
    expect(keyFromClass(10)).toEqual({ tonic: 7, mode: 'major' }); // G Major
    expect(keyFromClass(22)).toEqual({ tonic: 9, mode: 'minor' }); // A minor
    expect(keyFromClass(23)).toEqual({ tonic: 10, mode: 'minor' }); // Bb minor
  });
  it('picks best and runner-up', () => {
    const probs = new Array(24).fill(0.01);
    probs[22] = 0.7;
    probs[0] = 0.2;
    const r = resultFromProbs(probs)!;
    expect(r.best).toEqual({ tonic: 9, mode: 'minor' });
    expect(r.runnerUp).toEqual({ tonic: 9, mode: 'major' });
    expect(r.confidence).toBe('high');
  });
  it('rejects a wrong-sized output and keeps the middle of long audio', () => {
    expect(resultFromProbs([1, 2])).toBeNull();
    expect(centreWindow(new Float32Array(22050 * 300)).length).toBe(22050 * 120);
  });
});

describe('combining recordings', () => {
  const mk = (i: number, p: number) => {
    const a = new Array(24).fill((1 - p) / 23);
    a[i] = p;
    return resultFromProbs(a)!;
  };
  it('lets the instruments outvote a doubtful voice', async () => {
    const { combineResults } = await import('./keyAi');
    const out = combineResults([
      { result: mk(22, 0.8), weight: 1 },
      { result: mk(0, 0.4), weight: 0.5 },
    ]);
    expect(out.status === 'ok' && out.best).toEqual({ tonic: 9, mode: 'minor' });
  });
});
