export interface LinearScalingOptions {
  /**
   * How many times bigger `largeInput` is than `smallInput`, in the dimension that drives the
   * guarded cost (default 8). A bigger step separates linear (`scale`) from quadratic
   * (`scale ** 2`) by more, so a noisy run cannot cross from one to the other.
   */
  scale?: number;
  /**
   * Largest accepted `largeMin / smallMin` (default `3 * scale`). Linear code lands near `scale`
   * and quadratic code near `scale ** 2`; the limit sits well between them, clear of the
   * allocation, GC and cache noise that moves a linear ratio by a factor of two or so.
   */
  maxRatio?: number;
  /**
   * CPU milliseconds one large sample should last (default 320), so a coarse CPU clock can
   * resolve it; the small sample then lasts about `1 / scale` of that. The repeat count is sized
   * from the large input, so a slow `run` repeats less instead of running longer.
   */
  sampleMs?: number;
  /**
   * CPU milliseconds one small sample should last at least (default 80, about five Windows
   * scheduler ticks), so a very fast `run` still gives a small sample the clock can resolve.
   */
  minSmallSampleMs?: number;
  /** Most repetitions of `run` in one sample (default 200000). */
  maxRepeats?: number;
  /** Timed rounds that always run before a pass is accepted (default 3). */
  minRounds?: number;
  /** Most rounds to try before giving up (default 12). */
  maxRounds?: number;
  /** Stop trying after this many milliseconds once `minRounds` have run (default 4000). */
  budgetMs?: number;
  /** Fail at once when a single run of the large input uses more CPU milliseconds than this (default 8000). */
  hangMs?: number;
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

function wallMs(run: () => void): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

function cpuSpentMs(run: () => void): number {
  const started = cpuMs();
  run();
  return cpuMs() - started;
}

/**
 * Time `run` on `smallInput` and on a `largeInput` that is `scale` times bigger, in interleaved
 * rounds, and throw unless the fastest large sample comes in under `maxRatio` times the fastest
 * small one.
 *
 * It asserts a ratio, never an absolute duration, and it reads CPU time on every platform, so
 * neither a slow machine nor a loaded one fails it. Windows accounts CPU time in scheduler ticks
 * of about 15.6 ms, so a sample is `r` repetitions of `run`, with `r` chosen so the large sample
 * lasts about `sampleMs`; the inputs themselves can stay small. Load only ever makes a sample
 * slower, so rounds continue until one passes (a pass is conclusive) and only code that is really
 * super-linear uses them all. There is deliberately no absolute floor.
 *
 * Neither Vitest nor `bun:test` can interrupt synchronous code, so a regression that makes `run`
 * quadratic would hang the suite rather than fail it. Keep `largeInput` small enough that a
 * quadratic `run` still ends in seconds (tens of thousands of characters, not millions): the
 * helper then fails, instead of waiting, as soon as one large run uses more than `hangMs` of CPU, and a
 * regression costs at most a few seconds before it is reported.
 *
 * Runner-agnostic (it throws instead of calling `expect`), so Vitest and `bun:test` can both use
 * it. Give the calling test an explicit timeout (60 s) as a backstop: a passing run takes about two
 * seconds of CPU, but wall time stretches on a machine that is oversubscribed.
 */
export function expectLinearScaling<T>(
  smallInput: T,
  largeInput: T,
  run: (input: T) => void,
  {
    scale = 8,
    maxRatio = 3 * scale,
    sampleMs = 320,
    minSmallSampleMs = 80,
    maxRepeats = 200_000,
    minRounds = 3,
    maxRounds = 12,
    budgetMs = 4000,
    hangMs = 8000,
  }: LinearScalingOptions = {},
): void {
  const measureLargeOnce = (): number => {
    let elapsed = Infinity;
    const cpu = cpuSpentMs(() => {
      elapsed = wallMs(() => run(largeInput));
    });
    // CPU time, not wall time: a loaded machine can stretch one run several times over.
    if (cpu > hangMs) {
      throw new Error(
        `expected near-linear scaling: one run of the ${String(scale)}x input used ${cpu.toFixed(0)} ms of CPU (limit ${String(hangMs)} ms), ` +
          'which is far beyond linear; the code under test is super-linear',
      );
    }
    return elapsed;
  };

  // Warm up the JIT. The first large run is the one that would hang on a quadratic regression.
  run(smallInput);
  const firstLarge = measureLargeOnce();

  // Size the sample from the fastest of a few wall-clock runs of each input (wall time can only
  // overestimate, which just means fewer repetitions): long enough that the large sample lasts
  // about `sampleMs` and the small one at least `minSmallSampleMs`. The large sample is capped at
  // four times `sampleMs`, so super-linear code (whose small sample would otherwise set a huge
  // repeat count) still fails within seconds; its small sample then reads fewer ticks, but its
  // ratio sits far above the limit.
  const largeOnce = Math.max(Math.min(firstLarge, measureLargeOnce(), measureLargeOnce()), 0.0001);
  const smallOnce = Math.max(Math.min(wallMs(() => run(smallInput)), wallMs(() => run(smallInput)), wallMs(() => run(smallInput))), 0.0001);
  const uncappedWanted = Math.max(sampleMs / largeOnce, minSmallSampleMs / smallOnce);
  const cappedWanted = (4 * sampleMs) / largeOnce;
  const largeSampleCapped = cappedWanted < uncappedWanted && Math.ceil(cappedWanted) <= maxRepeats;
  const wanted = Math.min(uncappedWanted, cappedWanted);
  const repeats = Math.min(maxRepeats, Math.max(1, Math.ceil(wanted)));

  const sample = (input: T): number => {
    const started = cpuMs();
    for (let repeat = 0; repeat < repeats; repeat += 1) run(input);
    return (cpuMs() - started) / repeats;
  };

  const startedAt = performance.now();
  let smallMin = Infinity;
  let largeMin = Infinity;
  for (let round = 1; round <= maxRounds; round += 1) {
    // A sample that read no CPU time at all fell inside one clock tick: it says nothing, and kept as
    // the minimum it would make every later ratio infinite.
    const small = sample(smallInput);
    if (small > 0) smallMin = Math.min(smallMin, small);
    largeMin = Math.min(largeMin, sample(largeInput));

    if (round >= minRounds && smallMin !== Infinity && largeMin < smallMin * maxRatio) return;
    if (round >= minRounds && performance.now() - startedAt > budgetMs) break;
  }

  if (smallMin === Infinity) {
    if (largeSampleCapped) {
      throw new Error(
        `expected near-linear scaling: ${String(scale)}x input took ${largeMin.toFixed(2)} ms per run while the ` +
          `capped small sample (${String(repeats)} runs per sample) registered no CPU time; the code under test is super-linear`,
      );
    }
    throw new Error(
      `expected near-linear scaling: no sample of the small input registered any CPU time (${String(repeats)} runs per sample); ` +
        'make the small input larger so one sample lasts a few clock ticks',
    );
  }
  throw new Error(
    `expected near-linear scaling: ${String(scale)}x input took ${largeMin.toFixed(2)} ms against ${smallMin.toFixed(2)} ms per run ` +
      `(ratio ${(largeMin / smallMin).toFixed(1)}, limit ${String(maxRatio)}; linear is about ${String(scale)}, quadratic about ${String(scale ** 2)})`,
  );
}
