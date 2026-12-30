import { describe, expect, it } from 'vitest';
import { ago, health, listenLimits } from './processHealth';

describe('process health', () => {
  it('goes from working to slow to stuck as the silence grows', () => {
    const pulse = { done: 0, slowAfter: 20_000, stuckAfter: 60_000 };
    expect([0, 19_999, 20_000, 60_000].map((quiet) => health(quiet, pulse))).toEqual(['working', 'working', 'slow', 'stuck']);
  });
  it('judges listening by this device’s own pace', () => {
    expect(listenLimits(0)).toEqual({ slowAfter: 90_000, stuckAfter: 240_000 });
    expect(listenLimits(5_000)).toEqual({ slowAfter: 20_000, stuckAfter: 60_000 });
    expect(listenLimits(40_000)).toEqual({ slowAfter: 80_000, stuckAfter: 160_000 });
  });
  it('says how long ago', () => {
    expect([ago(8_400), ago(80_000)]).toEqual(['8 s', '1 min 20 s']);
  });
});
