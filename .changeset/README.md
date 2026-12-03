# Changesets

Every pull request that changes a published package carries a changeset: run `bun run changeset`,
pick the packages and the bump, and describe the change. A change that releases nothing (tests,
docs inside a package) adds an empty one with `bun run changeset --empty`.

On `0.x`, a minor is any change that can turn a green repo red (a new rule in `recommended`, a
stricter default, a moved pin); a patch only fixes or loosens. CONTRIBUTING.md says what each bump
means here.

## The entry format

The text of a changeset is one entry of the release notes (the GitHub release, the root
CHANGELOG.md and the docs changelog page are all rendered from it):

```md
---
'@noctcore/eslint-plugin-security': minor
---

Add `server-action-through-client`, which flags a server action reached from a client module.

Behaviour change: `recommended` now reports a server action imported into a `'use client'` file.

Action needed: move the import behind a server component, or turn the rule off for that file.

Docs: /rules/security/server-action-through-client/

Any further paragraph is the entry's full text.
```

- The first paragraph is a one-line summary of at most 200 characters.
- `Behaviour change:` what can turn a green repo red or change a result.
- `Action needed:` what a user has to do.
- `Docs:` one path on the docs site.

Each label starts its paragraph, written exactly as above, with the text on the same line. All
three are optional. `bun run check:changesets` checks every pending changeset, and the `changeset`
workflow runs it on every pull request. See the
[release notes guide](https://noctcore.github.io/harness/guides/release-notes/).
