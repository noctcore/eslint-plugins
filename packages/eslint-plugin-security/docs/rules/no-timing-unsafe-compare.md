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
`createHmac` calls in the same function, under a key the code proves is one value the caller did
not choose. That is the same `const` binding, resolved through scope (usually a key drawn for
this comparison, `const key = randomBytes(32)`), or the same expression over bindings that are
never reassigned (`config.macKey`). The attacker cannot choose the bytes being compared, which is
the point of the pattern. These do not get the pass, and are reported:

- an HMAC against a stored digest, or two minted in different functions;
- two HMACs under different keys, including a shadowing `const key` in an inner block and a
  `let key` reassigned between the two calls;
- a key minted inline on each side (`createHmac('sha256', randomBytes(32))` twice: two keys);
- a key read from the request (`req.body.key`, `headers.x`, `ctx.request.query.k`, a handler's
  request parameter), directly or through a `const`: the caller would choose it.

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
| `bothSecret` | `boolean` | `false` | Also report a secret compared with another secret (a computed digest against a stored one, two configured sources). The double-HMAC pattern stays silent: both sides minted by `createHmac` in the same function under one key the code proves is the same value and not read from the request. |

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
