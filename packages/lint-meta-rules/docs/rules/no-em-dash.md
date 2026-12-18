# `no-em-dash`

> Tracked text has no em dash (U+2014) or en dash (U+2013) outside the configured exclusions.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createNoEmDashRule` from `@noctcore/lint-meta-rules` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

An em or en dash in prose, comments and UI copy is a style the house rules may ban, and it creeps back
in when text is pasted or generated. A numeric range uses an ASCII hyphen; a pause uses a comma, a
colon, parentheses or a sentence break. Holding the count at zero outside a short, reasoned exclusion
list keeps a sweep from being needed twice.

## What it flags

Every U+2014 and U+2013 in a file `git ls-files` lists, reported as `line:column: em dash (U+2014)`
(or `en dash`), with `line` and `column` set on the violation.

## What it does not flag

- A path matched by an `exclusions` glob (dated report folders, generated files, lockfiles, vendored
  schemas): each entry carries the reason it is exempt.
- An untracked file, so a generated or vendored path git does not list is never read.
- A binary file: the first 8000 bytes are sniffed for a NUL before the file is decoded.
- A submodule (git mode 160000) or a symlink (120000), which are not files to read, and an entry that
  cannot be read.

A tracked file that exists but cannot be read is reported once ("Could not read this tracked file"), so
an unreadable file never passes silently; submodules and symlinks are skipped without a report.
- A dash written as an escape (`'\u2014'`), since only the character itself is read.

The rule reports only. The harness has no fix mode, and a dash has no single mechanical replacement (a
hyphen, a comma and a colon read differently), so the author picks it.

## Options

```ts
createNoEmDashRule(options?: NoEmDashOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `exclusions` | `Record<string, string>` | `{}` | Glob of tracked paths the rule does not read, to the reason it is exempt. Globs match from the repo root (`docs/reports/**`, not `reports/**`). |
| `id` | `string` | `'no-em-dash'` | Rule id, for running more than one instance. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

```ts
createNoEmDashRule({
  exclusions: {
    'docs/reports/**': 'Dated reports: history, not the current tree.',
    'pnpm-lock.yaml': 'Lockfile, never hand-edited.',
    'src/generated/**': 'Generated, regenerated rather than edited.',
  },
});
```

## When not to use it

If your repo has no dash convention, or most of its text is vendored, skip it. Adopt it on a repo that
already holds the count at zero, or sweep first: at its first run it reports every dash in the tree.
