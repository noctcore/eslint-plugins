---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` closes two ways to change a value without spelling the name the rule looks for:

- `Promise.resolve(cmd).then((c) => ...)` is followed as an exact move only when the file leaves `Promise` as it is. A destructuring key now counts like a member read, so `const { constructor: C } = value` cancels it as `value.constructor` does (also for `console` and the other globals the rule checks the same way), and so does a member or destructuring key computed at run time (`value['__pro' + 'to__']`, `value[k]`, `const { [k]: p } = value`) and any use of `Reflect`, since such a key can spell `__proto__` or `constructor`. A file that reads members by a runtime key keeps the report on such a `.then` callback.
- The `@IsIn` DTO reading is cancelled by every way the file can read a controller method by a name it does not spell, not only `c[k]`: a destructuring key computed at run time (`const { [k]: f } = c`), any use of `Reflect` (`Reflect.get(c, k)`), `eval`, `Function` or a name of the global object (`globalThis`, `global`, `window`, `self`), and `Object` other than calling `Object.keys`, `freeze`, `isFrozen`, `is`, `hasOwn` or `fromEntries` on the global itself (`Object.values(c)`, `Object.entries(c)`, `Object.getOwnPropertyDescriptor(p, k)`, `const O = Object` and `const { values } = Object` all cancel it).

No report is removed.
