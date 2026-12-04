---
'@noctcore/eslint-plugin-observability': minor
---

`no-sensitive-fields-in-logs` now reads acronym names (`CSRFToken`, `JWTSecret`); new `matchPlurals` option, and `nameSegments` and `makeNameMatcher` are exported.

Behaviour change: `no-sensitive-fields-in-logs` (in `recommended` at `error`) can now report names it missed before. The name splitter breaks an upper-case acronym run before its last capital, so `CSRFToken` reads as `csrf`, `token` and `JWTSecret` as `jwt`, `secret`, and the default single-word denyNames `token` and `secret` now match them. `userID` is `user`, `id`, `HTMLParser` is `html`, `parser`; `base64Key`, `apiKey`, `API_KEY` and `tokenize` split as before. The same splitter feeds `audit-pii-declared`, so a single-word `piiFields` entry matches acronym names there too.

Action needed: a project that spreads `recommended` may see new errors on such names. Rename the field, pass it through a redactor, or list the exact name in `allowNames` (for example `csrfToken`).

Docs: /rules/observability/no-sensitive-fields-in-logs/

New option `matchPlurals` (default `false`, so nothing changes until you set it) makes a plural segment match its singular single-word denyName: `passwords`, `authTokens`, `addresses`, `policies`. It strips `s`, `es` or `ies`, never touches a segment ending in `ss`, and does not match `secretary`. Irregular plurals are not handled.

`nameSegments` and `makeNameMatcher(patterns, { matchPlurals })` are now named exports of the package, documented in the README as a stable API, so runtime log redaction can use the same matching as the lint rule.
