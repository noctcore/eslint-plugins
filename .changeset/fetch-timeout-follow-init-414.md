---
'@noctcore/eslint-plugin-async-safety': patch
---

`require-fetch-timeout` now follows an options identifier to its `const` object literal, so `const init = { method: 'POST' }; fetch(url, init)` is reported.

Behaviour change: a project that spreads `recommended` may see new reports where the options argument of the global `fetch` is a locally built, non-exported `const` object with no `signal`. The object is followed only when every other use of it is a plain property read; a `let`, a parameter, a spread, an export, an alias, or passing it to any call keeps the skip. A configured wrapper is judged exactly as before.

Action needed: add `signal: AbortSignal.timeout(ms)` to the options object, or apply the editor suggestion (at the call site when the object is declared outside the calling function).

Docs: /rules/async-safety/require-fetch-timeout/
