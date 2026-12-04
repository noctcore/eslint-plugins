---
'@noctcore/eslint-plugin-security': minor
---

Add a `bothSecret` option to `no-timing-unsafe-compare` and three opt-in rules for raw config keys, insecure random and missing nosniff.

Docs: /rules/security/no-timing-unsafe-compare/

A project that spreads `recommended` as-is sees no new errors. The new rules are `crypto-key-from-config-must-be-decoded`, `no-insecure-random-in-security-context` and `require-nosniff-with-dynamic-content-type`; the option defaults to `false` and the three rules are left out of the preset.

`no-timing-unsafe-compare` with `bothSecret: true` also reports a secret compared with another secret: a blind index computed now against the one stored on a row, or a hash of a cookie against the stored hash, once both are named in `secretSources`. The double-HMAC pattern stays silent: both sides digested by `createHmac` in the same function under the same key, proven server-fixed (built only from literals, globals and `const` bindings; a key that uses a parameter (also behind a method call), an import read as a value, a `let`, a `const` whose contents this file changes or lets escape, a global this file writes, a local helper, a key minted inline or a request read is reported; the doc lists every check and the blind spots).

`crypto-key-from-config-must-be-decoded` reports a `createHmac`, `createCipheriv` or `createDecipheriv` key that is the raw string from a config getter (`configService.get`, `configService.getOrThrow`, `this.config.get`, `this.config.getOrThrow` by default, set with `configGetters`) or `process.env`, directly, through one `const`, destructured (`const { KEY } = process.env`), or through `Buffer.from(x)` or `new TextEncoder().encode(x)`, which keep the text's bytes. Keys decoded with `Buffer.from(x, 'base64' | 'base64url' | 'hex')`, derived with `hkdfSync`, `scryptSync` or `pbkdf2Sync`, or passed through any other call such as a project key parser are left alone.

`no-insecure-random-in-security-context` reports `Math.random()` whose binding, enclosing function or file is named with a security word (`token`, `secret`, `key`, `nonce`, `password`, `salt`, `otp` by default, set with `names`). Names are matched word by word, so `monkey` and `keyboard` do not match `key`; skip files with `allowIn`.

`require-nosniff-with-dynamic-content-type` reports a response whose `Content-Type` is set from a runtime value (`setHeader`, `set`, `header`, `writeHead`, `type`, `contentType`) when the same function never sets `X-Content-Type-Options: nosniff` and calls none of the configured `helpers`. Only nosniff set on that same response (or a `const` alias of it) counts. Literal types and constants built from literals are left alone; nosniff set app-wide by middleware is not visible to it, so such a project should leave it off.
