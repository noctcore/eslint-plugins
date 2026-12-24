/**
 * The most pieces read of one value built from other names. Each name in a
 * template or a `+` is read again wherever it appears, so text that repeats a
 * name which itself repeats a name multiplies with every level.
 */
export const MAX_PIECES = 5000;

/**
 * Counts the pieces read while one value is expanded. Past the limit
 * {@link take} is false, and the caller must read the piece as unknown, never
 * as absent: a value that is only partly read is not proven.
 */
export class PieceBudget {
  private left = MAX_PIECES;

  take(): boolean {
    this.left -= 1;
    return this.left >= 0;
  }

  get spent(): boolean {
    return this.left < 0;
  }
}
