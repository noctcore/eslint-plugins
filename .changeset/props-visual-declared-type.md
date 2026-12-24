---
'@noctcore/eslint-plugin-react': minor
---

`props-must-be-visual` reads the declared type and whole words of a name, so flags, callbacks, record ids and server arguments are no longer taken for identity or secrets.

Behaviour change: a secret name (`token`, `jwt`, `secret`, `apiKey`, `credential`) now reports only when the member is typed `string`, `number`, `unknown` or `any`, or has no type, so a secret wrapped in a named or inline type goes quiet. A secret name ending in `Id` or `Ids` (`credentialId`) is the id of a record and is quiet too; a `denyPropNames` pattern of your own that matches it reports it again. Identity names and custom `denyPropNames` patterns stay quiet on booleans, functions, React node, element and component types, other `*Props` types and indexed access. No option restores the other old reports. A `denyPropNames` pattern of your own that matches a built-in secret name brings its named and object types back; one spelled exactly like a default pattern does not, so write `^credentials$`, not `credential`. `recommended` users see no new errors.

It is also quiet on `captchaToken`, `recaptchaToken`, `turnstileToken` and `hcaptchaToken`, on a default name that stops inside a word (`currentUsername`), and in a `.ts`, `.mts` or `.cts` file that takes nothing from React and names no `React` or `JSX` type. To check the names again, add a pattern such as `^currentUsern` or `^captchaToken$` to `denyPropNames`, together with the defaults, because your list replaces them. An `npm:` specifier, a versioned URL and a `/// <reference>` are not read as taking from React. No option checks such a plain file; a types file for components is checked when it is `.tsx` or imports from React.

Docs: /rules/react/props-must-be-visual/
