# `noctcore-contracts/schema-enum-field-consistency`

> A field that is an enum in one zod object schema must not be `z.string()` in another schema of the
> same module.

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

This rule is in `strict`, not `recommended`: it matches fields by name alone, so the `status` or `type`
of two unrelated objects in one module read as the same field.

## Why

When schemas double as wire types (tRPC procedures, a shared contract package), the output schema is
the type the client imports. If a field is an enum on the inputs but `z.string()` on the output, the
widened type leaks `string` to every consumer, which then narrows or casts by hand. Each schema is
correct on its own, so neither the compiler nor review catches it.

## What it flags

Per file, purely syntactic, no type information. The rule collects every property of every
`z.object` / `z.strictObject` / `z.looseObject` and every `.extend` / `.safeExtend` shape, unwraps
`.optional()`, `.nullable()`, `.nullish()`, `.default()`, `.prefault()`, `.catch()`, `.describe()`,
`.meta()` and `.readonly()`, and classifies each value:

- **enum**: `z.enum(...)`, `z.nativeEnum(...)`, a `z.union` of only `z.literal`s, a multi-value
  `z.literal([...])`, `.extract()` / `.exclude()` of an enum, or an identifier whose same-file
  declaration is one of those (or an import matching `enumIdentifierPattern`)
- **string**: a chain rooted at `z.string()` with no `.pipe()` or `.transform()`
- anything else is ignored, including `z.union([z.string(), z.null()])`

Every **string** occurrence of a key that is **enum** elsewhere in the file is reported. No autofix:
the right fix may be a data migration (the stored column was free text), not a schema edit.

```ts bad reports=1
// the output widens what both inputs narrow
export const statusSchema = z.enum(['OPEN', 'CLOSED']);

export const ticketCreateInput = z.object({ status: statusSchema.default('OPEN') });
export const ticketUpdateInput = z.object({ status: statusSchema.optional() });
export const ticketOutput = z.object({
  id: z.string(),
  status: z.string().nullable(),
});
```

```ts good
// the output reuses the enum
export const statusSchema = z.enum(['OPEN', 'CLOSED']);

export const ticketCreateInput = z.object({ status: statusSchema.default('OPEN') });
export const ticketUpdateInput = z.object({ status: statusSchema.optional() });
export const ticketOutput = z.object({
  id: z.string(),
  status: statusSchema.nullable(),
});
```

## What it does not flag

- `z.union([z.string(), z.null()])` and any `z.string()` chain with `.pipe()` or `.transform()`:
  neither is a plain string.
- A single `z.literal('X')`: a constant, not an enum.
- An imported identifier, unless its name matches `enumIdentifierPattern` (see Options).
- An enum in another file: the scope is one module.
- Two enums with different value lists, unless `compareEnumValues` is on.
- Keys in `ignoreFields`, computed keys, and schemas built from a namespace not listed in
  `zodIdentifiers`.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `zodIdentifiers` | `string[]` | `['z']` | Names zod is imported under. |
| `ignoreFields` | `string[]` | `[]` | Keys that genuinely mean different things in two schemas. |
| `enumIdentifierPattern` | `string` (regex source) | unset | An imported identifier counts as an enum only when its name matches. |
| `compareEnumValues` | `boolean` | `false` | Also report a key whose `z.enum` value lists differ between two schemas of the file. |

Imported identifiers are **not** assumed to be enums by default, so `email: emailSchema` (a string
schema from another module) is not flagged against `email: z.string()`. If your project names its
enum schemas consistently, opt them in:

```js
'noctcore-contracts/schema-enum-field-consistency': ['error', {
  zodIdentifiers: ['z'],
  enumIdentifierPattern: '(Status|Kind|Role)Schema$',
  ignoreFields: ['type'],
}]
```

Scope the rule to your schema modules with the config block's `files` (for example
`files: ['src/schemas/**/*.ts']`); the rule itself assumes no layout.

### Comparing enum values

With `compareEnumValues: true`, a key that is a `z.enum` in two schemas of the file must list the same
values, in any order. Only lists known from the source are compared: an inline array of string
literals, or a same-file `const` array or `const` enum schema that resolves to one. Imported enums,
`z.nativeEnum`, `.extract()` and `.exclude()` results and lists with non-literal elements are skipped.
The first declaration in the file is the reference; each later declaration that differs is reported.

```ts bad options={"compareEnumValues":true} reports=1
const ticketInput = z.object({ status: z.enum(['open', 'closed']) });
const ticketOutput = z.object({ status: z.enum(['open', 'closed', 'archived']) });
```

```ts good options={"compareEnumValues":true}
const statusSchema = z.enum(['open', 'closed', 'archived']);
const ticketInput = z.object({ status: statusSchema });
const ticketOutput = z.object({ status: statusSchema });
```

## When not to use it

If a module intentionally keeps free-text and enum variants of the same key (a legacy import format
beside the validated one), list that key in `ignoreFields` rather than turning the rule off.
