# `noctcore-code-quality/no-historical-comments`

> Comments describe the current invariant, not what the code used to do.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A comment that frames code against its past — "before the fix", "we used to", "no longer" — rots the
moment the code changes again, and it forces the reader to reconstruct a history they don't need. The
history belongs in the commit message or PR description, where it is durable and out of the way.
This is also a common tell that a comment was generated to narrate a change rather than to explain the code.

## What it flags

Line and block comments matching narrow past-framing phrases:
`before/after the fix`, `before/after the refactor`, `we/this used to`, `used to be`, `we no longer`,
`no longer needed/used/required/necessary/supported/relevant/applies/happens/works`,
`kept for backwards/legacy/compat`, `was/were a bug/footgun`, and `historically`.

```ts bad reports=2
// We used to read process.env directly here.
// Before the fix this collapsed to {}.
```

```ts good
// Caps concurrent connections to avoid pool exhaustion.
```

## What it does not flag

- JSDoc `/** … */` blocks, even when they mention past behaviour.
- Comments that describe what the code does now (`// The pool size caps concurrent DB connections.`).
- Code and string literals: only comments are read.
- `no longer` describing runtime state (`// Once closed, the socket is no longer writable.`).
- `no longer applies`, `apply`, `happens` or `works`, unless the comment also names a code change
  (`rewrite`, `refactor`, `redesign`, `migrate` or `upgrade`, in any form, so `rewrote` and
  `migrations` count).
- `we no longer` and `no longer needed` after a condition in the same sentence, unless the comment
  names a code change. A condition is `when`, `if`, `once` or `in which case` followed by the start
  of a subject (`the`, `a`, `this`, `it`, `we`, `you`, `all`, `every`, `no` and the like).
  `once a day` or `once every 5 minutes` says how often, so `once` before `a`, `an`, `every` or `each`
  counts only when it directly opens the sentence, with no list marker or label before it. After `from`,
  `back`, `to` or `since`, `when` names a past time and does not count.
- `used to be` when it is a position: `where` and the start of a subject come before it in the
  sentence, the phrase ends the clause, and no `as`, `than`, `like`, `unlike`, `how` or `way` stands between
  them.
- `kept for backwards compatibility` (or `legacy`, `compat`) in a sentence that says `deprecated`: it
  gives the status of something that is still there.
- `historical` as a domain word (`// Historical exchange rates are cached for a day.`).

```ts good
// The old filter no longer applies.
// We free the records when they are no longer needed.
// Leave a marker where the removed row used to be.
```

In a block comment a blank line or a list item starts a new sentence, so a condition in one item
does not excuse the next. A skipped phrase does not hide another one in the same comment.

### Limits

- A comment about an old value that the code still handles is reported, for example in an importer
  or a data migration: the words are the same as for code that is gone. Say what the input holds now
  (`// Old export files can contain \`archived\`.`), disable the line, or turn the rule off for the
  migration folders.
- A history note in one of the quiet shapes is not reported ("this workaround no longer applies").
- A condition is seen only when one of those subject words follows. With no subject ("once closed,
  ...", "when done, ...") or another one ("if retries are off", "once both are done", "if one of
  them fails", "if `force` is set") the comment is reported.
- Line comments are read one at a time, so a condition on the line above is not seen.

## When not to use it

If you deliberately keep inline change-history in comments.
