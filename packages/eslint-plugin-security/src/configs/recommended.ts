/**
 * Rule id → severity for the `recommended` preset. Keys carry the plugin
 * namespace.
 *
 * `require-path-containment` is a high-false-positive, opt-in heuristic and is
 * intentionally omitted. It is exported and documented, so a consumer can enable
 * it explicitly at `error`, but it is not on by default.
 *
 * `server-action-through-client` is omitted for a different reason: it needs
 * `actionClients`, the names of the project's action-client builders, and there
 * is no universal default. With an empty list it accepts no client and reports
 * every exported action, so a shared preset cannot turn it on for a stranger's
 * repo. Enable it with your own clients, e.g.
 *   'noctcore-security/server-action-through-client': ['error', { actionClients: ['actionClient', 'authActionClient'] }]
 *
 * `require-sanitized-html` is omitted because a real codebase has trusted HTML
 * the rule cannot prove safe: a syntax highlighter's output, compiled Markdown,
 * a JSON-LD `<script>`. Staying quiet on those takes a per-project
 * `trustedSources` list, which is the mark of an opt-in rule. Enable it with
 * your own producers, e.g.
 *   'noctcore-security/require-sanitized-html': ['error', { trustedSources: ['highlighter.codeToHtml()'] }]
 *
 * `bcrypt-rounds-min` needs no options and its default of 10 holds for most
 * projects, but the package is at 1.x, where a rule entering `recommended` is a
 * breaking change, so it ships opt-in. Enable it, with your own minimum if your
 * policy is stricter, e.g.
 *   'noctcore-security/bcrypt-rounds-min': ['error', { minRounds: 12 }]
 *
 * `no-shell-interpolation` is omitted because it often cannot see where a value comes
 * from: on real projects close to half of the reports with a clear answer were
 * on commands that were safe, such as test helpers and commands built from fixed names.
 * Enable it for code that starts programs with values from users, files or the
 * network, naming your own command runners if you have any, e.g.
 *   'noctcore-security/no-shell-interpolation': ['error', { extraCallees: ['runShell'] }]
 *
 * `no-unescaped-html-response` needs no options, but the package is at 1.x,
 * where a rule entering `recommended` is a breaking change, and most servers
 * answer with JSON, so it ships opt-in. Enable it, naming your own escaper if
 * the defaults miss it (escaping modules count by their import), e.g.
 *   'noctcore-security/no-unescaped-html-response': ['error', { sanitizers: ['escapeHtml', 'utils.escapeHtml'] }]
 *
 * `auth-cookie-flags` needs no options either, and is omitted for the same 1.x
 * reason. It also picks auth cookies by name, so a cookie called `session` that
 * holds no credential is reported until `authCookieNames` is narrowed. Enable
 * it, naming your shared cookie config, e.g.
 *   'noctcore-security/auth-cookie-flags': ['error', { trustedConfigNames: ['AUTH_COOKIE_OPTIONS'] }]
 *
 * `crypto-key-from-config-must-be-decoded`, `no-insecure-random-in-security-context`
 * and `require-nosniff-with-dynamic-content-type` need no options, but the
 * package is at 1.x, where a rule entering `recommended` is a breaking change,
 * so they ship opt-in. The insecure-random rule also judges by names, which
 * trades some precision for coverage, and the nosniff rule cannot see a
 * header set by middleware for the whole app (helmet). Enable them, naming
 * your own config getters, words and header helpers if the defaults miss
 * them, e.g.
 *   'noctcore-security/crypto-key-from-config-must-be-decoded': ['error', { configGetters: ['configService.getOrThrow'] }]
 *   'noctcore-security/no-insecure-random-in-security-context': ['error', { allowIn: ['scripts/seed.ts'] }]
 *   'noctcore-security/require-nosniff-with-dynamic-content-type': ['error', { helpers: ['applySecurityHeaders'] }]
 *
 * `no-user-controlled-fetch-url` and `no-user-controlled-redirect` are omitted because most of their reports on real
 * projects are false alarms: one file rarely shows that a helper or a list has checked the target. Enable them, e.g.
 *   'noctcore-security/no-user-controlled-fetch-url': ['error', { strict: true }]
 *   'noctcore-security/no-user-controlled-redirect': ['error', { sanitizers: ['sanitizeReturnTo'] }]
 */
export const recommended = {
  'noctcore-security/no-timing-unsafe-compare': 'error',
  'noctcore-security/presigned-post-requires-policy': 'error',
} as const;
