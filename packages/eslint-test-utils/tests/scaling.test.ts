import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectLinearScaling } from '../src/scaling';

describe('expectLinearScaling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports super-linear when the large-sample cap leaves small samples below one CPU clock tick', () => {
    const tickMs = 15.625;
    let simWallMs = 0;
    let simCpuMs = 0;

    vi.spyOn(performance, 'now').mockImplementation(() => simWallMs);
    vi.spyOn(process, 'cpuUsage').mockImplementation(() => {
      const quantizedMs = Math.floor(simCpuMs / tickMs) * tickMs;
      return { user: quantizedMs * 1000, system: 0 };
    });

    expect(() =>
      expectLinearScaling(
        'small',
        'large',
        (input) => {
          const costMs = input === 'small' ? 0.005 : 1;
          simWallMs += costMs;
          simCpuMs += costMs;
          // Align the end of a small sample below the next tick boundary to simulate a coarse
          // scheduler clock where short samples never cross a tick.
          if (input === 'small' && simCpuMs % tickMs > 12) {
            simCpuMs = Math.floor(simCpuMs / tickMs) * tickMs;
          }
        },
        { budgetMs: 50, maxRounds: 3 },
      ),
    ).toThrow(/capped small sample.*registered no CPU time.*super-linear/);
  });

  it('reports super-linear when a large sizing run exceeds hangMs', () => {
    let simWallMs = 0;
    let simCpuMs = 0;
    let largeCalls = 0;

    vi.spyOn(performance, 'now').mockImplementation(() => simWallMs);
    vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({
      user: simCpuMs * 1000,
      system: 0,
    }));

    expect(() =>
      expectLinearScaling(
        'small',
        'large',
        (input) => {
          if (input === 'large') {
            largeCalls += 1;
            const costMs = largeCalls === 1 ? 50 : 120;
            simWallMs += costMs;
            simCpuMs += costMs;
          } else {
            simWallMs += 1;
            simCpuMs += 1;
          }
        },
        { hangMs: 100 },
      ),
    ).toThrow(/used 120 ms of CPU.*super-linear/);
    expect(largeCalls).toBe(2);
  });
});
