/**
 * Rule id → severity for the `recommended` preset. Keys carry the plugin namespace.
 *
 * House policy: every rule is `error` or `off`, never `warn`. A warning is a rule
 * nobody obeys. `tests/configs/recommended.test.ts` fails if a `warn` comes back.
 *
 * Left out on purpose:
 * - `context-value-must-be-memoized`: how often a provider renders is decided by its
 *   parents, in other files, so too many reports cost no render. It is in `strict`.
 * - `no-unguarded-web-storage`: whether storage can throw depends on where the
 *   code runs, which the files often do not say (an Electron renderer reads like
 *   web code), so too many reports are about calls that cannot throw. It is in
 *   `strict`.
 * - `empty-state-requires-error-gate`: a state-handling convention that reads names
 *   (`isEmpty`, `isLoading`, the error flags), so a project opts in once it follows them.
 * - `zustand-require-selector`: a re-render cost, not a defect, and a tiny store is
 *   fine subscribing to everything, so it is an opt-in with an allowlist.
 * - `enforce-context-consumption`: checks nothing until its `contexts` registry is set.
 * - `no-native-date-input`: a house convention (use the design system's date
 *   picker), not a defect every codebase has.
 * - `no-hardcoded-design-values`: only a design system or UI library that
 *   themes through tokens wants it; an app styled with the Tailwind palette
 *   would see a report on most class strings.
 *
 * Naming, size caps and the thin component shell are house conventions and sit
 * in `strict` (`./strict.ts`), not here.
 */
export const recommended = {
  // Fires only on an effect whose whole body is `setX(...)` of values read from
  // its own deps; anything with a branch, call or cleanup bails out unflagged.
  'noctcore-react/no-effect-derived-state': 'error',
  'noctcore-react/no-jsx-in-hooks': 'error',
  'noctcore-react/no-prop-drilling': 'error',
  // A password field without `autoComplete` defeats password managers. Precise on
  // any codebase: an explicit value of any kind, `"off"` included, silences it.
  'noctcore-react/password-input-requires-autocomplete': 'error',
  'noctcore-react/prefer-lazy-state-init': 'error',
  'noctcore-react/props-must-be-visual': 'error',
  // A state update after an await with nothing to cancel it is a real bug, and
  // any recognisable guard (AbortController, a cancel flag, a cleanup) silences it.
  'noctcore-react/require-effect-cancellation': 'error',
} as const;
