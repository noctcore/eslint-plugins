export interface LinearScalingOptions {
  /** Timed rounds that always run before a pass is accepted (default 3). */
  minRounds?: number;
  /** Most rounds to try before giving up (default 40). */
  maxRounds?: number;
  /** Stop trying after this many milliseconds once `minRounds` have run (default 2000, 4000 where wall time is the clock). */
  budgetMs?: number;
  /**
   * Largest accepted `largeMin / smallMin`. The large input is 4x the small one, so linear code
   * lands near 4 and quadratic code near 16; the default of 10 sits between them, with room for
   * the allocation and cache effects that put a measured linear ratio at 4 to 5 (and, on a slow
   * Windows runner, once at 8).
   */
  maxRatio?: number;
}

/**
 * Milliseconds of CPU time this process has used, which a busy machine does not inflate the way
 * it inflates wall time (a run of a few milliseconds can sit descheduled for hundreds of them
 * when a full parallel test run oversubscribes the cores). Windows accounts CPU time in coarse
 * scheduler ticks, far too coarse for a run this short, so there it falls back to wall time.
 */
const wallClock = process.platform === 'win32';
const clock: () => number = wallClock
  ? () => performance.now()
  : () => {
      const { user, system } = process.cpuUsage();
      return (user + system) / 1000;
    };

/**
 * Time `run` on `smallInput` and on a `largeInput` that is 4x bigger, in interleaved rounds, and
 * throw unless the fastest large run comes in under `maxRatio` times the fastest small run.
 *
 * It asserts a ratio, never an absolute duration, so a slow machine does not fail it. Load only
 * ever makes a run slower, so it can push the minimum up but never below the true cost: rounds
 * continue until one passes (a pass is conclusive), and only code that is really super-linear
 * uses them all. There is deliberately no absolute floor: size `smallInput` so one run takes a
 * few milliseconds, well above timer noise, and a quadratic regression (16x) cannot hide.
 *
 * Runner-agnostic (it throws instead of calling `expect`), so Vitest and `bun:test` can both use
 * it. Give the calling test an explicit timeout as a backstop for the failing case.
 */
export function expectLinearScaling<T>(
  smallInput: T,
  largeInput: T,
  run: (input: T) => void,
  { minRounds = 3, maxRounds = 40, budgetMs = wallClock ? 4000 : 2000, maxRatio = 10 }: LinearScalingOptions = {},
): void {
  // Warm up the JIT before timing.
  run(smallInput);
  run(largeInput);

  const startedAt = performance.now();
  let smallMin = Infinity;
  let largeMin = Infinity;
  for (let round = 1; round <= maxRounds; round += 1) {
    const smallStart = clock();
    run(smallInput);
    smallMin = Math.min(smallMin, clock() - smallStart);

    const largeStart = clock();
    run(largeInput);
    largeMin = Math.min(largeMin, clock() - largeStart);

    if (round < minRounds) continue;
    if (largeMin < smallMin * maxRatio) return;
    if (performance.now() - startedAt > budgetMs) break;
  }

  throw new Error(
    `expected near-linear scaling: 4x input took ${largeMin.toFixed(2)} ms against ${smallMin.toFixed(2)} ms ` +
      `(ratio ${(largeMin / smallMin).toFixed(1)}, limit ${String(maxRatio)}; linear is about 4, quadratic about 16)`,
  );
}
