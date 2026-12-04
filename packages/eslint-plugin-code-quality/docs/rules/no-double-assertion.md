# `noctcore-code-quality/no-double-assertion`

> `x as unknown as T` switches type checking off for that value; narrow or fix the type instead.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

TypeScript rejects `value as T` when `value` and `T` do not overlap. `value as unknown as T` goes
around that check: `unknown` accepts anything, and `T` then accepts `unknown`. The compiler is told
the shape is right when nothing proved it, so a renamed field or a changed API response keeps
compiling and fails at runtime, far from the cast. `typescript-eslint` has no rule for this chain.

```ts bad filename=src/client.ts
export const client = createClient() as unknown as DatabaseClient;
```

```ts good filename=src/client.ts
function isDatabaseClient(value: unknown): value is DatabaseClient {
  return typeof value === 'object' && value !== null && 'query' in value;
}

const created = createClient();
if (!isDatabaseClient(created)) {
  throw new Error('createClient returned something that is not a database client');
}
export const client = created;
```

## What it flags

An assertion whose operand is itself an assertion to `unknown`, `any` or `never`, in either
spelling, and whose own target is a real type. A `!` or a `satisfies` between the two hops does not
hide it (`(v as unknown)! as T`). It is reported once, on the outer assertion, with that target in
the message.

```ts bad filename=src/convert.ts reports=3
const a = value as unknown as Invoice;
const b = value as any as Invoice;
const c = (value as unknown) as Invoice;
```

```ts bad filename=src/convert.ts reports=1
const a = <Invoice>(<unknown>value);
```

```ts good filename=src/convert.ts
const a = parseInvoice(value);
```

## What it does not flag

- A single assertion, `as unknown` on its own, or a hop through a concrete type
  (`value as Base as Derived`): the compiler checks each step.
- A chain whose outer target is itself `unknown`, `any` or `never`: it hides nothing.
- Files matching `allowIn`. By default that is test code: `*.test.*` and `*.spec.*` files,
  `__tests__`, `__mocks__`, `test`, `tests` and `testing` folders, `*.stories.*`, `*.setup.*` and
  `vitest.setup.*` / `jest.setup.*`.
- An object literal that holds a mock-function call (`jest.fn()` / `vi.fn()` by default, or a name
  listed in `mockFactories`, directly or through a variable bound to one) cast through `unknown`.
  That shape belongs to [`typed-mock-over-double-cast`](./typed-mock-over-double-cast.md), which
  finds it with the same detector, so a node is never reported by both rules, in any file and
  whatever `allowIn` says, as long as both rules use the same `mockFactories`. Set `mockFactories: []` to have this rule report those casts instead.

```ts prose reason="the default allowIn exempts test files, so this is silent only under the default options"
const client = { query: () => [] } as unknown as DatabaseClient;
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | test code: `**/*.{spec,test}.*`, `**/__tests__/**`, `**/__mocks__/**`, `**/{test,tests,testing}/**`, `**/*.stories.*`, `**/*.setup.*`, `**/{vitest,jest}.setup.*` | Files the rule skips, matched against the absolute path and the paths relative to the working directory and workspace root. Setting it replaces the defaults, so list the test globs again to keep them. |
| `mockFactories` | `string[]` | `["jest.fn", "vi.fn"]` | Callees that create a mock function. A double-cast object literal holding one is left to `typed-mock-over-double-cast`; an empty list reports those casts here. |

```js
'noctcore-code-quality/no-double-assertion': ['error', {
  // The database wrapper legitimately casts a generated client; keep test files exempt too.
  allowIn: ['**/database/**', '**/*.{spec,test}.{ts,tsx}', '**/__tests__/**'],
}]
```

```ts bad filename=src/database/client.ts
export const client = createClient() as unknown as DatabaseClient;
```

```ts good filename=src/database/client.ts reconfigured options={"allowIn":["**/database/**"]}
export const client = createClient() as unknown as DatabaseClient;
```

**In `recommended`:** no. A double assertion is sometimes the honest escape hatch (a generated
client, a typed wrapper around an untyped library), so a project lists where it accepts one and
shrinks that list over time.

## When not to use it

In a codebase that casts through `unknown` as a matter of course and has no plan to narrow the
types, where the first run would report hundreds of lines and the list in `allowIn` would be the
whole codebase.

## Related

- [`typed-mock-over-double-cast`](./typed-mock-over-double-cast.md): the counterpart for an object of
  `jest.fn()` / `vi.fn()` mocks cast through `unknown`. This rule skips exactly that shape, with the
  same detector and the same `mockFactories` default, so the two never report one node. If you
  change `mockFactories` on one rule, change it on the other.
