# `noctcore-observability/no-sensitive-fields-in-logs`

> A name-heuristic guard against writing credentials and secrets into log sinks. Opt-in.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

It is opt-in because it judges by names, and on open-source projects too many of its reports were on
names such as `tokenKey` that held a record id and not a credential. Turn it on with:

```js
'noctcore-observability/no-sensitive-fields-in-logs': 'error',
```

## Why

Logs are long-lived, widely readable, and shipped to third-party aggregators. A `password`, `token`,
`secret`, or `authorization` header written into a log line is a credential leak that outlives the
request by months. This rule catches the most common shape — a variable, property, or object key
whose **name** matches a sensitive-field denylist appearing inside a logger call.

It judges by **names** and does not know what a variable holds, so it is a heuristic: a miss puts a
credential in a long-lived log sink, while a false positive costs a rename, a `redact()` call or an
`allowNames` entry.
Tests that log a secret on purpose (to prove a redaction boundary works) should turn the rule off for
those files in config.

## What it flags

Inside a logger call (`<logger>.<method>(...)`), any identifier, member-access property, or object key
whose name matches the denylist:

```ts bad reports=3
// all three flag
logger.info('login', { password });
logger.error('auth failed', { userPassword: pw });
logger.info('session', user.token);
```

```ts good
// log who, not the credential
logger.info('login', { userId });
logger.error('auth failed', { userId, reason: 'bad-credentials' });
logger.info('session', { sessionId: user.sessionId });
```

A call to a redactor is a boundary. The rule does not look inside `redact(...)` or `mask(...)` (set
the list with `redactors`), and an object key whose value is a redactor call is not reported:

```ts good
// the value is redacted, so neither the key nor the argument is reported
logger.info('login', { token: redact(token) });
logger.info('login', { password: mask(user.password) });
```

Matching is **name-segment aware**. A single-word denyName (`token`) matches a camelCase or
snake_case segment (`accessToken`, `access_token`) but **not** a longer word that merely contains it
(`tokenize`, `tokenizer`). A multi-word denyName (`apiKey`) matches the compacted name
(`myApiKey` → contains `apikey`).

An upper-case acronym run is split before its last capital, so `CSRFToken` reads as `csrf`, `token`
and `JWTSecret` as `jwt`, `secret`; `userID` is `user`, `id`. A single-word denyName now reaches
those names:

```ts bad reports=2
logger.info('request', { CSRFToken });
logger.error('boot', { JWTSecret: value });
```

Plural names are not matched by default (`passwords` is its own word). Turn on `matchPlurals` to
match them (see Options).

```ts bad reports=2 options={"matchPlurals":true}
logger.info('batch', { passwords, authTokens });
```

## What it does not flag

A string **literal** is never reported for its text, so a message that mentions a sensitive word is
fine:

```ts good
// a literal, not a value
logger.info('password reset email sent');
```

A key over a fixed value (a literal, or a template with no `${}`) writes only what the source already
says, as in a test that checks a logger censors a field:

```ts good
logger.info({ password: 'not-a-real-password' });
logger.info({ headers: { authorization: 'Bearer test' } });
```

A fixed value that a later spread or `Object.assign` source can write over is only a default, so it
is reported. Put the mask after the spread:

```ts bad reports=2
logger.info({ password: '***', ...user });
logger.info(Object.assign({ password: '' }, user));
```

```ts good
logger.info({ ...user, password: '***' });
```

Only a spread and a call written exactly as `Object.assign(...)` are recognised. A default that another
merge function (`merge({ password: '' }, user)`) or a later computed key writes over is not reported.

This also quiets a real credential that is typed into the log call itself. A computed key
(`{ [token]: 'x' }`), a template with an expression and a nested object are still read.

When only `length`, `size` or a property with a metadata name (below) is read from a value, the value
is not written, so nothing inside it is reported. A computed read (`token['length']`) still is:

```ts good
console.error(`bad key, got ${secret.length} characters`);
logger.debug(`expires at ${session.accessToken.expires_at}`);
```

A property name ending in `in` counts here only after an expiry word (`expiresIn`, `expires_in`), and
one starting with `did` does not count, so that names such as `secret.linkedIn` and
`secret.didPrivateKey` are still reported:

```ts bad reports=2
logger.info(config.secret.linkedIn);
logger.info(config.secret.didPrivateKey);
```

The length of a secret is therefore not reported, although it can say something about the secret.

A method that is called is not such a read, because what it returns can be the value or a part of it.
It is reported whatever the method is named, `token.isExpired()` included:

```ts bad reports=3
logger.debug(`starts with ${token.charAt(0)}`);
logger.debug('first code', secret.charCodeAt(0));
logger.info('expired', token.isExpired());
```

