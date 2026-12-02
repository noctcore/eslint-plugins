---
"@noctcore/eslint-plugin-security": patch
---

`auth-cookie-flags` reads an inline awaited options literal (`res.cookie(name, value, await { ... })`) through the same plain-data and prototype checks as a spread of an awaited object. A `then` that is not a primitive, or a file that can add `then` to a prototype, leaves the flags unread and the write is reported. `await Promise.resolve({ httpOnly: true, secure: false, sameSite: 'lax' })` in a file that cannot add `then` is now that object, so a weak `secure` is reported on its own instead of every flag missing.
