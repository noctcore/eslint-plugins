---
'@noctcore/eslint-plugin-async-safety': patch
---

`require-fetch-timeout` now follows an options identifier to its `const` object literal, so `const init = { method: 'POST' }; fetch(url, init)` is reported.

Behaviour change: a project that spreads `recommended` may see new reports where the options argument of the global `fetch` is a locally built, non-exported `const` object with no `signal`. The object is followed only when every other use of it is a plain property read; a `let`, a parameter, a spread, a computed key, an export, an alias, calling a method on it, or passing it to any call keeps the skip. A configured wrapper is judged exactly as before. An inline options literal with a computed key the rule cannot read (`{ [K]: ctrl.signal }`) or a `__proto__: base` entry is now skipped too, where it was reported before.

Action needed: add `signal: AbortSignal.timeout(ms)` to the options object, or apply the editor suggestion (for a locally built object it rewrites the call's argument to `{ ...init, signal: AbortSignal.timeout(ms) }`, so every call or loop pass gets a fresh signal).

Docs: /rules/async-safety/require-fetch-timeout/
