export interface LinearScalingOptions {
  /** CPU milliseconds one timed sample should last, so a coarse CPU clock can resolve it (default 60). */
  sampleMs?: number;
  /** Most repetitions of `run` in one sample (default 200). */
  maxRepeats?: number;
  /** Timed rounds that always run before a pass is accepted (default 3). */
  minRounds?: number;
  /** Most rounds to try before giving up (default 12). */
  maxRounds?: number;
  /** Stop trying after this many milliseconds once `minRounds` have run (default 4000). */
  budgetMs?: number;
  /**
   * Largest accepted `largeMin / smallMin`. The large input is 4x the small one, so linear code
   * lands near 4 and quadratic code near 16; the default of 10 sits between them, with room for
   * the allocation and cache effects that put a measured linear ratio at 4 to 5.
   */
  maxRatio?: number;
}

/**
 * CPU milliseconds this process has used. A busy machine does not inflate it the way it inflates
 * wall time: a few-millisecond run can sit descheduled for hundreds of them when a full parallel
 * test run oversubscribes the cores, and the longer run is the one more likely to be hit.
 */
function cpuMs(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

/**
 * Time `run` on `smallInput` and on a `largeInput` that is 4x bigger, in interleaved rounds, and
 * throw unless the fastest large sample comes in under `maxRatio` times the fastest small one.
 *
 * It asserts a ratio, never an absolute duration, and it reads CPU time on every platform, so
 * neither a slow machine nor a loaded one fails it. Windows accounts CPU time in scheduler ticks
 * of about 15.6 ms, so a sample is `r` repetitions of `run`, with `r` chosen so the small sample
 * lasts about `sampleMs` (the large one then lasts about four times that). Load only ever makes a
 * sample slower, so rounds continue until one passes (a pass is conclusive) and only code that is
 * really super-linear uses them all. There is deliberately no absolute floor.
 *
 * Runner-agnostic (it throws instead of calling `expect`), so Vitest and `bun:test` can both use
 * it. Give the calling test an explicit timeout (20 s is plenty) as a backstop.
 */
export function expectLinearScaling<T>(
  smallInput: T,
  largeInput: T,
  run: (input: T) => void,
  { sampleMs = 60, maxRepeats = 200, minRounds = 3, maxRounds = 12, budgetMs = 4000, maxRatio = 10 }: LinearScalingOptions = {},
): void {
  // Warm up the JIT, and size the sample from the fastest of a few wall-clock runs (wall time can
  // only overestimate, which just means fewer repetitions).
  run(smallInput);
  run(largeInput);
  let once = Infinity;
  for (let probe = 0; probe < 3; probe += 1) {
    const started = performance.now();
    run(smallInput);
    once = Math.min(once, performance.now() - started);
  }
  const repeats = Math.min(maxRepeats, Math.max(1, Math.ceil(sampleMs / Math.max(once, 0.001))));

  const sample = (input: T): number => {
    const started = cpuMs();
    for (let repeat = 0; repeat < repeats; repeat += 1) run(input);
    return (cpuMs() - started) / repeats;
  };

  const startedAt = performance.now();
  let smallMin = Infinity;
  let largeMin = Infinity;
  for (let round = 1; round <= maxRounds; round += 1) {
    smallMin = Math.min(smallMin, sample(smallInput));
    largeMin = Math.min(largeMin, sample(largeInput));

    if (round < minRounds) continue;
    if (largeMin < smallMin * maxRatio) return;
    if (performance.now() - startedAt > budgetMs) break;
  }

  throw new Error(
    `expected near-linear scaling: 4x input took ${largeMin.toFixed(2)} ms against ${smallMin.toFixed(2)} ms per run ` +
      `(ratio ${(largeMin / smallMin).toFixed(1)}, limit ${String(maxRatio)}; linear is about 4, quadratic about 16)`,
  );
}
