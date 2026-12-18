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
   * CPU milliseconds one sample of either input should last (default 320, about twenty Windows
   * scheduler ticks), so a coarse CPU clock can resolve it. Each input gets its own repeat count,
   * so the small sample lasts as long as the large one instead of `1 / scale` of it.
   */
  sampleMs?: number;
  /** Most repetitions of `run` in one sample (default 200000). */
  maxRepeats?: number;
  /** Timed rounds that always run before a pass is accepted (default 3). */
  minRounds?: number;
  /** Most rounds to try before giving up (default 12). */
  maxRounds?: number;
  /** Stop trying after this many milliseconds once `minRounds` readable samples of each input have run (default 4000). */
  budgetMs?: number;
  /** Fail at once when a single run of the large input uses more CPU milliseconds than this (default 8000). */
  hangMs?: number;
  /**
   * Fail as too loaded to measure once a call has taken this many wall-clock milliseconds without
   * a verdict (default 45000), so it reports why before a 60 s test timeout cuts it off.
   */
  maxWallMs?: number;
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
 * of about 15.6 ms, and a short sample can read a whole tick more or less than it used. So a
 * sample is `r` repetitions of `run`, with `r` sized per input so that the small sample and the
 * large one both last about `sampleMs`: both carry the same few percent of clock error, and taking
 * the fastest round cannot pick a small sample that read one tick where it used three. A sample
 * that reads less than a quarter of `sampleMs` is not counted and raises its input's repeat
 * count instead. The inputs themselves can stay small. Load only ever makes a sample slower, so
 * rounds continue until one passes (a pass is conclusive) and only code that is really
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
 * seconds of CPU, but wall time stretches on a machine that is oversubscribed. A process that gets
 * only a sliver of a core (a hundredth of one needs minutes of wall time for those two seconds)
 * stops after `maxWallMs`. If it has readable samples of both inputs by then, it reports their
 * ratio as usual (noting the load), since load never makes linear code read super-linear; if not,
 * it says the machine was too loaded to measure, not that the code is super-linear.
 */
