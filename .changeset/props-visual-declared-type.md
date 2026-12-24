---
'@noctcore/eslint-plugin-react': minor
---

`props-must-be-visual` reads the declared type, so flags, callbacks, render slots and record ids are no longer taken for identity or secrets.

Behaviour change: a secret name (`token`, `jwt`, `secret`, `apiKey`, `credential`) now reports only when the member is typed `string`, `number`, `unknown` or `any`, or has no type, so a secret wrapped in a named or inline type goes quiet. A secret name ending in `Id` or `Ids` (`credentialId`) is the id of a record and is quiet too; a `denyPropNames` pattern of your own that matches it reports it again. Identity names and custom `denyPropNames` patterns stay quiet on booleans, functions, React node, element and component types, other `*Props` types and indexed access. No option restores the other old reports. A `denyPropNames` pattern of your own that matches a built-in secret name brings its named and object types back; one spelled exactly like a default pattern does not, so write `^credentials$`, not `credential`. `recommended` users see no new errors.

Docs: /rules/react/props-must-be-visual/
