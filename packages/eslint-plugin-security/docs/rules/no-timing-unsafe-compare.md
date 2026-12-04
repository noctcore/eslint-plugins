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

The double-HMAC pattern stays silent even with `bothSecret` on: both sides are digests of
`createHmac` calls in the same function, under the same key, and the code proves that key is a
value the server fixed and the caller cannot influence. The proof is strict. The key may be
built only from literals, globals that are not named like the request (`process.env.KEY`) and
`const` bindings declared once to a plain name, never written and never changed through (see
below), whose initializers pass the same test. An initializer runs once, so a call there is fine
when the function is a global or an import and its receiver and arguments pass too
(`const key = randomBytes(32)`, `const key = crypto.randomBytes(32)`,
`const config = loadConfig()` with `loadConfig` imported). A lone identifier key is matched by its
declaration, so a shadowing name is a different key. The attacker cannot choose the bytes
being compared, which is the point of the pattern.

Everything else is reported:

- an HMAC against a stored digest, or two minted in different functions;
- two HMACs under different keys, including a shadowing `const key` in an inner block and a
  `let key` reassigned between the two calls;
- a key minted inline on each side (`createHmac('sha256', randomBytes(32))` twice: two keys);
- a key that uses a **parameter** anywhere, even a bare `key: Buffer` parameter. Any parameter
  can carry what the caller sent (a Nest `@Body() dto`, a route handler's `req`, an options
  object), so the rule does not try to tell them apart. Hoist the key into a `const` the
  function draws or loads itself;
- a key that reads the request anywhere: a name like `req`, `request`, `body`, `query`, `params`
  or `headers` (also passed whole to a call, `deriveKey(req)`), a `.request` or `.req` member on
  any object (`context.request.query.k`), or Koa's `ctx.query`;
- a parameter or other unproven value behind a method call (`clientKey.trim()`,
  `input.getKey()`, `dto.key.toString()`, `Buffer.from(clientKey.slice(0))`): the receiver is
  part of the value;
- a `const` whose contents may change anywhere in the file: a mutating method on it or a member
  of it (`keys.push(...)`, `.set`, `.splice`, `.unshift`, `.assign`), an assignment, update or
  `delete` on a member (`box[0] = ...`, `cfg.macKey = ...`), passing it to any call other than a
  reading one (`createHmac`, `Buffer.from`, `String`), so `Object.assign(cfg, req.body)` and
  `Object.defineProperty(cfg, ...)` count, or letting it escape into another binding, property,
  array, return value or spread;
- a function of the same file used to build the key (`const key = getKey()` with a local
  `getKey`): its body is not analysed, so it is refused;
- a key built from an import read as a value, a `this.` field, a `let`, a destructured binding,
  or an object or array literal (`const cfg = { macKey: Buffer.alloc(32) } as const` is not
  accepted as a key source): the rule cannot prove what they hold.

A key that mixes a parameter with a module secret (`` `${t}:${SECRET}` ``) is reported too: the
rule cannot prove the secret part makes the whole key unguessable, so it does not guess.

### Blind spots of the key proof

The proof reads one file. An imported function or module object is trusted as a callee or a
call receiver (`loadConfig()`, `crypto.randomBytes(32)`), so a module that returns caller input
from such a function, or another module that mutates an exported object this file reads, is
not seen. Mutation through an alias the rule did not follow (a value stored and changed through
a reference it was handed in another file) is not seen either.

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
| `bothSecret` | `boolean` | `false` | Also report a secret compared with another secret (a computed digest against a stored one, two configured sources). The double-HMAC pattern stays silent: both sides minted by `createHmac` in the same function under the same key, proven server-fixed (literals, globals and `const` bindings only; no parameter, import or request read). |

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
