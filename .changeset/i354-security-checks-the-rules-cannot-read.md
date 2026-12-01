---
'@noctcore/eslint-plugin-security': patch
---

Docs only: the rule pages of `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `require-path-containment` and `require-sanitized-html` now list the checks each rule cannot read, with the reason and what to do instead. No rule changes behaviour.

- Redirect and fetch: a check made by a function (imported or local) that only answers yes or no, a value validated against data the file does not hold, a comparison with the request's own origin, a blocklist of private addresses or a DNS guard, a host label confined by a regex, and a client or response method the rule cannot tie to a framework (`this.redirect(...)` inside a framework's own response object, a request function injected through a constructor).
- Path: a local helper that resolves the path, checks containment and returns it, and a sanitizer imported from another module.
- HTML: a write to the `innerHTML` of a detached, inert document.
