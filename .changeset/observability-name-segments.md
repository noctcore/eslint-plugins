---
'@noctcore/eslint-plugin-observability': minor
---

`no-sensitive-fields-in-logs` now reads acronym names (`CSRFToken`, `JWTSecret`); new `matchPlurals` option, and `nameSegments` and `makeNameMatcher` are exported.

Behaviour change: `no-sensitive-fields-in-logs` (in `recommended` at `error`) can now report names it missed before. The name splitter breaks an upper-case acronym run before its last capital, so `CSRFToken` reads as `csrf`, `token` and `JWTSecret` as `jwt`, `secret`, and the default single-word denyNames `token` and `secret` now match them. `userID` is `user`, `id`, `HTMLParser` is `html`, `parser`; `base64Key`, `apiKey`, `API_KEY` and `tokenize` split as before, a lone trailing `s` stays with its acronym (`SSNs`), a single-letter prefix does not split (`XToken`), and a compact pattern such as `csrftoken` keeps matching `CSRFToken`. The flag, count and timestamp exemptions (`hasPassword`, `tokenCount`) still read the name without acronym splitting, so an acronym never makes a name exempt and nothing reported before stops being reported (`DIDAccessToken` is still reported). The same splitter feeds `audit-pii-declared`, so a single-word `piiFields` entry matches acronym names there too.

Action needed: a project that spreads `recommended` may see new errors on such names. Rename the field, pass it through a redactor, or list the exact name in `allowNames` (for example `csrfToken`).

Docs: /rules/observability/no-sensitive-fields-in-logs/

New option `matchPlurals` (default `false`, so nothing changes until you set it) makes a plural segment match its singular single-word denyName: `passwords`, `authTokens`, `addresses`, `policies`. It strips `ies` to `y`, `es` only after s, x, z, ch or sh, and otherwise just `s`; it never touches a segment ending in `ss` and does not match `secretary` or `secretes`. Irregular plurals are not handled.

`nameSegments` and `makeNameMatcher(patterns, { matchPlurals })` are now named exports of the package, documented in the README as a stable API, so runtime log redaction can use the same matching as the lint rule.
