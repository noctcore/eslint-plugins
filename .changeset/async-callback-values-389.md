---
'@noctcore/eslint-plugin-security': patch
---

A checked or escaped value handed to an `async` callback keeps its proof: `await Promise.resolve(url).then(async (relay) => fetch(relay))` no longer reports when `url` was checked before.

This covers `Promise.resolve(x).then(async (v) => ...)` and an array method on a one-element literal (`[x].map(async (v) => ...)`), with the sink before or after an `await`, and a check result handed in the same way. The callback has to be written in place without a name, as the only argument, with one parameter it never writes, and a `.then` needs a file that leaves the global `Promise` alone. The value has to be text (`String(x)`, a template) or reach no other code: with `mutate(x)` or `log(x)` around it, inside or outside the callback, the report stays. `no-user-controlled-redirect`, `no-user-controlled-fetch-url`, `no-shell-interpolation`, `no-unescaped-html-response`, `require-sanitized-html`, `auth-cookie-flags` and `require-path-containment` read values this way.

Behaviour change: the same rules newly report two kinds of code they trusted before.

- A callback that uses its own name: `[url].forEach(function next(v) { fetch(v); if (more) next(other); })`. It can run again with an unchecked value. Ordinary safe code reports too when the callback only ever passes itself safe values. A name that is never used is fine.
- A checked value changed through the parameter of a callback that receives it, or through a type assertion: `[url].forEach((v) => { v.push(other); })`, `v[0] = other` or `(url as any)[0] = other`. Such a change counts wherever the callback is written, also above the check, and also when the new content is safe or the value was a string.

Action needed: call a named function with checked values only and check inside it, and change a copy (`[...list]`) instead of the checked value.

Docs: /rules/security/no-user-controlled-redirect/
