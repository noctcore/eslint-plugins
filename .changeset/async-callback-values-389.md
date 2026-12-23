---
'@noctcore/eslint-plugin-security': patch
---

A checked or escaped value handed to an `async` callback keeps its proof: `await Promise.resolve(url).then(async (relay) => fetch(relay))` no longer reports when `url` is text that was checked before.

This covers `Promise.resolve(x).then(async (v) => ...)` and an array method on a one-element literal (`[x].map(async (v) => ...)`), with the sink before or after an `await`, and a check result handed in the same way. The callback has to be written in place without a name, as the only argument, with one parameter it never writes, and a `.then` needs a file that leaves the global `Promise` alone. Other code can run while the callback waits, so the value has to be one nothing can change: text (`String(x)`, a template, `url.searchParams.get('next')`, such text through an imported or top-level `escapeHtml(x)`, or `DOMPurify.sanitize(x)` on an import) or a value proven a string before the call (`typeof x === 'string'`, `LIST.includes(x)`). A `new URL(...)` object counts when it goes straight to the call under no other name, and a literal of cookie flags when it is spread into the options there (`{ ...flags }`). Any other value, such as `req.query.next` checked only by a regex, keeps its report. `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `no-unescaped-html-response`, `require-sanitized-html`, `auth-cookie-flags` and, for a check result, `require-path-containment` read values this way.

Behaviour change: two kinds of code that these rules trusted before are newly reported.

- A callback that uses its own name: `[url].forEach(function next(v) { fetch(v); if (more) next(other); })`. It can run again with an unchecked value. Ordinary safe code reports too when the callback only ever passes itself safe values. A name that is never used is fine. This applies to all seven rules; in `require-path-containment` only to a callback that receives the result of a check.
- A checked value changed through the parameter of a callback that receives it, or through a type assertion: `[url].forEach((v) => { v.push(other); })`, `v[0] = other` or `(url as any)[0] = other`. Such a change counts wherever the callback is written, also above the check, and also when the new content is safe or the value was a string. A second name taken through a type assertion (`let list = url as string[]`) is now followed like a plain one, also when that name is assigned again. This applies to `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `no-unescaped-html-response` and `require-path-containment`.

Action needed: call a named function with checked values only and check inside it, and change a copy (`[...list]`) instead of the checked value.

Docs: /rules/security/no-user-controlled-redirect/
