---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` closes two ways to change a value without spelling the name the rule looks for:

- `Promise.resolve(cmd).then((c) => ...)` is followed as an exact move only when the file leaves `Promise` as it is. A destructuring key now counts like a member read, so `const { constructor: C } = value` cancels it as `value.constructor` does (also for `console` and the other globals the rule checks the same way), and so does a member or destructuring key computed at run time (`value['__pro' + 'to__']`, `value[k]`, `const { [k]: p } = value`) and any use of `Reflect`, since such a key can spell `__proto__` or `constructor`. A file that reads members by a runtime key keeps the report on such a `.then` callback.
- The `@IsIn` DTO reading is now also cancelled by these ways of reading a controller method by a name the file does not spell, besides `c[k]`: a destructuring key computed at run time (`const { [k]: f } = c`), any use of `Reflect` (`Reflect.get(c, k)`), `eval`, `Function` or a name of the global object (`globalThis`, `global`, `window`, `self`), and `Object` other than calling `Object.keys`, `freeze`, `isFrozen`, `is`, `hasOwn` or `fromEntries` on the global itself (`Object.values(c)`, `Object.entries(c)`, `Object.getOwnPropertyDescriptor(p, k)`, `const O = Object` and `const { values } = Object` all cancel it). A library helper that takes the object and the name as separate arguments (lodash `invoke(c, k, v)` or `get(c, k).call(c, v)`) is still not seen; the rule docs list it as a limit.

No report is removed.
