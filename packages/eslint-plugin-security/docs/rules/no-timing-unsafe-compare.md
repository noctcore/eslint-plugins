# `noctcore-security/no-timing-unsafe-compare`

> An HMAC digest or signature must not be compared with `===` / `!==` / `==` / `!=` or `Buffer#equals`; use `crypto.timingSafeEqual`.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

String equality and `Buffer#equals` return at the first byte that differs. When one side is the
signature your server computed and the other is the one a caller sent, how long a rejection takes
says how many leading bytes of the forgery were right. Repeated enough times, that is a
byte-by-byte way to forge a webhook signature or a signed cookie without ever knowing the key:

```ts bad
import { createHmac } from 'node:crypto';

export function verify(body: string, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(body).digest('hex');
  return expected === signature;
}
```

`crypto.timingSafeEqual` takes the same time whatever the contents. It throws on buffers of
different lengths, so check the length first; the length of an HMAC is not a secret.

```ts good
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(body: string, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(signature, 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
```

`eslint-plugin-security`'s `detect-possible-timing-attacks` looks for names like `password`,
`token` and `secret`, and reports `if (token === undefined)`, which is why it is usually turned
off. This rule decides by where the value came from, not by what it is called.

## What it flags

A comparison (`===`, `!==`, `==`, `!=`, or `a.equals(b)`) where exactly one side is a secret and
the other is not a static value. A value is a secret only when the code shows its origin:

- `.digest(...)` on a chain that starts at `createHmac(...)` (or `crypto.createHmac(...)`),
  through `.update(...)` calls and `const` bindings in the same file;
- the result of `crypto.subtle.sign(...)`, the Web Crypto signer;
- an expression named in `secretSources`;
- any of those through `Buffer.from(x)`, `new Uint8Array(x)`, `new Buffer(x)`, `x.toString(...)`,
  `x.toLowerCase()`, `x.toUpperCase()`, or a `const` that holds one.

```ts bad
const hmac = createHmac('sha256', secret);
hmac.update(rawBody);
// Buffer#equals stops at the first difference too
if (!hmac.digest().equals(Buffer.from(header, 'hex'))) {
  throw new Error('bad signature');
}
```

```ts good
const hmac = createHmac('sha256', secret);
hmac.update(rawBody);
const expected = hmac.digest();
const given = Buffer.from(header, 'hex');
if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
  throw new Error('bad signature');
}
```

### Both sides secret, with `bothSecret`

By default a secret compared with another secret is left alone (see below). Turn on `bothSecret`
and those comparisons are reported too: a blind index computed now against the one stored on a
row, or a hash of a browser-bind cookie against the stored hash. Either side can be learned byte
by byte from how long the comparison takes, and neither is a MAC minted for this one comparison.
Name the computer and the stored field in `secretSources` so the rule can see both.

```ts bad options={"bothSecret":true,"secretSources":["this.blindIndex.index()","existing.ssnHash"]}
export class EmployeeService {
  update(input: { ssn: string }, existing: { ssnHash: string; firmId: string }) {
    const ssnHash = this.blindIndex.index(input.ssn, existing.firmId);
    if (ssnHash !== existing.ssnHash) {
      // the identifier changed: check it is not taken
    }
  }
}
```

```ts good options={"bothSecret":true,"secretSources":["this.blindIndex.index()","existing.ssnHash"]}
export class EmployeeService {
  update(input: { ssn: string }, existing: { ssnHash: string; firmId: string }) {
    const ssnHash = this.blindIndex.index(input.ssn, existing.firmId);
    if (!this.blindIndex.matches(ssnHash, existing.ssnHash)) {
      // matches() checks the shape, then calls timingSafeEqual
    }
  }
}
```

The double-HMAC pattern stays silent even with `bothSecret` on. The rule treats a comparison
as that pattern only when every check below passes; if any one fails, it reports.

**Both sides:** each is a digest of a `createHmac` call, and the two calls sit in the same function.

