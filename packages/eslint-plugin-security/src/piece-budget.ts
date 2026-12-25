/**
 * The most pieces read of one value built from other names. Each name in a
 * template or a `+` is read again wherever it appears, so text that repeats a
 * name which itself repeats a name multiplies with every level.
 */
export const MAX_PIECES = 5000;

/**
 * Counts the pieces read while one value is expanded: every value or constant
 * at the end of a chain of names, each time it is read. The names, templates
 * and `+` on the way to it are not counted, nor is the text between them.
 */
export class PieceBudget {
  private refused = false;

  constructor(private left = MAX_PIECES) {}

  /**
   * What `expand` reads, or `unread` past the limit, which must stand for an
   * unknown piece, never an absent one: a value only partly read is not proven.
   */
  read<T>(expand: () => T, unread: T): T {
    if (this.left === 0) {
      this.refused = true;
      return unread;
    }
    const before = this.left;
    const result = expand();
    if (this.left === before) {
      // It read no other piece, so it is one itself.
      this.left -= 1;
    }
    return result;
  }

  /** How many pieces can still be read, for {@link rewind}. */
  get remaining(): number {
    return this.left;
  }

  /** Uncounts what was read since `remaining` was taken, for an answer that is dropped and read another way. */
  rewind(remaining: number): void {
    this.left = remaining;
  }

  /** True when some piece was left unread. */
  get spent(): boolean {
    return this.refused;
  }
}