The id of a token or API key record (`tokenId`, `apiKeyId`, `api_key_id`) is not reported. If your
system accepts such an id as the credential, this rule misses it. Other ids are still reported,
because a `secretId` or `cookieId` is often the credential. Listing `tokenId` or `apiKeyId` in
`denyNames` does not bring it back:

```ts good
logger.info('removed token %s', tokenId);
```

```ts bad reports=2
logger.info({ secretId, cookieId });
```

A name ending in `Key` is reported, `tokenKey` included: after `api`, `secret`, `private` or `access`
a key is the credential itself, and a `tokenKey` can be the key that signs tokens. It can also be a
record id or the name of a storage slot. If it is in your code, list it:

```ts good options={"allowNames":["tokenKey"]}
logger.info('token revoked', { tokenKey });
```

`allowNames` takes exact names, so another name ending in `TokenKey` still reports:

```ts bad options={"allowNames":["tokenKey"]}
logger.info('token signed', { signingTokenKey });
```

Also not reported:

- A longer word that merely contains a denyName (`tokenizer`, `tokenize`): matching is by name
  segment, as described above.
- Names that read as a flag, a count or a timestamp about the field rather than the field itself:
  a leading `is`, `has`, `should`, `can`, `did`, `was`, `needs` or `show` segment, or a trailing
  `count`, `length`, `size`, `ttl`, `at`, `in`, `expires`, `expiry`, `consent`, `enabled` or
  `required` segment (`hasPassword`, `tokenCount`, `passwordLength`, `tokenExpiresAt`,
  `cookieConsent`).
- A single-letter prefix is not split (`XToken`, `AToken` stay one segment and do not match `token`),
  and a lone trailing `s` stays with its acronym (`SSNs` is one segment, `ssns`).
- The flag, count and timestamp exemptions read the name split on camelCase and underscores only,
  never inside an acronym run, so an acronym can not make a name exempt: `DIDAccessToken` and
  `ISApiKey` are reported even though `did` and `is` are flag words.
- A plural of a denyName while `matchPlurals` is off (`passwords`, `authTokens`).
- With `matchPlurals` on, a longer word that is not a plural of the denyName (`secretary`,
  `secretaries`, `passwordless`).
- Names listed in `allowNames`.
- Sensitive names outside a logger call (`save({ password })`). A logger call is a name from
  `loggers` with a method from `methods`; the defaults cover `console.log`, Nest's
  `this.logger.log` / `verbose` / `fatal` and pino's `trace` / `fatal`.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `denyNames` | `string[]` | `['password', 'token', 'secret', 'authorization', 'cookie', 'apiKey', 'ssn']` | Field names to treat as sensitive (case-insensitive, segment-aware). The exemptions under "What it does not flag" still apply to them. |
| `redactors` | `string[]` | `['redact', 'mask']` | Called names (`redact(x)`, `utils.redact(x)`) whose arguments are not inspected. |
| `allowNames` | `string[]` | `[]` | Exact names never reported (`csrfToken`). |
| `matchPlurals` | `boolean` | `false` | Also match a plural segment against a single-word denyName (`passwords`, `authTokens`, `addresses`, `policies`). |
| `loggers` | `string[]` | `['console', 'logger', 'log']` | Logger object names to scan. |
| `methods` | `string[]` | `['info', 'warn', 'error', 'debug', 'log', 'trace', 'fatal', 'verbose']` | Method names that make a call on a logger a log call. |

```js
'noctcore-observability/no-sensitive-fields-in-logs': ['error', {
  denyNames: ['password', 'token', 'secret', 'authorization', 'cookie', 'apiKey', 'ssn', 'iban'],
  redactors: ['redact', 'mask', 'scrub'],
}]
```

`matchPlurals` strips a plural ending from a segment and compares the result with the single-word
denyNames: `ies` becomes `y` (`policies` for `policy`), `es` is stripped only after `s`, `x`, `z`,
`ch` or `sh` (`addresses`, `boxes`), and any other plural just loses its `s` (`tokens`), so `secretes`
is not `secret` and `codes` is not `cod`. A segment ending in `ss` is never stripped, so `address`
is not read as the plural of `addres`. It does not handle
irregular plurals (`people`, `indices`), and it does not turn a plural denyName into its singular
(`emails` as a denyName does not match `email`). A multi-word denyName already matches its plural,
because it matches on the compacted name (`apikeys` contains `apikey`).

```js
'noctcore-observability/no-sensitive-fields-in-logs': ['error', { matchPlurals: true }]
```

The same matcher is exported for runtime use, see the package README ("Matching names at runtime").

## When not to use it

If your logging pipeline already redacts sensitive fields centrally (a serializer denylist), this
rule is redundant. Otherwise turn it on at `error` as a second line of defence.
