---
'@noctcore/eslint-plugin-security': minor
---

`no-user-controlled-redirect` leaves `recommended`, and by default reports only targets that request data can be seen to reach.

Behaviour change: the rule is no longer on in `recommended`, because most of its reports on real projects were false alarms. Turn it back on with `'noctcore-security/no-user-controlled-redirect': 'error'`.

Once enabled, a redirect target that arrives as a function parameter, a call result, a class field or a stored value is no longer reported by default. Set the new option `strict: true` to report every target the rule cannot prove fixed, as before: `'noctcore-security/no-user-controlled-redirect': ['error', { strict: true }]`.

At both levels, a value fixed outside a request now counts as an origin once `/`, `?` or `#` closes it, or as the whole target: an import or a `require`, `process.env`, `import.meta.env`, the page's own `location`, and a class field that only its declaration or the constructor fills (not `this.state`). A value with a fallback (`process.env.API_URL || other`) is still reported by `strict`. A field that the file writes anywhere else is not trusted, and neither is any field or built URL when the file writes a URL host field or a member whose name cannot be read. A `Location` header is not reported when the literal status 201 is set in the same call chain or response init, since browsers do not follow it.

Docs: /rules/security/no-user-controlled-redirect/
