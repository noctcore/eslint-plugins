---
'@noctcore/eslint-utils': patch
'@noctcore/eslint-plugin-security': patch
'@noctcore/eslint-plugin-electron': patch
---

A containment check against a member of an object (`cfg.root`, a walked array) no longer counts when that member can change before the test, and a broad base read through a literal is refused.

Behaviour change: `require-path-containment` (security) and `no-renderer-setting-to-fs` (electron), both in `recommended`, report again where a containment check relied on one of the shapes below, so a project that spreads `recommended` may see new errors.

A base read as a member is refused when something that can run before the test may change that member: a write to it, to a member above or under it, or under a key that is not fixed (`o.c = '/'`, `o[k] = x`, `ROOTS.length = 0`), the same through another name that holds the object (`const p = o; p.c = '/'`), a method that may write it (`ROOTS.push('/')`, also `unshift`, `splice`, `fill`), and the object handed to a call, stored or exported (`mutate(o)`, `Object.assign(o, x)`, `Reflect.set(o, 'c', '/')`, `Object.defineProperty(o, 'c', d)`). A write to another fixed key (`o.hits++`, `o.cache.x = 1`, `ROOTS.label = 'x'`), handing the member itself on (`log(o.c)`) and calls that only read (`JSON.stringify(o)`, `ROOTS.join(',')`) leave the check as it was. A broad value is now found through an object or array literal entry (`const o = { c: '/' }` then `o.c`), a destructured literal (`const [b] = ['/']`, `const { b } = { b: '/' }`, also through a second destructuring), a destructuring default that may apply because the value beside it may be `undefined` (`const [b = '/'] = [maybe()]`, `const { root = '/' } = opts`), and an array walked by `for...of` through a name, an alias or a member (`const ROOTS = [BASE, '/']`, `const ROOTS = A`, `for (const r of cfg.roots)`). A write through a callback's third argument and a writing method named like a reading array method are not seen; the rule docs list them.