export function expectLinearScaling<T>(
  smallInput: T,
  largeInput: T,
  run: (input: T) => void,
  {
    scale = 8,
    maxRatio = 3 * scale,
    sampleMs = 320,
    maxRepeats = 200_000,
    minRounds = 3,
    maxRounds = 12,
    budgetMs = 4000,
    hangMs = 8000,
    maxWallMs = 45_000,
  }: LinearScalingOptions = {},
): void {
  const calledAt = performance.now();
  const runs = (input: T, repeats: number): void => {
    for (let repeat = 0; repeat < repeats; repeat += 1) run(input);
  };
  const checkHang = (cpu: number): void => {
    // CPU time, not wall time: a loaded machine can stretch one run several times over.
    if (cpu > hangMs) {
      throw new Error(
        `expected near-linear scaling: one run of the ${String(scale)}x input used ${cpu.toFixed(0)} ms of CPU (limit ${String(hangMs)} ms), ` +
          'which is far beyond linear; the code under test is super-linear',
      );
    }
  };

  // Warm up, then run the large input once on its own: the run that would hang on a quadratic
  // regression.
  run(smallInput);
  const firstStarted = performance.now();
  checkHang(cpuSpentMs(() => run(largeInput)));
  const firstLargeWall = performance.now() - firstStarted;

  // Size each input's repeat count from warm batches that double until one lasts an eighth of
  // `sampleMs`. These read the wall clock: CPU time is process-wide, so the JIT compiler and GC
  // threads busy right after warm-up land in a short batch and, on a coarse clock, inflate it a
  // whole tick at a time. Wall time can only overestimate a run, which shortens a sample; the
  // rounds below lengthen any sample that comes out too short to read.
  const calibrateMs = sampleMs / 8;
  const repeatsFor = (input: T, firstWall: number): number => {
    let batch = 1;
    let wall = firstWall;
    while (wall < calibrateMs && batch < maxRepeats) {
      batch = Math.min(maxRepeats, batch * 2);
      const started = performance.now();
      runs(input, batch);
      wall = performance.now() - started;
    }
    return Math.min(maxRepeats, Math.max(1, Math.ceil((sampleMs * batch) / Math.max(wall, 0.001))));
  };
  const smallFirstStarted = performance.now();
  run(smallInput);
  const small = { input: smallInput, repeats: repeatsFor(smallInput, performance.now() - smallFirstStarted), min: Infinity, counted: 0 };
  const large = { input: largeInput, repeats: repeatsFor(largeInput, firstLargeWall), min: Infinity, counted: 0 };

  // A sample under a quarter of `sampleMs` (or with no CPU time at all, inside one clock tick)
  // says too little to count, and kept as a minimum it could pass anything: it raises the repeat
  // count for the next round instead, by as much as the reading says it needs (at most 16 times).
  const minReadableMs = sampleMs / 4;
  const sample = (state: typeof small): void => {
    const cpu = cpuSpentMs(() => runs(state.input, state.repeats));
    if (state === large && state.repeats === 1) checkHang(cpu);
    if (cpu > 0 && (cpu >= minReadableMs || state.repeats >= maxRepeats)) {
      state.min = Math.min(state.min, cpu / state.repeats);
      state.counted += 1;
    } else {
      const growth = cpu > 0 ? Math.min(16, Math.ceil(sampleMs / cpu)) : 4;
      state.repeats = Math.min(maxRepeats, state.repeats * growth);
    }
  };

  // A pass needs `minRounds` readable samples of each input, and the budget only ends the rounds
  // once it has them: rounds that only resized a sample prove nothing either way.
  const startedAt = performance.now();
  let loadedNote = '';
  for (let round = 1; round <= maxRounds; round += 1) {
    sample(small);
    sample(large);
    const readable = small.counted >= minRounds && large.counted >= minRounds;
    if (readable && large.min < small.min * maxRatio) return;
    const wall = performance.now() - calledAt;
    if (wall > maxWallMs && readable) {
      loadedNote = `; stopped after ${(wall / 1000).toFixed(0)} s of wall time on a loaded machine`;
      break;
    }
    if (wall > maxWallMs) {
      throw new Error(
        `expected near-linear scaling: no verdict after ${(wall / 1000).toFixed(0)} s of wall time (limit ${String(maxWallMs / 1000)} s); ` +
          'the machine is too loaded to measure, so rerun it on a quieter one',
      );
    }
    if (readable && performance.now() - startedAt > budgetMs) break;
  }

  if (small.min === Infinity) {
    throw new Error(
      `expected near-linear scaling: no sample of the small input lasted long enough to read (${String(small.repeats)} runs per sample); ` +
        'make the small input larger so one sample lasts a few clock ticks',
    );
  }
  if (large.min === Infinity) {
    throw new Error(
      `expected near-linear scaling: no sample of the large input lasted long enough to read (${String(large.repeats)} runs per sample), ` +
        'though the small one did; check that the large input really is the bigger one and that `run` does work in proportion to it',
    );
  }
  if (small.counted < minRounds || large.counted < minRounds) {
    throw new Error(
      `expected near-linear scaling: not enough readable samples after ${String(maxRounds)} rounds ` +
        `(${String(small.counted)} small and ${String(large.counted)} large, ${String(minRounds)} of each needed); ` +
        'samples kept reading too short, so raise maxRounds or make the inputs larger',
    );
  }
  throw new Error(
    `expected near-linear scaling: ${String(scale)}x input took ${large.min.toFixed(2)} ms against ${small.min.toFixed(2)} ms per run ` +
      `(ratio ${(large.min / small.min).toFixed(1)}, limit ${String(maxRatio)}; linear is about ${String(scale)}, quadratic about ${String(scale ** 2)}${loadedNote})`,
  );
}
