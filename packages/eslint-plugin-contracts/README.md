# @noctcore/eslint-plugin-contracts

Rules for shared **contract** conventions: zod schema naming, wire-message discriminants, error
stringification, direct `process.env` access and money precision, where drift between producer and
consumer breaks at runtime.

**Docs:** [noctcore.github.io/eslint-plugins/packages/contracts](https://noctcore.github.io/eslint-plugins/packages/contracts/)

Not a good fit for a codebase that does not use zod, or whose error handling is intentionally
untyped.

## Requirements

- ESLint 9 or 10, flat config (`eslint.config.js`) only.
- `configs.recommended` registers the plugin and sets rule severities, nothing else. It sets no
  `files` and no parser, so it applies to whatever files the rest of your config lints. To lint
  TypeScript, add a `files` pattern and `@typescript-eslint/parser`, as in the quick start.

## Install

```sh
bun add -D @noctcore/eslint-plugin-contracts @typescript-eslint/parser   # or npm i -D / pnpm add -D
```

## Quick start

```js
// eslint.config.js
import tsParser from '@typescript-eslint/parser';
import contracts from '@noctcore/eslint-plugin-contracts';

export default [
  {
    ...contracts.configs.recommended,
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
  },
  // Optional: tune a preset rule's options.
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'noctcore-contracts/no-direct-process-env': ['error', { configModule: '@acme/config' }],
    },
  },
];
```

## Strict preset

`configs.strict` is `recommended` plus the house rules: `money-must-be-decimal`, `require-error-cause`,
`schema-enum-field-consistency`, `wire-message-naming`, `zod-schema-naming`. A house rule holds in a codebase that follows the same
convention and reports widely in one that does not, so it is one spread away instead of on by default.

`zod-schema-naming` wants PascalCase `FooSchema` where many codebases write `fooSchema`, and
`wire-message-naming` derives a message's `type` literal from its const name. `money-must-be-decimal`
fits a project that keeps money in a Decimal type: one file cannot tell an amount in whole cents from
a decimal amount. `require-error-cause` fits a project where every error thrown in a `catch` carries
the caught one, also when it restates a failure it has recognised. `schema-enum-field-consistency`
matches fields by name, so it fits a project where one name means one thing across a module's schemas.

```js
// eslint.config.js
export default [
  {
    ...contracts.configs.strict,
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
  },
];
```

**Upgrading to 1.0:** `recommended` no longer turns on `wire-message-naming`, `zod-schema-naming`. To keep the 0.x behaviour, spread
`configs.strict` where you spread `configs.recommended`, or enable the rules you want one by one.

## Opt-in rules

Eleven rules are not on in `recommended`: `require-registered-keys`, `env-var-schema-parity`,
`translation-key-exists`, `route-handler-order` and `describe-auth-matches-middleware` do nothing
until their `sinks` / `schema` / `catalogs` / `groups` / `map` options are set, `restrict-throw-to-taxonomy` reports every framework
exception and built-in until `allow` names your error classes, `require-schema-parse-at-boundary` is a
conservative syntactic slice of a type-aware concern, `route-params-validated` recognises routers and param validators by name, `zod-field-describe` is a documentation convention that reports every
undescribed field of the schemas it is scoped to, and `require-explicit-locale` and
`no-checksum-weights-outside-module` are new and would add errors to a project that formats without a
locale or keeps a checksum vector in several files.

```js
// eslint.config.js
export default [
  // ...the quick start's entries, then:
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    rules: {
      'noctcore-contracts/require-registered-keys': ['error', {
        sinks: [{ callee: 'localStorage.getItem', argIndex: 0 }],
      }],
      'noctcore-contracts/env-var-schema-parity': ['error', { schema: '.env.example' }],
      'noctcore-contracts/translation-key-exists': ['error', {
        catalogs: [{ file: 'locales/en/common.json', namespace: 'common' }],
      }],
      'noctcore-contracts/restrict-throw-to-taxonomy': ['error', {
        allow: ['AppError', 'ValidationError', 'TypeError'],
      }],
      'noctcore-contracts/route-handler-order': ['error', {
        groups: [
          { name: 'docs', callees: ['describe'] },
          { name: 'auth', callees: ['signedInOnly'] },
          { name: 'validate', callees: ['body'] },
        ],
      }],
      'noctcore-contracts/describe-auth-matches-middleware': ['error', {
        map: { session: ['requireSession'], apiKey: ['requireApiKey'], public: [] },
      }],
      'noctcore-contracts/route-params-validated': 'error',
      'noctcore-contracts/require-explicit-locale': 'error',
      'noctcore-contracts/no-checksum-weights-outside-module': ['error', {
        allowIn: ['**/validators.ts', '**/*.test.ts'],
      }],
      'noctcore-contracts/require-schema-parse-at-boundary': 'error',
    },
  },
  {
    files: ['**/*.schemas.ts'],
    languageOptions: { parser: tsParser },
    rules: {
      'noctcore-contracts/zod-field-describe': 'error',
    },
  },
];
```

## Rules

<!-- begin generated rules -->
<!-- Generated by `bun run docs:readmes` from each rule's meta. Do not edit by hand. -->

✅ on in `recommended` (error) · ☑️ on in `strict` only (error) · 🔘 opt-in: in neither preset, enable it yourself · ⚙️ needs options · 🔧 `--fix` · 💡 suggestions · 💭 needs type info · ❌ deprecated

| Rule | Description | Preset | ⚙️ | 🔧 | 💡 | 💭 |
| --- | --- | :-: | :-: | :-: | :-: | :-: |
| [`describe-auth-matches-middleware`](https://noctcore.github.io/eslint-plugins/rules/contracts/describe-auth-matches-middleware/) | Require the auth kind a route docs call declares to match the middleware in the same route chain, using a configured map from kind to middleware names. | 🔘 | ⚙️ |  |  |  |
| [`env-var-schema-parity`](https://noctcore.github.io/eslint-plugins/rules/contracts/env-var-schema-parity/) | Require every `process.env.FOO` / `import.meta.env.FOO` key to be declared in a schema file (`.env.example` or a zod-env module), so config access and config declaration cannot drift apart. | 🔘 | ⚙️ |  |  |  |
| [`fetch-must-check-ok`](https://noctcore.github.io/eslint-plugins/rules/contracts/fetch-must-check-ok/) | Require a fetch response to be checked with `.ok` or a status comparison before `.json()` parses its body. | ✅ |  |  |  |  |
| [`money-must-be-decimal`](https://noctcore.github.io/eslint-plugins/rules/contracts/money-must-be-decimal/) | Disallow monetary values typed as the JS primitive `number`. Money-named fields explicitly typed `: number` lose precision to float rounding; use a Decimal money type instead. | ☑️ |  |  |  |  |
| [`no-checksum-weights-outside-module`](https://noctcore.github.io/eslint-plugins/rules/contracts/no-checksum-weights-outside-module/) | Report an array literal equal to an identifier checksum weight vector (PESEL, NIP, REGON by default) outside the module that owns the validators. | 🔘 |  |  |  |  |
| [`no-direct-process-env`](https://noctcore.github.io/eslint-plugins/rules/contracts/no-direct-process-env/) | Disallow direct `process.env` access. Force every consumer through a typed, validated config accessor so a missing variable fails at boot, not at use. | ✅ |  |  |  |  |
| [`no-error-stringify`](https://noctcore.github.io/eslint-plugins/rules/contracts/no-error-stringify/) | Disallow stringifying an error with bare `${error}` interpolation, `error.toString()`, or `error + ""`. These give "Error: &lt;message&gt;" or "[object Object]". Use `error instanceof Error ? error.message : String(error)` instead. | ✅ |  |  | 💡 |  |
| [`require-error-cause`](https://noctcore.github.io/eslint-plugins/rules/contracts/require-error-cause/) | Require re-thrown errors inside a `catch` to forward the caught error as `{ cause }`. A `throw new SomeError(...)` that omits the cause severs the chain to the original failure. | ☑️ |  | 🔧 | 💡 |  |
| [`require-explicit-locale`](https://noctcore.github.io/eslint-plugins/rules/contracts/require-explicit-locale/) | Require a locale argument on `toLocale*String`, `Intl` constructors and `localeCompare`, so formatting and sorting do not follow the runtime default. | 🔘 |  |  |  |  |
| [`require-registered-keys`](https://noctcore.github.io/eslint-plugins/rules/contracts/require-registered-keys/) | Require the key/name argument of configured sink APIs (storage, event channels, cache keys) to be an imported constant from a registry module, not a raw string literal. | 🔘 | ⚙️ |  |  |  |
| [`require-schema-parse-at-boundary`](https://noctcore.github.io/eslint-plugins/rules/contracts/require-schema-parse-at-boundary/) | Disallow asserting external boundary data with `as T` instead of parsing it at runtime. Flags casts of `JSON.parse`, `res.json()`, web storage, URL search params, message-event data and LLM tool input, directly or through a `const`; use a zod/valibot parse. | 🔘 |  |  |  |  |
| [`restrict-throw-to-taxonomy`](https://noctcore.github.io/eslint-plugins/rules/contracts/restrict-throw-to-taxonomy/) | Restrict `throw` to an approved error taxonomy. Flags throwing a non-allowlisted error class and throwing a non-Error value (string, object, number, ...). | 🔘 | ⚙️ |  |  |  |
| [`route-handler-order`](https://noctcore.github.io/eslint-plugins/rules/contracts/route-handler-order/) | Require the middleware arguments of a route method call to follow a configured group order (for example docs, auth, validation), with the handler last. | 🔘 | ⚙️ |  |  |  |
| [`route-params-validated`](https://noctcore.github.io/eslint-plugins/rules/contracts/route-params-validated/) | Require a route whose path declares `:name` parameters to carry a param validator in its handler chain. | 🔘 |  |  |  |  |
| [`schema-enum-field-consistency`](https://noctcore.github.io/eslint-plugins/rules/contracts/schema-enum-field-consistency/) | Disallow a zod field that is an enum in one object schema of a module from being `z.string()` in another, which widens the wire type every consumer then narrows by hand. | ☑️ |  |  |  |  |
| [`translation-key-exists`](https://noctcore.github.io/eslint-plugins/rules/contracts/translation-key-exists/) | Require every static i18next / react-i18next translation key (`t(...)`, `i18n.t(...)`, `<Trans i18nKey>`) to exist in the catalog of the namespace in scope. | 🔘 | ⚙️ |  |  |  |
| [`wire-message-naming`](https://noctcore.github.io/eslint-plugins/rules/contracts/wire-message-naming/) | A message-schema const ending in a role suffix (default Event/Command/Query) whose zod object declares `type: z.literal(...)` must set that literal to kebab-case(const name minus its role suffix). | ☑️ |  | 🔧 |  |  |
| [`zod-field-describe`](https://noctcore.github.io/eslint-plugins/rules/contracts/zod-field-describe/) | Require every property of a zod object schema to carry a non-empty `.describe()` or `.meta({ description })`, so generated JSON Schema, tool definitions and API docs have text for each field. | 🔘 |  |  |  |  |
| [`zod-schema-naming`](https://noctcore.github.io/eslint-plugins/rules/contracts/zod-schema-naming/) | Every exported zod schema is a PascalCase const suffixed `Schema`, paired with a same-named inferred type (`export type Foo = z.infer<typeof FooSchema>`). | ☑️ |  |  |  |  |
<!-- end generated rules -->

## Severity policy

Every rule is `error` or `off`, never `warn`: a warning is a rule nobody obeys. See the
[severity policy](https://noctcore.github.io/eslint-plugins/getting-started/#severity-policy).
