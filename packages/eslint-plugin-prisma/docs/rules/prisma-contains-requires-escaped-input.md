# `noctcore-prisma/prisma-contains-requires-escaped-input`

> A `contains`, `startsWith` or `endsWith` value is a LIKE pattern: pass user input through your
> escaper.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · ⚙️ Needs options (see Options) · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Prisma compiles `contains`, `startsWith` and `endsWith` to a LIKE (ILIKE with
`mode: 'insensitive'`) and passes the value through unchanged, so the value is a pattern, not text.
A user who searches for `_` matches every row, `%` does the same, and `50%_a\b` reaches the database
as a pattern of its own. On a search box that is a wrong result set; on a filter that decides what a
caller may see, it is a bypass.

```ts bad options={"escapers":["escapeLike"]}
await prisma.employee.findMany({
  where: { lastName: { contains: search, mode: 'insensitive' } },
  take: 20,
});
```

```ts good options={"escapers":["escapeLike"]}
await prisma.employee.findMany({
  where: { lastName: { contains: escapeLike(search), mode: 'insensitive' } },
  take: 20,
});
```

The escaper is yours to write, since the escape character depends on the database: for PostgreSQL,
`value.replace(/[\\%_]/g, '\\$&')` escapes the backslash first and then the two wildcards.

## What it flags

The value of `contains`, `startsWith` or `endsWith` when it is not:

- a string literal, or a template literal with no expressions;
- a call to one of `escapers`, as a bare function (`escapeLike(q)`) or a method (`this.text.escapeLike(q)`);
- a guard whose arms are each one of those or nothing: `q ? escapeLike(q) : undefined`,
  `q && escapeLike(q)`, `escapeLike(q) || undefined`;
- a `const` bound to one of those, one hop away (`const term = escapeLike(q)`).

So a shorthand `{ contains }` (a bare variable passed straight through), a pattern built around an
escaped value (`escapeLike(q) + '%'`, which re-adds a live wildcard) and a template with an
expression are all reported.

The rule only reads filters it can tie to Prisma:

- the `where` of a model-delegate call (`<client>.<model>.<method>(...)`, any method), and the nested
  `where` of a relation under its `include` or `select`;
- an object or array whose type annotation names a Prisma where input: `const where:
  Prisma.UserWhereInput = ...`, `... satisfies Prisma.UserWhereInput`, or the return value of a
  function declared to return one. The type must be Prisma's: qualified by the `Prisma` namespace
  (also `P.Prisma.UserWhereInput` after `import * as P` from one of `whereTypeModules`), or imported by that name from one of `whereTypeModules` (default `@prisma/client`). A
  `UserWhereInput` from GraphQL codegen is not one.

Inside those it follows nested objects and arrays (relation filters, `AND`, `OR`, `NOT`), spreads,
both arms of a conditional, and one hop of binding resolution: a binding's initializer, the objects
pushed onto it (`and.push({ ... })`), and the objects assigned to its properties
(`where.name = { contains: q }`). It also reads what an inline callback passed to `map` or
`flatMap` returns, so `OR: fields.map((f) => ({ [f]: { contains: q } }))` is checked.

```ts bad reports=2 options={"escapers":["escapeLike"]}
function userSearchWhere(search: string): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [];
  for (const word of search.split(' ')) {
    and.push({ displayName: { contains: word } });
  }
  return { AND: and, lastName: { startsWith: search } };
}
```

```ts good options={"escapers":["escapeLike"]}
function userSearchWhere(search: string): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [];
  for (const word of search.split(' ')) {
    and.push({ displayName: { contains: escapeLike(word) } });
  }
  return { AND: and, lastName: { startsWith: escapeLike(search) } };
}
```

With no `escapers` configured, every non-literal value is reported with a message that asks you to
name one.

## What it does not flag

- **A `contains` key on an object it cannot tie to Prisma**: a search-engine query, a chart config,
  an untyped object that is never passed to a delegate call.
- **`data`**: a JSON payload with a `contains` key is not a filter.
- **A column named `contains`**, filtered with an object (`{ contains: { equals: true } }`).
- **Literals**, which carry no user input.

Blind spots, from reading the call site without type information:

- a filter built in one function and passed to a delegate call in another, when neither the
  variable nor the function's return type names a where input;
- a value escaped two or more hops away, or held in a `let`. Pass it through the escaper where it is
  used, or add the function that escapes it to `escapers`;
- a guard arm that is itself a variable (`prefix ?? null`) is not resolved, and is reported;
- a filter list built by a callback that is not inline (`words.map(toFilter)`), by `reduce`, or by
  a loop that assigns into an index (`filters[i] = ...`);
- an unqualified where type imported under another name (`import { UserWhereInput as W }`) or
  re-exported through a module not in `whereTypeModules`;
- an escaper that does not actually escape. The rule trusts the names it is given.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `escapers` | `string[]` | `[]` | Functions that escape `%`, `_` and `\` for a LIKE pattern. With none, every non-literal value is reported. |
| `whereTypeModules` | `string[]` | `['@prisma/client']` | Modules whose unqualified `*WhereInput` types count as Prisma where inputs, e.g. a client generated to a custom path. `Prisma.*WhereInput` counts from anywhere. Setting it replaces the default. |
| `receiverPattern` | `string` (regex source) | `'prisma'` | A name in the client chain matching this (case-insensitive) makes it a Prisma client. |
| `clientProperties` | `string[]` | `[]` | Extra property names that expose a Prisma client, e.g. `['client']`. |
| `txRootNames` | `string[]` | `['tx']` | Root identifiers that are a transaction client. |

```js
'noctcore-prisma/prisma-contains-requires-escaped-input': ['error', {
  escapers: ['escapeLike'],
  clientProperties: ['client'],
}],
```

## When not to use it

If no Prisma text filter in your code ever takes user input (all `contains` values are literals or
come from a closed set), the rule has nothing to find. It costs little to keep on.
