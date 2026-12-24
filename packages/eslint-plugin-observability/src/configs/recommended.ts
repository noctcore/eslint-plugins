/**
 * Rule id → severity for the `recommended` preset. Keys carry the plugin
 * namespace.
 *
 * House policy: every rule is `error` or `off`, never `warn`. A warning is a rule
 * nobody obeys. `tests/configs/recommended.test.ts` fails if a `warn` comes back.
 *
 * `no-sensitive-fields-in-logs` is left out because it judges by names, and a name
 * such as `tokenKey` can hold a record id as well as a credential, so too many of
 * its reports ask for no change.
 *
 * A rule that needs options to do anything (`meta.docs.requiresOptions`) is left
 * out, not listed at `error` or `off`: a preset entry that checks nothing
 * would read as coverage the project does not have. The rules left out here
 * are listed in `tests/configs/recommended.test.ts`, and the README's
 * "Opt-in rules" block shows how to enable them.
 *
 * `structured-log-arguments` is left out because whether a logger takes a context
 * object next to the message is a fact about the project, declared in a file the
 * rule does not read. A logger that takes only a string cannot satisfy it.
 *
 * `require-event-field` and `typed-event-names` are left out too: an event
 * identifier on every log line is a convention a project adopts, not a defect
 * every codebase has, and `typed-event-names` needs the project's event names
 * module.
 */
export const recommended = {
  'noctcore-observability/no-error-detail-loss': 'error',
} as const;
