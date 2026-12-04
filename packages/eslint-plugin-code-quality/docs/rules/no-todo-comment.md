# `noctcore-code-quality/no-todo-comment`

> Ban TODO, FIXME, HACK and XXX comments, or require an owner and an expiry date on them.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A marker comment is a promise with no owner and, usually, no date. Nobody reads it again until the
day it matters, and a reader cannot tell whether the thing it promises is still wanted. Real work
belongs in the tracker; a limit the code has today is stated as a plain fact ("does not retry; a
failed send is reported to the caller").

The rule has two modes. `ban` (the default) reports the markers outright. `owner-and-expiry` keeps
them but demands `TODO(@owner, YYYY-MM-DD)` and reports once the date has passed, for teams that
want a dated promise rather than none.

```ts bad
// TODO: handle the empty case
export function first(items: string[]): string {
  return items[0] as string;
}
```

```ts good
// An empty list is a caller error: the caller checks the length first.
export function first(items: string[]): string {
  return items[0] as string;
}
```

## What it flags

The markers `TODO`, `FIXME`, `HACK` and `XXX` anywhere in a comment, as whole words in capitals,
and the JSDoc `@todo` tag, reported on the marker (every marker on a line is reported). Lowercase
`todo`, `fixme` and `hack` are plain English ("a todo item", "todo-list app") and match only with
`ignoreCase`. A prefix such as `note:` and a trailing comment all count. A comment that talks about
the markers is reported too and should be reworded.

```ts bad reports=3
// FIXME: retry on 503
const timeout = 30; // HACK around the proxy
/**
 * @todo support streams
 */
export function read(): void {}
```

### `owner-and-expiry` mode

Each marker, every one on a line, must be followed by `(@owner, YYYY-MM-DD)` with a real calendar
date, so `// TODO(@a, 2027-01-01) FIXME later` reports the second marker. A marker without it, or with an impossible date such as `2026-02-30`, is reported as malformed. A well-formed one is
reported as expired once the date has passed; the expiry day itself is still valid.

```ts bad options={"mode":"owner-and-expiry","now":"2026-12-04"} reports=3
// TODO: handle the empty case
// TODO(@alice): handle the empty case
// TODO(@alice, 2026-12-03): handle the empty case
```

```ts good options={"mode":"owner-and-expiry","now":"2026-12-04"}
// TODO(@alice, 2027-01-31): drop the shim once the v2 API is the only one
// FIXME(@bob, 2026-12-04): still valid on the day itself
```

## What it does not flag

- The markers inside strings, template literals or identifiers: only comment text is read, and a
  marker must be a whole word (`todoList`, `fixme_value`, `XXXL` and `my_TODO` are not markers).
- Lowercase or capitalised prose (`// Todo item renders`, `// todo-list app`, `// a hack-free path`,
  `// size xxl`), unless `ignoreCase` is on.
- In `owner-and-expiry` mode, a marker with a valid owner and a date that has not passed.

```ts good
const todoList: string[] = [];
const label = 'TODO: not a comment';
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | `'ban' \| 'owner-and-expiry'` | `'ban'` | `ban` reports every marker. `owner-and-expiry` requires `MARKER(@owner, YYYY-MM-DD)` and reports it once the date has passed. |
| `now` | `string` | today, UTC | The date `owner-and-expiry` compares against, as `YYYY-MM-DD` or a full ISO timestamp (only the date is read). It must be a real calendar date, otherwise the rule throws when it is created, in either mode. Only `owner-and-expiry` uses it or reads the clock; `ban` never does. Tests set it so they never read the real clock; leave it unset in a project config. |
| `ignoreCase` | `boolean` | `false` | Match the markers in any case (`todo`, `Fixme`, `hack`). Off by default so prose such as "a todo item" is not reported. |

```js
'noctcore-code-quality/no-todo-comment': ['error', { mode: 'owner-and-expiry' }]
```

**In `recommended`:** no. Banning markers, or demanding an owner and a date, is a team agreement
rather than a defect that is wrong on every codebase.

### Pairing with `skipped-tests-need-tracking`

[`skipped-tests-need-tracking`](./skipped-tests-need-tracking.md) is in `recommended` and, by
default, accepts either an issue URL or a `TODO(@owner)` as the tracking marker next to a skipped
test; its editor suggestion inserts `// TODO(@owner): link the tracking issue`. In `ban` mode that
marker is itself reported here, so use the shape both rules accept: an issue URL.

```ts bad filename=src/example.test.ts
// TODO(@alice): link the tracking issue
it.skip('retries on 503', () => {});
```

```ts good filename=src/example.test.ts
// https://example.com/org/repo/issues/12
it.skip('retries on 503', () => {});
```

Do not follow that suggestion's inserted text in a project that bans markers; replace it with the
URL. In `owner-and-expiry` mode the compact spelling `TODO(@owner,YYYY-MM-DD)` (no space after the
comma) satisfies both rules, because the other rule's default marker is a `TODO(...)` with no
whitespace inside the parentheses; with the spaced form, add an issue URL or set that rule's
`markers` option.

## When not to use it

In a team that uses marker comments as its working notes and has no tracker discipline to move
them to. In `owner-and-expiry` mode, in code that is read-only for you (vendored or generated
files): exclude those files from the config instead.

## Related

- [`skipped-tests-need-tracking`](./skipped-tests-need-tracking.md): requires a marker next to a
  skipped test, and accepts `TODO(@owner)`. See the pairing note above.
- [`no-pr-reference-comments`](./no-pr-reference-comments.md): bans issue and PR numbers in comments, which is why an issue number is not
  an alternative marker here; an issue URL that is not a GitHub PR or issue link is.
