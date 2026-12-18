# `docs-cited-paths-exist`

> Every backticked repo path in the configured docs exists, unless git ignores it or its line is marked
> as history.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createDocsCitedPathsExistRule` from `@noctcore/lint-meta-rules` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

Link checkers read links, not prose. A path written as `` `apps/api/src/auth/` `` looks like a citation
and checks nothing, so a moved folder leaves a dead pointer behind. At the first run on a real docs
tree, 22 citations missed: about 9 real, 7 build outputs, 3 deliberate history mentions and 3 relative
to an app folder. The build-output skip and the history marker exist for those.

## What it flags

A single inline code span, on a prose line of a doc matched by `docGlobs`, whose whole content is one
path that starts with one of `roots` and does not exist. A `:12` or `:12-20` line suffix, a `#fragment`
and a trailing slash are dropped before the lookup.

## What it does not flag

- A span with a placeholder or glob (`<name>`, `*`, `{a,b}`, `$VAR`, `...`): it names a family of
  paths, not one.
- A fenced or indented code block: it shows trees, output and commands, not citations.
- A path git ignores (`git check-ignore`, both `path` and `path/` are asked, in batches of 25 paths; a path git refuses, such as one beyond a symlink, is retried alone and counts as not ignored): build output such as
  `dist/` or `coverage/` is absent in a fresh checkout by design.
- A line carrying the history marker, `<!-- history -->` or `{/* history */}` in MDX: the sentence
  is about a path that is gone on purpose.
- A span with a `..` segment: it climbs out of the root, so it is not a repo path to look up.
- A span whose first segment is not in `roots`, or that is a relative path (`./x`), a URL or a package
  name.

Point `docGlobs` at the pages that describe the tree as it is today, not at dated records: a moved file
should not mean rewriting history.

## Options

```ts
createDocsCitedPathsExistRule(options?: DocsCitedPathsExistOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `docGlobs` | `string[]` | `['docs/**/*.md']` | Globs of the documents to read. |
| `roots` | `string[]` | `['apps', 'packages', 'tools', 'docs', 'scripts', '.github']` | Top-level directories a citation starts from. |
| `historyMarker` | `string` | `'history'` | The word of the inline marker that exempts a line. |
| `skipDirs` | `string[]` | `['node_modules', '.git', 'dist', '.turbo', 'coverage']` | Document paths with any of these segments are skipped. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

```ts
createDocsCitedPathsExistRule({
  docGlobs: ['apps/docs/src/content/docs/**/*.md', 'docs/runbooks/*.md'],
  roots: ['apps', 'packages', 'tools', 'docs', 'scripts', '.github', 'docker'],
});
```

## When not to use it

If your docs rarely cite paths, or cite paths relative to the document, the rule has little to check.
It shells out to `git check-ignore`, so it needs the repo to be a git checkout to tell a build output
from a typo; it first runs `git rev-parse --is-inside-work-tree`, and outside a work tree it skips the ignore
check and reports every missing path.
