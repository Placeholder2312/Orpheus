import { describe, expect, it } from 'vitest';
import { DialState, describeCents } from './dial';

function run(state: DialState, midi: number | null, seconds: number, dt = 0.02) {
  state.setTarget(midi);
  for (let t = 0; t < seconds; t += dt) state.step(dt);
}

describe('DialState', () => {
  it('snaps to the first pitch it hears', () => {
    const s = new DialState();
    run(s, 62.1, 0.02);
    expect(s.note).toBe(62);
    expect(s.heard).toBe(true);
    expect(Math.round(s.cents)).toBe(10);
  });

  it('smooths small changes instead of jumping', () => {
    const s = new DialState();
    run(s, 60, 0.02);
    run(s, 60.4, 0.02);
    expect(s.midi).toBeGreaterThan(60);
    expect(s.midi).toBeLessThan(60.4);
    run(s, 60.4, 1);
    expect(s.midi).toBeCloseTo(60.4, 2);
  });

  it('keeps the note until the pitch is clearly past the midpoint', () => {
    const s = new DialState();
    run(s, 60, 0.02);
    run(s, 60.55, 1);
    expect(s.note).toBe(60);
    run(s, 60.8, 1);
    expect(s.note).toBe(61);
  });

  it('flicker between two notes does not flip the shown note', () => {
    const s = new DialState();
    run(s, 60.4, 0.5);
    const shown = new Set<number>();
    for (let i = 0; i < 40; i++) {
      run(s, i % 2 ? 60.5 : 60.6, 0.05);
      shown.add(s.note);
    }
    expect(shown.size).toBe(1);
  });

  it('snaps on big jumps and fades but remembers the note in silence', () => {
    const s = new DialState();
    run(s, 60, 0.5);
    run(s, 67, 0.02);
    expect(s.note).toBe(67);
    run(s, null, 2);
    expect(s.live).toBe(false);
    expect(s.strength).toBeLessThan(0.1);
    expect(s.note).toBe(67);
  });

  it('describes cents plainly', () => {
    expect(describeCents(3)).toBe('In tune');
    expect(describeCents(12.4)).toBe('12 cents sharp');
    expect(describeCents(-20)).toBe('20 cents flat');
  });
});
