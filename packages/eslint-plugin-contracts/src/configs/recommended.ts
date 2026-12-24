/**
 * Rule id → severity for the `recommended` preset. Keys carry the plugin namespace.
 *
 * A rule that needs options to do anything (`meta.docs.requiresOptions`) is left
 * out, not listed at `error` or `off`: a preset entry that checks nothing
 * would read as coverage the project does not have. The rules left out here
 * are listed in `tests/configs/recommended.test.ts`, and the README's
 * "Opt-in rules" block shows how to enable them.
 *
 * `zod-field-describe` is left out too: it needs no options, but requiring a
 * description on every schema field is a documentation convention, not a
 * defect, and a project that has not adopted it would see an error on every
 * field. It is not in `strict` either, so spreading either preset adds no new
 * errors.
 *
 * `route-params-validated` is left out too: it needs no options, but it
 * recognises routers and param validators by name (`new Hono()`, `param`,
 * `zValidator('param', ...)`), so a project on another router or validator would
 * see nothing or false reports. It is not in `strict` either.
 *
 * `require-explicit-locale` and `no-checksum-weights-outside-module` are left
 * out too: both need no options, but they are opt-in in the release that added
 * them, because a project that formats without a locale, or keeps a checksum
 * vector outside one module, would see new errors on every such call. Neither
 * is in `strict`.
 *
 * The naming conventions (`zod-schema-naming`, `wire-message-naming`) are in
 * `strict` (`./strict.ts`), not here.
 *
 * `money-must-be-decimal` is in `strict` too: nothing in one file tells an amount
 * in whole cents, which a `number` carries exactly, from a decimal amount. So is
 * `require-error-cause`: one file cannot tell a recognised failure that is restated on
 * purpose, a rebuilt error that keeps enough, or an unawaited `return`, from a lost error.
 *
 * `schema-enum-field-consistency` is in `strict` too: it matches fields by name, so the `status`
 * or `type` of two unrelated objects in one module read as one field.
 */
export const recommended = {
  'noctcore-contracts/no-error-stringify': 'error',
  'noctcore-contracts/no-direct-process-env': 'error',
  'noctcore-contracts/fetch-must-check-ok': 'error',
  // Ships OFF: a conservative syntactic slice of a type-aware concern. It needs
  // no options, so it is listed here; enable it where you want the check.
  'noctcore-contracts/require-schema-parse-at-boundary': 'off',
} as const;