**The key:** both calls use the same key. A lone identifier is matched by its declaration (a
shadowing name is a different key); any other expression by its text and the declarations its
names resolve to. The key expression itself contains no call or `new`, so it cannot mint a fresh
key per call.

**Every value the key is built from** is one of:

- a literal, or a template, `+`, `||`, `??`, conditional or array of these values;
- a global that is not named like the request (`process.env.MAC`), and that this file never
  writes. A leading `global.`, `globalThis.`, `window.` or `self.` is dropped before matching, so
  `global.process.env` is `process.env`, and a static bracket key is a name
  (`globalThis['process'].env`, `process.env['MAC']`). A runtime bracket key cuts the path at the
  object above it, so `process.env[k] = v` and `delete process.env[k]` write every `process.env`
  key. Counted as a write, anywhere in the file: an assignment, update or `delete` on a path
  rooted at the global; a bare global name passed to a call other than a reading one; and
  `process.env` (or `process`) used as anything but the object of a member read, such as an alias
  (`const vars = process.env`), a call argument (`Object.assign(global.process.env, body)`), or a
  runtime key straight under `process` (`process['e' + 'nv']`). Any such write counts for every
  `process.env` key. The global object itself used that way (`const g = globalThis`) counts for
  every global. Reading a value out (`connect(process.env.URL)`, `process.env[name]`) is not a
  write;
- a `const` declared once to a plain name (not destructured), never reassigned, whose
  initializer passes these same checks, and whose contents this file never changes (below).

**Inside a `const` initializer** a call is allowed, because it runs once: the callee must be a
global or an import (not a function of this file, a parameter or a local binding), its receiver
must pass these checks unless it is an import (`crypto.randomBytes(32)`), and so must every
argument. So `const key = randomBytes(32)` and `const config = loadConfig()` (with `loadConfig`
imported) pass.

**Contents never change:** for each such `const`, every use of it, or of a member chain on it
(`cfg.mac.key`), anywhere in the file is a read: an operand, a template part, a test, the
receiver of a method that is not a mutating one (`push`, `pop`, `shift`, `unshift`, `splice`,
`fill`, `sort`, `reverse`, `copyWithin`, `set`, `add`, `delete`, `clear`, `assign`, `append`,
`write`, ...), or an argument of a reading call: `createHmac`, `Buffer.from`, `String`,
`Object.freeze`, `Object.isFrozen` or `console.*`. Anything else counts as a change: an
assignment, update or `delete` on it or a member, passing it or a member to any other call
(`Object.assign(cfg.mac, body)`, `buf.copy(cfg.mac.key)`), or letting it or a member escape into
another binding, property, array, return value or spread.

**Never accepted** in a key, so a key that uses one is reported: a parameter (even a bare
`key: Buffer`; any parameter can carry what the caller sent, such as a Nest `@Body() dto`), an
import read as a value, a `let`, a destructured binding, a `this.` field, an object literal
(`const cfg = { macKey: Buffer.alloc(32) } as const` is not accepted as a key source), a name like
`req`, `request`, `body`, `query`, `params` or `headers` (also passed whole to a call,
`deriveKey(req)`), a `.request`, `.req`, `.body`, `.query`, `.params`, `.headers` or `.cookies`
member on any object (`globalThis.lastRequest.body.key`), and Koa's `ctx.query`. A key that mixes
a parameter with a module secret (`` `${t}:${SECRET}` ``) is reported too.

### Blind spots of the key proof

The checks above are the whole proof; anything they do not name is not checked. In particular:

- **Other modules.** The proof reads one file. An imported function or module object is trusted
  as a callee or call receiver, so a module that returns caller input from such a function,
  mutates an exported object this file reads, or writes `process.env`, is not seen.
- **Aliases created elsewhere.** A value this file hands nowhere but that another module holds a
  reference to, and changes, is not seen.
- **Runtime behaviour of trusted calls.** A global or imported function is assumed to return the
  same server-side value for the same arguments; the rule does not look inside it.
