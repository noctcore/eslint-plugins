import { recommended } from './recommended';

/**
 * Rule id → severity for the `strict` preset: everything in `recommended`, plus
 * the house rules below. A house rule holds in a codebase that follows the same
 * conventions and reports widely in one that does not, so it is one spread away
 * instead of on by default.
 *
 * `prefer-early-return` is a style preference with no fix, and `no-bare-date-now` asks for
 * a project clock seam (`nowMs()` / `now()`) that a stranger's repo does not have.
 *
 * `no-vacuous-expect` is here because a presence or `typeof` check is sometimes the outcome a
 * test is about, and the syntax does not show which.
 *
 * `no-process-exit` is here because one file does not show who calls a function that exits, and
 * `no-narration-comments` because its words do not show whether a step comment adds a fact.
 *
 * Every rule is `error` or `off`, never `warn`, as in `recommended`.
 */
export const strict = {
  ...recommended,
  'noctcore-code-quality/no-bare-date-now': 'error',
  'noctcore-code-quality/no-narration-comments': 'error',
  'noctcore-code-quality/no-process-exit': 'error',
  'noctcore-code-quality/no-vacuous-expect': 'error',
  'noctcore-code-quality/prefer-early-return': 'error',
} as const;
