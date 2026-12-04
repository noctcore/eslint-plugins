import { expect } from 'bun:test';

/**
 * Measure `run` on a `smallInput` and a `4x` larger `largeInput` across interleaved rounds,
 * taking the minimum of each to filter out OS scheduling spikes, and assert the ratio stays
 * well below quadratic (`< maxRatio * smallMin`).
 */
export function expectLinearScaling<T>(
  smallInput: T,
  largeInput: T,
  run: (input: T) => void,
  rounds = 4,
  maxRatio = 10,
): void {
  // Warm up JIT before timing.
  run(smallInput);
  run(largeInput);

  let smallMin = Infinity;
  let largeMin = Infinity;
  for (let round = 0; round < rounds; round += 1) {
    const s0 = performance.now();
    run(smallInput);
    smallMin = Math.min(smallMin, performance.now() - s0);

    const l0 = performance.now();
    run(largeInput);
    largeMin = Math.min(largeMin, performance.now() - l0);
  }

  expect(largeMin).toBeLessThan(Math.max(smallMin * maxRatio, 50));
}
