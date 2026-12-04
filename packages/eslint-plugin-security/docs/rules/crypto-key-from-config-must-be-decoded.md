# `noctcore-security/crypto-key-from-config-must-be-decoded`

> A `createHmac` / `createCipheriv` / `createDecipheriv` key must be decoded or derived, not the raw string read from config or `process.env`.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A key kept in config or the environment is text: usually base64 or hex that encodes the real key
bytes. Hand that text straight to `createHmac` and Node uses its UTF-8 bytes as the key. Nothing
fails. The MAC still verifies, but it is keyed with a different value than the one your key loader
would produce, it skips the loader's decoding and length checks, and when the value is the master
encryption key, one secret now protects two purposes. For a cipher the same mistake gives a key of
the wrong length or strength.

```ts bad
import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

export class SealResolver {
  constructor(private readonly configService: ConfigService) {}

  resolve(firmId: string): string {
    const master = this.configService.getOrThrow<string>('ENCRYPTION_KEY');
    return createHmac('sha256', master).update(`delivery:${firmId}`, 'utf8').digest('hex');
  }
}
```

Decode the value the way the rest of the code does, and derive a subkey bound to this purpose
instead of reusing the master key:

```ts good
import { createHmac, hkdfSync } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

export class SealResolver {
  constructor(private readonly configService: ConfigService) {}

  resolve(firmId: string): string {
    const master = Buffer.from(this.configService.getOrThrow<string>('ENCRYPTION_KEY'), 'base64');
    const subkey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'delivery', 32));
    return createHmac('sha256', subkey).update(`delivery:${firmId}`, 'utf8').digest('hex');
  }
}
```

## What it flags

The key argument (the second) of `createHmac`, `createCipheriv` and `createDecipheriv`, bare or as
a member (`crypto.createHmac`), when it is a raw config read:

- a call to a config getter: `configService.get(...)`, `configService.getOrThrow(...)`,
  `this.config.get(...)` and `this.config.getOrThrow(...)` by default (a longer path ending in an
  entry matches, so `this.configService.get(...)` counts);
- a `process.env` read: `process.env.KEY`, `process.env['KEY']`, `process.env?.KEY`, or a read
  through a `const` that holds `process.env` (`const vars = process.env; vars.KEY`);
- either of those through one `const` binding, or destructured from `process.env` or a getter's
  result (`const { KEY } = process.env`, `const { KEY: k } = process.env`,
  `const { macKey } = this.configService.getOrThrow('crypto')`);
- and through wrappers that keep the text: `as` and `!`, `??` and `||`, `String(x)`, `x.trim()`,
  `x.toString()`, `new TextEncoder().encode(x)`, and `Buffer.from(x)` with no encoding or a text
  one (`'utf8'`, `'latin1'`, ...).

```ts bad
import { createCipheriv, createHmac } from 'node:crypto';

export const signer = createHmac('sha256', process.env.WEBHOOK_SECRET!);

export function encrypt(iv: Buffer) {
  // Buffer.from without an encoding is still the text's own bytes
  return createCipheriv('aes-256-gcm', Buffer.from(process.env.DATA_KEY ?? ''), iv);
}
```

```ts good
import { createCipheriv, createHmac } from 'node:crypto';

export const signer = createHmac('sha256', Buffer.from(process.env.WEBHOOK_SECRET!, 'base64'));

export function encrypt(iv: Buffer) {
  return createCipheriv('aes-256-gcm', Buffer.from(process.env.DATA_KEY ?? '', 'hex'), iv);
}
```

## What it does not flag

- **Decoded keys**: `Buffer.from(x, 'base64')`, `'base64url'` or `'hex'`.
- **Derived keys**: `hkdfSync`, `scryptSync`, `pbkdf2Sync` and their callback forms.
- **Any other call around the read**, such as a project decoder (`parseSecretKey(...)`) or a
  key service (`this.encryption.deriveKey('purpose')`). A function that takes the configured text
  and returns a key is a decoder or a derivation, and the rule does not guess otherwise, so there
  is no list of decoders to configure.
- **Keys from elsewhere**: a parameter, a field (`this.macKey`), `randomBytes(32)`, a `let`.
- **Other arguments**: the algorithm and the IV may come from config.

```ts good
import { createHmac } from 'node:crypto';
import { parseSecretKey } from './keys';

export function mac(body: string): string {
  return createHmac('sha256', parseSecretKey(process.env.WEBHOOK_SECRET!)).update(body).digest('hex');
}
```

### A bare `config.get` is not a getter by default

The defaults do not include a bare `config.get(...)`, because a parameter or `Map` called
`config` is common and its values are not configuration. If your project reads config through a
module-level `config` object (node-config, convict), add `config.get` to `configGetters`.

### Blind spot: reads from another file

A key read from config in one module and passed to `createHmac` in another is not followed. The
rule sees the read only in the call's own expression or one `const` binding away.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `configGetters` | `string[]` | `["configService.get","configService.getOrThrow","this.config.get","this.config.getOrThrow"]` | Config getters whose result is a raw configured string, as callee paths without the call. A longer path ending in an entry matches it (`this.configService.get` matches `configService.get`). Replaces the defaults. `process.env` reads are always raw. |

```js
'noctcore-security/crypto-key-from-config-must-be-decoded': ['error', {
  configGetters: ['configService.getOrThrow', 'env.secret'],
}]
```

```ts bad options={"configGetters":["env.secret"]}
import { createHmac } from 'node:crypto';

export function sign(env: { secret(name: string): string }, body: string): string {
  return createHmac('sha256', env.secret('MAC_KEY')).update(body).digest('hex');
}
```

```ts good options={"configGetters":["env.secret"]}
import { createHmac } from 'node:crypto';

export function sign(env: { secret(name: string): string }, body: string): string {
  return createHmac('sha256', Buffer.from(env.secret('MAC_KEY'), 'base64')).update(body).digest('hex');
}
```

## When not to use it

Leave it off if your keys really are plain passphrases that each call site is meant to use as
text, or if every key passes through a module this rule cannot see into anyway. It is opt-in.

## Related

- [`no-timing-unsafe-compare`](./no-timing-unsafe-compare.md) checks how the MAC is compared once
  it is computed.
