---
'@noctcore/eslint-plugin-security': minor
---

`no-user-controlled-fetch-url` leaves `recommended`, and by default reports only URLs that request data can be seen to reach.

Behaviour change: the rule is no longer on in `recommended`, because most of its reports on real projects were false alarms. Turn it back on with `'noctcore-security/no-user-controlled-fetch-url': 'error'`.

Once enabled, a URL that arrives as a function parameter, a call result, a class field or another value of unknown origin is no longer reported by default. The default reports data of the incoming request (Express, Node `http`, Koa, Hono, Nest, SvelteKit, Next, Lambda) that reaches the part of the URL that picks the host, followed through the variables of a function and one step into a function of the same file called by its name, a method of the same class called on `this`, or a method called on a name declared with the class as its type (the name is matched over the whole file). Set the new option `strict: true` to report everything the rule cannot prove fixed, as before: `'noctcore-security/no-user-controlled-fetch-url': ['error', { strict: true }]`.

At both levels, a value fixed outside a request now counts as an origin once `/`, `?` or `#` closes it, or as the whole URL: an import or a `require`, `process.env`, `import.meta.env`, the page's own `location`, and a class field that only its declaration or the constructor fills (not `this.state`). A value with a fallback (`process.env.API_URL || other`) is still reported by `strict`. A field that the file writes anywhere else is not trusted, and neither is any field or built URL when the file writes a URL host field or a member whose name cannot be read. A service worker that sends on the request it answers is not reported.

Action needed: enable the rule yourself if you rely on it, with `strict` in a library, a proxy or a server whose URLs come from its callers. The default does not see a URL whose request is in another file, and published SSRF bugs in libraries often look like that.

Docs: /rules/security/no-user-controlled-fetch-url/
