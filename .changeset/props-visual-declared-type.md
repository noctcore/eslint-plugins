---
'@noctcore/eslint-plugin-react': minor
---

`props-must-be-visual` reads the declared type, so flags, callbacks and render slots are no longer taken for identity or secrets.

Behaviour change: a secret name (`token`, `jwt`, `secret`, `apiKey`, `credential`) now reports only when the member is typed `string`, `number`, `unknown` or `any`, or has no type, so a secret wrapped in a named or inline type goes quiet. Identity names and custom `denyPropNames` patterns stay quiet on booleans, functions, React node, element and component types, other `*Props` types and indexed access. No option restores the old reports. `recommended` users see no new errors.

Docs: /rules/react/props-must-be-visual/
