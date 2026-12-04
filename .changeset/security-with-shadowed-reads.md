---
'@noctcore/eslint-plugin-security': patch
---

A name read inside a `with` body that is declared outside it no longer counts as the value it was given: the `with` object may hold another value under that name.

Behaviour change: in a classic script, the URL, shell, HTML, path, nosniff, cookie and timing rules report again where a proof relied on such a read.

The read is refused for a `const`, a `let` written once, a property or element of a `const` object or array, a `const` allowlist, `Set`, regex or host checked before the sink, an identity helper, a `const` holding a `Request` or an options object, a global (`Number`, `URL`, `encodeURIComponent`), an imported encoder or sanitizer, a configured trusted source, trusted origin, sanitizer or trusted config name, the base of a containment check, the name of a nosniff header, and a key that `no-timing-unsafe-compare` proves server-fixed. A `var` declared in the body is refused too, since it belongs to the enclosing function. A binding declared inside the body is read as written, and so is a read in the `with` object expression itself (`with (fetch(endpoint))`). Finding a sink (`require('child_process')`, a `Content-Type` header name), a decoder or a secret still follows the read.
