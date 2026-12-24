/**
 * Rule id → severity for the `recommended` preset. Keys carry the plugin
 * namespace.
 *
 * The opinionated / niche rules — `interface-prefix-i` (a house-style naming
 * convention) and `no-template-trim-empty-ternary` (a very specific inline
 * shape) — are intentionally omitted. They are exported and documented, so a
 * consumer can enable them explicitly, but they are not on by default.
 *
 * The test-discipline rules below are omitted because each needs a
 * per-project fact before it is precise at `error`:
 * - `no-message-only-throw-assertion`: whether an error instance pins its class
 *   depends on the runner (Vitest compares it, Jest only its message), and a
 *   project's own class-pinning assertion helpers are configured by name.
 * - `no-sleep-in-unit-tests`: which test files are unit tests, not suites that
 *   drive real processes or databases, is a naming convention.
 * - `no-real-clock-in-unit-tests`: the same naming convention, plus the clock
 *   module the project mocks, which is its own.
 * - `typed-mock-over-double-cast`: some targets are too wide to `Pick` from
 *   (an ORM client, a framework request), and only the project can list them.
 *
 * `no-dynamic-import-of-static-specifier`, `no-double-assertion` and `no-todo-comment` are omitted
 * because each is a stricter house policy that a project adopts on purpose: a file can import a
 * module both ways for a reason, a double assertion is sometimes the honest escape hatch, and a
 * TODO ban or an expiry convention is a team agreement. `no-todo-comment` also has two modes.
 *
 * `prefer-web-first-page-assertions` is omitted because it only means something
 * in Playwright specs: elsewhere `page.url()` can be a Puppeteer page or a CMS
 * record, where no retrying matcher exists. Enable it for the spec files.
 *
 * `no-vacuous-expect` is in `strict` (`./strict.ts`), not here: the syntax does not show whether a
 * presence or `typeof` check is the outcome a test is about.
 *
 * `no-conditional-expect` is in `strict`, not here: a `catch` can be checked by an earlier assertion
 * or by the caller of a helper, which the rule does not see. `no-real-network-in-unit-tests` is there
 * too: it does not recognise a server whose `listen` call is in another file.
 *
 * `no-process-exit` is in `strict`, not here: one file does not show who calls a function that
 * exits. `no-narration-comments` is there too: its words do not show whether a step comment adds
 * a fact the code does not.
 *
 * `prefer-early-return` (style) and `no-bare-date-now` (asks for a project
 * clock seam) are in `strict` too.
 */
export const recommended = {
  'noctcore-code-quality/no-historical-comments': 'error',
  'noctcore-code-quality/no-pr-reference-comments': 'error',
  'noctcore-code-quality/no-elided-code-comments': 'error',
  'noctcore-code-quality/no-focused-tests': 'error',
  'noctcore-code-quality/skipped-tests-need-tracking': 'error',
  'noctcore-code-quality/no-swallowed-assertion': 'error',
  'noctcore-code-quality/fake-timers-must-be-restored': 'error',
} as const;
