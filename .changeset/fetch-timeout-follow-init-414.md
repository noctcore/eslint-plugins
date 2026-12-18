---
'@noctcore/eslint-plugin-async-safety': patch
---

`require-fetch-timeout` now follows an options identifier to its `const` object literal, so `const init = { method: 'POST' }; fetch(url, init)` is reported.

Behaviour change: a project that spreads `recommended` may see new reports where a locally built `const` options object has no `signal`. A `let`, a parameter, an object with a `...spread`, or an object written through later (`init.signal = ...`, `Object.assign(init, ...)`) is still skipped.

Action needed: add `signal: AbortSignal.timeout(ms)` to the options object, or apply the editor suggestion.

Docs: /rules/async-safety/require-fetch-timeout/
