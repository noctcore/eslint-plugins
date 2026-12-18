import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectLinearScaling } from '../src/scaling';

describe('expectLinearScaling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * A simulated process whose CPU clock reads in whole Windows scheduler ticks, running `run` at
   * `warmMs` per call for each input once warm and three times that for its first few calls, the
   * way a cold JIT does.
   */
  function onTickClock(warmMs: { small: number; large: number }): (input: 'small' | 'large') => void {
    const tickMs = 15.625;
    let simMs = 0;
    const calls = { small: 0, large: 0 };
    vi.spyOn(performance, 'now').mockImplementation(() => simMs);
    vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({
      user: Math.floor(simMs / tickMs) * tickMs * 1000,
      system: 0,
    }));
    return (input) => {
      calls[input] += 1;
      simMs += warmMs[input] * (calls[input] <= 4 ? 3 : 1);
    };
  }

  it('passes linear code whose small sample would otherwise fit in a tick or two of a coarse CPU clock', () => {
    // A ratio of 16 is linear plus the cache noise the limit of 24 allows for. Sized from cold
    // single runs and shared with the large input, the small sample lasted under two ticks, and
    // the fastest round read it one tick short: a ratio past 24.
    const run = onTickClock({ small: 0.02, large: 0.32 });
    expect(() => expectLinearScaling<'small' | 'large'>('small', 'large', run)).not.toThrow();
  });

  it('still fails quadratic code on a coarse CPU clock', () => {
    const run = onTickClock({ small: 0.02, large: 1.28 });
    expect(() => expectLinearScaling<'small' | 'large'>('small', 'large', run)).toThrow(
      /ratio (6[0-9]|7[0-9])\.\d, limit 24/,
    );
  });

  it('lengthens samples that came out too short when a loaded machine stretched the calibration', () => {
    // Wall time runs 30 times faster than CPU time, as for a process that gets a thirtieth of a
    // core: the calibration overestimates every run and sizes samples a tick or less long.
    const tickMs = 15.625;
    let simCpuMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => simCpuMs * 30);
    vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({
      user: Math.floor(simCpuMs / tickMs) * tickMs * 1000,
      system: 0,
    }));
    expect(() =>
      expectLinearScaling('small', 'large', (input) => {
        simCpuMs += input === 'small' ? 2 : 6;
      }),
    ).not.toThrow();
  });

  it('never counts a sample that read no CPU time, so it cannot pass on one', () => {
    // The large input's CPU time never registers (a run shorter than one tick, every time): its
    // per-run minimum would be zero, which passes any ratio.
    let simWallMs = 0;
    let simCpuMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => simWallMs);
    vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({ user: simCpuMs * 1000, system: 0 }));
    expect(() =>
      expectLinearScaling(
        'small',
        'large',
        (input) => {
          simWallMs += 1;
          if (input === 'small') simCpuMs += 1;
        },
        { maxRepeats: 1000 },
      ),
    ).toThrow(/no sample of the large input lasted long enough to read/);
  });

  it('reports super-linear as soon as the first large run exceeds hangMs', () => {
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
            simWallMs += 120;
            simCpuMs += 120;
          } else {
            simWallMs += 1;
            simCpuMs += 1;
          }
        },
        { hangMs: 100 },
      ),
    ).toThrow(/used 120 ms of CPU.*super-linear/);
    expect(largeCalls).toBe(1);
  });
});
