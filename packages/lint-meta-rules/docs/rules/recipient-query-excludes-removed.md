# `recipient-query-excludes-removed`

> A method that picks who receives something filters out deleted users, removed members and anyone
> else the project marks inactive, in an inline `where`.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createRecipientQueryExcludesRemovedRule` from `@noctcore/lint-meta-rules/prisma` · Category `source-text` · Fails CI by default: yes
<!-- end generated rule header -->

Import it from the `prisma` entry point:

```ts
import { createRecipientQueryExcludesRemovedRule } from '@noctcore/lint-meta-rules/prisma';
```

## Why

A query that picks the recipients of a digest, a notification fan-out or a reminder has to leave out
everyone who should no longer receive it. A member removed from a team usually keeps their account
and a verified address, so a recipient query that forgets one filter keeps mailing them the team's
data, and nothing fails: every test seeds active users only. Sign-in and password reset tend to
filter them out already; the recipient queries, added one at a time, are where the filter is missed.

```ts
// bad: a removed member still receives the digest
listDigestRecipients(teamId: string) {
  return this.db.user.findMany({ where: { teamId, deletedAt: null } });
}
```

```ts
// good
listDigestRecipients(teamId: string) {
  return this.db.user.findMany({
    where: { teamId, deletedAt: null, membershipEndedAt: null },
  });
}
```

## What it flags

Inside a method, function or arrow function whose name matches a `methodPatterns` entry, in a file
matched by `sourceGlobs`:

- a `queryMethods` call (default `findMany`) whose first argument's `where` is an object literal
  missing a `requiredFilters` entry, or holding it with another value (compared with whitespace
  removed), at the line of the call. The last property that could set the key decides it, so a
  filter followed by a spread (`{ deletedAt: null, ...extra }`) or by the same key again does not
  count;
- a call whose `where` is not an inline object literal (a variable, a spread helper): the filters
  cannot be checked, so the rule refuses it rather than following it;
- a recipient-named method with no query call at all.

## What it does not flag

- Methods whose names match no pattern, and files outside `sourceGlobs` or ending in an
  `excludeSuffixes` entry (tests).
- Anything, until `sourceGlobs`, `methodPatterns` and `requiredFilters` are all set: the rule is
  inert by default.
- A filter nested under `AND`, `OR` or a relation filter: only top-level keys of the inline `where`
  count, so write the filters there.
- Queries the method delegates to a helper it calls by name.

## Options

```ts
createRecipientQueryExcludesRemovedRule(options?: RecipientQueryExcludesRemovedOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` | `'recipient-query-excludes-removed'` | Rule id. |
| `sourceGlobs` | `string[]` | `[]` (inert) | Source to read, such as your repositories. |
| `skipDirs` | `string[]` | `node_modules`, `.git`, `dist`, `.turbo`, `coverage` | Path segments skipped. |
| `excludeSuffixes` | `string[]` | `.spec.ts`, `.spec.tsx`, `.test.ts`, `.test.tsx` | File endings skipped. |
| `methodPatterns` | `string[]` | `[]` (inert) | Name patterns of the recipient methods, as globs (`list*Recipients`). |
| `requiredFilters` | `Record<string, string>` | `{}` (inert) | Key to the source text of the value every inline `where` must hold. |
| `queryMethods` | `string[]` | `['findMany']` | The query calls checked inside a recipient method. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

It reads source through the TypeScript parser, loaded only when the rule runs, so it needs the
optional peer `typescript`; without it the rule reports one violation saying so. Async: it
implements the harness's `runAsync`.

### Worked example: team digests and pending invitations

```ts
createRecipientQueryExcludesRemovedRule({
  sourceGlobs: ['apps/api/src/**/*.repository.ts'],
  methodPatterns: ['list*Recipients', 'listActiveUsers*'],
  requiredFilters: {
    deletedAt: 'null',
    membershipEndedAt: 'null',
    NOT: 'PENDING_INVITATION_WHERE',
  },
});
```

## When not to use it

A project whose recipient lists come from one shared, tested helper that every caller goes through
has one place to get the filter right; fence that helper instead.

## Related

- `@noctcore/eslint-plugin-prisma`'s
  [`soft-deletable-tables-require-deleted-at`](https://noctcore.github.io/eslint-plugins/rules/prisma/soft-deletable-tables-require-deleted-at/)
  checks that every query on a configured soft-deletable model filters `deletedAt`, wherever it
  runs. This rule is narrower and wider at once: it applies only to methods named as recipient
  queries, and holds them to any set of inactive fields (a membership end date, an invitation state),
  not only `deletedAt`.
