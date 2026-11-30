---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-fetch-url`: with `trustedSources`, `JSON.stringify(config, void 0)` no longer ends the trust. `void` of a literal is `undefined` whatever is in scope, so it cannot be a replacer function. Any other expression in that place (`void 0 || replacer`, a name, a function) still ends it.
