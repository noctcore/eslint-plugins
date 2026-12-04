# `noctcore-security/no-insecure-random-in-security-context`

> `Math.random()` must not mint a token, key, secret, nonce, password, salt or OTP; use `crypto.randomBytes`, `randomInt`, `randomUUID` or `getRandomValues`.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

`Math.random()` is a fast generator with a small internal state. In V8 a handful of outputs is
enough to recover that state, and from it every value before and after. A password-reset token, a
one-time code or a salt drawn from it can be predicted by anyone who has seen a few others, for
example their own reset links.

```ts bad
export function createResetToken(): string {
  return Math.random().toString(36).slice(2);
}
```

```ts good
import { randomBytes } from 'node:crypto';

export function createResetToken(): string {
  return randomBytes(32).toString('base64url');
}
```

## What it flags

A `Math.random()` call whose context is named like a secret. Calls through a `const` alias
(`const r = Math.random; r()`), destructured from `Math` (`const { random } = Math`) or read off
the global object (`globalThis.Math.random()`) count too. The rule reads names word by word,
so `resetToken`, `API_KEY` and `token.service.ts` match `token` and `key`, and a plural matches
too (`sessionTokens`). It looks, in this order, at:

- the binding the value lands in, up to its statement: a `const`, an assignment target, an object
  or class property;
- every function around the call: a declaration, the binding or property a function expression
  is stored in, a method;
- the file's own name.

```ts bad reports=2
export const invite = { nonce: Math.floor(Math.random() * 1e9) };

export class OtpService {
  makeCode(): number {
    // `otpCode` names the value: `otp` is one of its words
    const otpCode = Math.floor(Math.random() * 1e6);
    return otpCode;
  }
}
```

```ts good
import { randomInt } from 'node:crypto';

export const invite = { nonce: randomInt(1e9) };

export class OtpService {
  makeCode(): number {
    const otpCode = randomInt(1e6);
    return otpCode;
  }
}
```

## What it does not flag

- **Names that only contain the letters**: `monkey`, `keyboard`, `turkey`, `tokenizer`,
  `passwordless`. A word has to be the whole word (or its plural).
- **`Math.random()` with no secret-looking name around it**: jitter, shuffles, sampling, UI.
- **A value passed on.** The binding search stops at the statement, so `const n = Math.random();`
  followed by `token = f(n)` is judged by `n` and the function around it, not by `token`.
- **Other generators**: `random()`, `rng.random()`, `crypto.*`.
- **Files in `allowIn`**: seed scripts, fixtures and demos.

```ts good
export function backoff(attempt: number): number {
  const jitter = Math.random() * 100;
  return 2 ** attempt * 100 + jitter;
}
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `names` | `string[]` | `["token","secret","key","nonce","password","salt","otp"]` | Words that mark a security context, matched against whole words of binding, function and file names, with an optional plural `s`. A camelCase entry (`inviteCode`) matches its words in a row. Replaces the defaults. |
| `allowIn` | `string[]` | `[]` | Globs of files the rule skips: seed scripts, fixtures, demos. |

```js
'noctcore-security/no-insecure-random-in-security-context': ['error', {
  names: ['token', 'secret', 'key', 'nonce', 'password', 'salt', 'otp', 'inviteCode'],
  allowIn: ['**/fixtures/**', 'scripts/seed.ts'],
}]
```

```ts bad options={"names":["inviteCode"]}
export const inviteCode = Math.floor(Math.random() * 1e6);
```

```ts good options={"names":["inviteCode"]}
import { randomInt } from 'node:crypto';

export const inviteCode = randomInt(1e6);
```

## When not to use it

The rule judges by names, which is why it is opt-in. Leave it off, or drop `key` from `names`,
in UI code where `key` usually means a list key or a cache key rather than a secret.

## Related

- [`no-timing-unsafe-compare`](./no-timing-unsafe-compare.md) covers how a token is checked once
  it is minted.
