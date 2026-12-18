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

  /**
   * A simulated process on a Windows tick clock that gets `1 / slowdown` of a core: wall time runs
   * `slowdown` times faster than CPU time, so every wall-clock estimate of a run comes out that
   * many times too long. `spike` slows the first `smallRuns` runs of the small input by a further
   * `factor`, as when another job starts while the small input is being sized.
   */
  function onLoadedTickClock(
    costMs: { small: number; large: number },
    slowdown: number,
    spike = { factor: 1, smallRuns: 0 },
  ): (input: 'small' | 'large') => void {
    const tickMs = 15.625;
    let simCpuMs = 0;
    let simWallMs = 0;
    let smallRuns = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => simWallMs);
    vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({
      user: Math.floor(simCpuMs / tickMs) * tickMs * 1000,
      system: 0,
    }));
    return (input) => {
      if (input === 'small') smallRuns += 1;
      const spiking = input === 'small' && smallRuns <= spike.smallRuns;
      simCpuMs += costMs[input];
      simWallMs += costMs[input] * slowdown * (spiking ? spike.factor : 1);
    };
  }

  it('lengthens samples that came out too short when a loaded machine stretched the calibration', () => {
    // A thirtieth of a core: the calibration sizes every sample a tick or less long. Sized from
    // single runs, the small sample read a whole tick or none, and the fastest round failed.
    const run = onLoadedTickClock({ small: 0.02, large: 0.16 }, 30);
    expect(() => expectLinearScaling<'small' | 'large'>('small', 'large', run)).not.toThrow();
  });

  it('passes linear code with cache noise on a loaded machine, counting only samples long enough to read', () => {
    // A ratio of 16 on a thirtieth of a core, with a spike that makes the small input's sizing
    // twelve times too short: its sample lasts 1.7 ticks and reads one. Counted as it comes, that
    // reading puts the ratio at 27; below a quarter of sampleMs it is lengthened instead.
    const run = onLoadedTickClock({ small: 0.02, large: 0.32 }, 30, { factor: 12, smallRuns: 600 });
    expect(() => expectLinearScaling<'small' | 'large'>('small', 'large', run)).not.toThrow();
  });

  it('sizes samples from warm batches, so an idle machine spends no round on resizing', () => {
    // The first ten runs of each input are twenty times slower, as before the JIT optimises them.
    const tickMs = 15.625;
    let simMs = 0;
    const calls = { small: 0, large: 0 };
    vi.spyOn(performance, 'now').mockImplementation(() => simMs);
    const cpuUsage = vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({
      user: Math.floor(simMs / tickMs) * tickMs * 1000,
      system: 0,
    }));
    expectLinearScaling<'small' | 'large'>('small', 'large', (input) => {
      calls[input] += 1;
      simMs += (input === 'small' ? 0.02 : 0.16) * (calls[input] <= 10 ? 20 : 1);
    });
    // One reading for the first large run, then two per sample: three rounds of two samples.
    expect(cpuUsage).toHaveBeenCalledTimes(2 + 3 * 2 * 2);
  });

  it('says the machine is too loaded, not that the code is super-linear, once maxWallMs runs out', () => {
    const run = onLoadedTickClock({ small: 0.02, large: 0.16 }, 1000);
    expect(() => expectLinearScaling<'small' | 'large'>('small', 'large', run)).toThrow(
      /no verdict after \d+ s of wall time \(limit 45 s\); the machine is too loaded to measure/,
    );
  });

  it('says there were not enough readable samples when the rounds run out first', () => {
    const run = onLoadedTickClock({ small: 0.02, large: 0.16 }, 30);
    expect(() =>
      expectLinearScaling<'small' | 'large'>('small', 'large', run, { maxRounds: 3 }),
    ).toThrow(/not enough readable samples after 3 rounds/);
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
    ).toThrow(/no sample of the large input lasted long enough to read.*check that the large input really is the bigger one/);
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
