/*
 * Rule id -> severity for the `recommended` preset. Keys carry the plugin namespace.
 *
 * A rule is here when its defaults hold on production source with no project
 * knowledge. Test setup legitimately performs several writes outside a
 * transaction, so a project that lints its specs usually scopes
 * `prisma-write-in-transaction` to production files with a `files`/`ignores`
 * block rather than relying on the preset alone.
 *
 * Deliberately NOT here, because each needs the project's own registry and does
 * nothing without it: `tenant-scoped-tables-require-where` and
 * `tenant-write-must-carry-tenant-id` (`tenantModels`),
 * `soft-deletable-tables-require-deleted-at` (`softDeleteModels`) and
 * `restrict-model-writes` (`restrictions`). A preset entry that reports nothing
 * would read as coverage the project does not have.
 *
 * Also not here: `no-raw-sql-outside-allowlist`. Too few of the reports on real
 * code were problems: a file or statement that legitimately runs raw SQL is a
 * project fact, and `*Unsafe` with operator-configured or fixed text reads the
 * same as a sink.
 *
 * Also not here: `mutation-entry-must-reach-audit`, which needs type
 * information and throws without it, so a preset entry would break every
 * untyped lint that spreads the preset.
 *
 * Also not here, the query-shape rules, each opt-in until it has run on real
 * code: `no-query-in-iteration` needs no project facts but is new, and goes in
 * only once a release has shown it precise; `findmany-requires-bound` guesses
 * which fields are foreign keys from their names and needs `allowIn` for
 * deliberate whole-table reads; `no-external-io-in-transaction` knows only
 * `fetch` until `receivers` names the project's mail, storage and queue
 * clients; `prisma-contains-requires-escaped-input` needs the project's LIKE
 * escaper in `escapers` before it can tell an escaped value from a raw one.
 *
 * Also not here, the transaction race rules: `read-before-lock-in-transaction`
 * needs the project's lock helpers in `lockFunctions` (without them every
 * helper-locked read is reported), so it is opt-in and marked as needing options.
 * `create-after-find-needs-unique-mapping` needs no project facts but is new and
 * reports a model with no unique key the same way, so it goes in only once a
 * release has shown it precise.
 * `cas-where-must-pin-observed-state` checks nothing until `fields` names the
 * project's fenced state fields.
 */
export const recommended = {
  'noctcore-prisma/no-audit-write-in-transaction': 'error',
  'noctcore-prisma/no-cross-tenant-id-in-where': 'error',
  'noctcore-prisma/no-request-body-in-write': 'error',
  'noctcore-prisma/no-unscoped-prisma-outside-allowlist': 'error',
  'noctcore-prisma/prisma-tx-uses-tx-not-client': 'error',
  'noctcore-prisma/prisma-write-in-transaction': 'error',
} as const;
