# `noctcore-code-quality/no-pr-reference-comments`

> PR/issue references belong in commit messages, not in source comments.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

`// fixes #123` or a link to a pull request rots the moment the repo moves, the issue tracker
migrates, or the numbering changes — and it drags the reader out of the code to chase context that a
`git blame` already carries. The git log and PR description are the canonical, durable home for
repo-history references.

## What it flags

Comments containing:

- a GitHub PR/issue URL (`https://github.com/owner/repo/pull/42`, `.../issues/42`);
- an action reference (`see`/`closes`/`fixes`/`resolves`/`refs` `#123`);
- a `PR #123` / `PR 123` reference;
- a bare `#123` at a word boundary: two or more digits, no leading zero, not followed by `%` or a letter;
- a tracker key matching one of the `trackerPatterns` you configure (none by default);
- with `issueWords: true`, the noun `issue` and a number (`issue 282`, `issue #282`), or `issues` and
  a list of two or more numbers (`issues 272 and 214`, `issues 272, 214`);
- with `commitHashes: true`, a 7 to 12 character hex token (with at least one digit and one letter)
  within 30 characters after `commit` or `fixed`, or in backticks after a bare `fix`.

```ts bad reports=3
// fixes #123
// See https://github.com/noctcore/eslint-plugins/pull/42 for context.
// workaround (#88)
```

```ts good
// Trust-proxy depth for single-host Traefik.
const channel = "#general"; // the string is not a comment
```

## What it does not flag

- Strings and other code: only comments are read, so `"#general"` in a literal is fine.
- A `#` followed by anything but digits (`#general`, `#fff`), or digits glued to a preceding word
  (`step#2`): a bare reference needs whitespace, `(` or the start of the comment before the `#`.
- A one-digit number (`step #2 of the wizard`), a hex colour or number with a leading zero
  (`#000 at 50%`), and a percentage (`#40%`).
- Jira or Linear keys (`ABC-123`), unless you list a pattern for them in `trackerPatterns`. A generic
  `[A-Z]+-\d+` would also match `UTF-8`, so name your project keys.
- Prose that points at a guide or document rather than a numbered issue
  (`// See the expressjs proxies guide for the rationale.`).

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `trackerPatterns` | `string[]` (regex sources) | `[]` | Extra tracker-key patterns to report, matched at word boundaries with the `u` flag. |
| `issueWords` | `boolean` | `false` | Also report `issue 282` and `issues 272 and 214`. A number after an `owner/repo` slug passes. |
| `commitHashes` | `boolean` | `false` | Also report a 7 to 12 character hex token (a digit and a letter) within 30 characters after `commit` or `fixed`, or in backticks after a bare `fix`. |

```js
// Also report Jira keys for the OPS and WEB projects.
'noctcore-code-quality/no-pr-reference-comments': ['error', {
  trackerPatterns: ['(?:OPS|WEB)-\\d+'],
  issueWords: true,
  commitHashes: true,
}]
```

### Opt-in: issue words and commit hashes

`issueWords` and `commitHashes` widen the matching and are off by default, so the preset rule does
not get stricter inside a 1.x release.

```ts bad options={"issueWords":true,"commitHashes":true} reports=3
// Retry only once, see issue 282.
// Both bugs (issues 272 and 214) came from this branch.
// Fixed in `3fa9c21`, so the guard stays.
```

```ts good options={"issueWords":true,"commitHashes":true}
// Retry only once: the upstream rejects a second attempt within the same second.
// A number after an owner/repo token is another project's tracker: see acme/widgets issue 282.
// The queue issues 10 retries before it gives up.
// The date field keeps 13052026 as written, fixed width.
```

- `issueWords`: `issues` is read as a plural noun only with two or more numbers joined by `,`,
  `and` or `&`, and not after a pronoun or determiner (`this issues 10 or 20 requests` is a verb and
  a count). A number right after an `owner/repo` slug passes; a slash pair of common words
  (`client/server`, `and/or`) or a path (`src/utils.ts`, `lib/index`, `a/b/c`) is not a slug. The plural check is a heuristic: a verb after a plain
  noun (`the proxy issues 10, 20 requests`) is still read as a reference.
- `commitHashes`: the token must have a digit and a letter, so a date literal such as `13052026` or
  an English word that happens to be hex (`deadbeef` alone) does not match. The keyword is
  required, `fix:` (a conventional-commit prefix) is not one, and after a bare `fix` the token must
  be in backticks. A token after `#` (`#1a2b3c4d`, a colour) or joined to another hex group by `-`
  (a UUID fragment) is not a hash, but a git-describe `-dirty` suffix (`abc1234-dirty`) is. Every candidate in the 30 characters is checked, not only the
  first.

## When not to use it

If your workflow relies on inline issue links in code.

## Related

- [`no-todo-comment`](./no-todo-comment.md): bans TODO-style markers, so an issue number is not an
  alternative tracking marker there.
