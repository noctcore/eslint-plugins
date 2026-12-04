# `env-example-secrets-refused-in-prod`

> Every secret value the repository commits is refused by the app's own env schema under
> production, and the refusal never prints it.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createEnvExampleSecretsRefusedInProdRule` from `@noctcore/lint-meta-rules/env` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

Import it from the `env` entry point:

```ts
import { createEnvExampleSecretsRefusedInProdRule } from '@noctcore/lint-meta-rules/env';
```

## Why

An `.env.example`, a CI workflow's `env:` block, a test fixture and a secret scanner's allowlist all
hold secret-shaped values in plain text. Each one is public. A deployment that copied one has no
secret at all, and an app that boots on it gives no sign:

```sh
# .env.example (bad: production accepts this value)
SESSION_SECRET=dev-session-secret
```

The fix lives in the env schema, which should refuse every committed value under production (a
denylist of their digests, a strength rule they fail). This rule proves that refusal stays complete:
it feeds every committed value back through the project's own validator, one key at a time over an
otherwise valid production environment, and reports a value that boots.

## What it flags

- A committed value of a secret-named key that the validator accepts merged over `baseline`, with the
  file and line it came from. The finding names the key and the file, **never the value**.
- A refusal whose message contains the committed value (at least `minEchoLength` characters): that
  message reaches stderr and the log pipeline.
- A validator that throws on a value instead of answering.
- A waiver with an empty reason, and a waiver for a key no committed value uses any more.
- A `baseline` the validator itself refuses: no value can be tested on its own, so the rule stops
  there (fails closed) without echoing the validator's message.

Where values come from:

| Source | Reads |
| --- | --- |
| `sources.dotenv` | `KEY=value` lines, read as the `dotenv` package (16.x) parses them: an optional `export `, spaces around `=`, a value in single, double or backtick quotes (anything after the closing quote dropped, `\n` and `\r` expanded inside double quotes), and an unquoted value cut at its first `#` (so `KEY=abc#def` is `abc`) and trimmed. |
| `sources.assignments` | `KEY: value` lines, as a workflow `env:` block or a fixture's env object writes them. A value with `$` or `(` is an expression (`${{ secrets.X }}`, `${VAR}`, a call) and is skipped. |
| `sources.keyRuns` | Every run of exactly 64 hex characters, or a 43 character base64 body and its `=`, anywhere in the file (comments included), each tried in every `keySlots` key. A regex `\b` around one, as a scanner allowlist writes it, does not hide it. |

Each key and value pair is validated once, however many files commit it.

Async: it implements the harness's `runAsync` (`@noctcore/harness` 0.3.0 or newer), so an async
validator works too.

## What it does not flag

- Anything, with no `validate`: the rule is inert until you pass your schema.
- An empty value, a key that does not match `secretKeyPattern`, and a key outside `schemaKeys` when
  that is set (a compose-only password the app never reads).
- A waived key.
- A key assembled at runtime (split across string concatenation, built from bytes), and a longer hex
  run (a 128-hex test vector is not two keys).

## Options

```ts
createEnvExampleSecretsRefusedInProdRule(options?: EnvExampleSecretsRefusedInProdOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` | `'env-example-secrets-refused-in-prod'` | Rule id. |
| `validate` | `(env) => { ok: true } \| { ok: false; message?: string }` (or a promise of one) | none (inert) | Validate one whole environment as a production boot would. |
| `baseline` | `Record<string, string> \| () => Record<string, string>` | `{}` | A production environment the validator accepts; a function is called once per run, so it can mint fresh secrets. |
| `sources` | `{ dotenv?, assignments?, keyRuns? }` (globs) | `{}` (inert) | The committed files to read, by how they write values. |
| `skipDirs` | `string[]` | `node_modules`, `.git`, `dist`, `.turbo`, `coverage` | Path segments skipped. |
| `secretKeyPattern` | `string` | `'SECRET\|KEY\|PASS\|AUTH\|TOKEN'` | Regular expression a key must match to count as a secret. |
| `schemaKeys` | `string[]` | every secret-named key | Only these keys are tried: the keys your schema declares. |
| `keySlots` | `string[]` | `[]` | The keys a `keyRuns` value is tried in (your 32-byte key slots). |
| `waivers` | `Record<string, string>` | `{}` | Key to the reason its committed value may boot production. |
| `minEchoLength` | `number` | `6` | Shortest committed value an echo is reported for. |
| `registryFile` | `string` | `'.'` | Path reported for problems with the options themselves. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

### Worked example: a zod schema

```ts
import { randomBytes } from 'node:crypto';

import { createEnvExampleSecretsRefusedInProdRule } from '@noctcore/lint-meta-rules/env';

import { envSchema } from '../apps/api/src/config/env';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

createEnvExampleSecretsRefusedInProdRule({
  validate: (env) => {
    const result = envSchema.safeParse(env);
    return result.success ? { ok: true } : { ok: false, message: result.error.message };
  },
  baseline: () => ({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://app:app@db:5432/app',
    SESSION_SECRET: hex(32),
    ENCRYPTION_KEY: hex(32),
  }),
  sources: {
    dotenv: ['.env.example', '.env.*.example'],
    assignments: ['.github/workflows/*.yml', 'apps/api/test/setup-env.ts'],
    keyRuns: ['.gitleaks.toml', 'apps/api/src/**/*.spec.ts'],
  },
  schemaKeys: Object.keys(envSchema.shape),
  keySlots: ['SESSION_SECRET', 'ENCRYPTION_KEY'],
  waivers: { OAUTH_ALLOW_SIGNUP: 'a boolean switch whose name contains AUTH, not a secret' },
});
```

The validator is your code, imported by your lint-meta registry; the rule never loads a project file
by a hardcoded path.

## When not to use it

A project that commits no secret-shaped value anywhere (no env example with sample values, no
fixture keys), or whose production config comes only from a secret manager with no local schema to
call, has nothing for the rule to feed through.
