# `noctcore-code-quality/no-narration-comments`

> Ban step-by-step "Now we… / First we…" narration comments.

<!-- begin generated rule header -->
☑️ In `strict` at `error`, not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Comments like "Here we attach the user" or "First, we parse the cookies" restate what the next line
of code already says. They add no information a reader can't get from the code and are a frequent tell
of a comment generated to narrate a change. Describe the **why** when a comment is warranted, or
delete it.

## What it flags

Line and block comments that **begin** with a narration
construction: `here we`, `now we`, `first[,] we`, `then[,] we`, `next[,] we`, `finally[,] we`,
`let's`, `let me`.

```ts bad reports=2
// Now we attach the user to the socket.
// Let's validate the session token.
```

```ts good
// WHY: Prisma reuses the pooled connection across requests.
// call next() to continue the middleware chain
```

## What it does not flag

- JSDoc `/** … */` blocks.
- A bare leading word ("Next attempt…", "First run…"): only the "we" and "let's" forms match.
- A narration word mid-sentence (`// call next() to continue the middleware chain`): the phrase must
  open the comment.
- "Let's" followed by `imagine`, `say`, `assume`, `suppose` or `pretend`, which sets up a premise.
- A first sentence that gives its reason with `because`, `since`, `to avoid` or `what makes`.
- A line that carries on the sentence of the line comment above it. The sentence carries on when
  that line has text, does not end with `.`, `!`, `?` or `:`, and is not a tool directive or a
  region marker.

```ts good
// Let's assume every visitor is in the same time zone.
// First we sort by id, because the merge step needs a stable order.
// If the upload fails the user keeps the work,
// let's hold the draft on disk for a retry.
```

The first sentence of a line comment may run over several lines. A line continues it when the line
above has no end mark and the line itself starts with a lower-case letter and is not a tool
directive. In a block comment it ends with its paragraph or list item. A reason in a later sentence
does not count:

```ts bad
// Now we load the rows. The cache is skipped because it is stale.
```

A comment counts as a tool directive or region marker when it starts with `@`, `$`, `#` or `/`
(`@ts-expect-error`, `$FlowFixMe`, `#region`, `/// <reference>`), with a tool's name joined to
`:`, `-disable`, `-ignore` or `-lint` (`cspell:disable`, `stylelint-disable`, `prettier-ignore`),
or with `eslint`, `noinspection`, `region`, `endregion`, `istanbul ignore`, `c8 ignore` or
`v8 ignore`.

### Limits

- The words are English, and a reason given any other way ("as", "so that", "to keep") is not seen.
- `since` may mean time, and a plain restatement that happens to hold one of the words is quiet.
- A step comment written under a comment line with no end mark is taken for its continuation.
  That includes a directive in a form not named above.
- A note that adds a fact without naming a reason is still reported.

**In `recommended`:** no. It is in `strict`, because the opening words do not show whether a step
comment adds a fact the code does not.

## When not to use it

If your team writes tutorial-style narrated code on purpose.