- **Objects handed back by a method.** A member chain is followed only through member reads. An
  object returned by a non-mutating method (such as `Map#get`) and then changed is not seen:
  `cfg.map.get('mac').key = req.body.key` leaves `cfg` accepted.

```ts good options={"bothSecret":true,"secretSources":["this.blindIndex.index()","existing.ssnHash"]}
import { createHmac, randomBytes } from 'node:crypto';

export function sameToken(expected: string, given: string): boolean {
  const key = randomBytes(32);
  const a = createHmac('sha256', key).update(expected).digest('hex');
  const b = createHmac('sha256', key).update(given).digest('hex');
  return a === b;
}
```

## What it does not flag

- **`createHash(...)` digests.** An unkeyed hash is not a secret. ETags, cache keys, content
  addresses and integrity checks compare them constantly, and learning a stored SHA-256 byte by
  byte does not reveal what was hashed. Only the keyed `createHmac` (and a Web Crypto signature)
  can be forged, so only those count.
- **A secret against a static value**: `digest === undefined`, `digest !== ''`, `sig == null`.
  There is no caller-supplied input on the other side to measure.
- **A secret against another secret**, unless `bothSecret` is on. Comparing `hmac(k, a)` with
  `hmac(k, b)` is the double-HMAC pattern, a documented defence: the attacker cannot choose the
  bytes being compared. With `bothSecret` on, only that pattern stays silent (see above).
- **Lengths.** `expected.length !== given.length` is the guard `timingSafeEqual` needs.
- **Names.** `token === providedToken` is not reported unless the rule can see where `token` came
  from. If it holds a secret the rule cannot derive, name it in `secretSources`.

```ts good
import { createHash } from 'node:crypto';

// an ETag is a hash of public content, not a secret
export function isFresh(body: string, ifNoneMatch: string): boolean {
  return createHash('sha256').update(body).digest('hex') === ifNoneMatch;
}
```

### Not checked: an unguarded `timingSafeEqual`

`timingSafeEqual(a, b)` without a length guard throws a `RangeError` when the lengths differ. The
rule does not report that. Equal lengths often hold by construction, when both sides are digests
of the same algorithm or the header was validated to a fixed length before it got here, and the
syntax cannot tell those apart from the unguarded case. A rule that guessed would fire on correct
code.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `secretSources` | `string[]` | `[]` | Expressions (source text) that hold a secret the rule cannot derive on its own: `process.env.API_KEY`, `config.webhookSecret`. An entry ending in `()` matches any call to that callee, whatever its arguments: `getApiKey()`. |
| `bothSecret` | `boolean` | `false` | Also report a secret compared with another secret (a computed digest against a stored one, two configured sources). The double-HMAC pattern stays silent when every check listed under "Both sides secret" passes: both sides minted by `createHmac` in the same function under the same key, built from literals, unwritten globals and unchanged `const` bindings only. |

```js
'noctcore-security/no-timing-unsafe-compare': ['error', {
  secretSources: ['process.env.ADMIN_API_KEY', 'config.webhookSecret', 'getApiKey()'],
  // also compare stored digests: name the computer and the stored field above
  bothSecret: true,
}]
```

```ts bad options={"secretSources":["process.env.ADMIN_API_KEY"]}
export function isAdmin(headers: Headers): boolean {
  return headers.get('x-api-key') === process.env.ADMIN_API_KEY;
}
```

```ts good options={"secretSources":["process.env.ADMIN_API_KEY"]}
import { timingSafeEqual } from 'node:crypto';

export function isAdmin(headers: Headers): boolean {
  const given = Buffer.from(headers.get('x-api-key') ?? '');
  const expected = Buffer.from(process.env.ADMIN_API_KEY ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

## When not to use it

The rule is in `recommended`. It only fires where the code itself shows a keyed digest or a
signature being compared to a runtime value, so there is rarely a reason to turn it off.
