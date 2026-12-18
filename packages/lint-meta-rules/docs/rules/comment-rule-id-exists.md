# `comment-rule-id-exists`

> Every backticked `plugin/rule-name` in a source comment, where `plugin` is a registered ESLint plugin,
> names a rule that plugin has.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createCommentRuleIdExistsRule` from `@noctcore/lint-meta-rules/resolved-config` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

Import it from the `resolved-config` entry point:

```ts
import { createCommentRuleIdExistsRule } from '@noctcore/lint-meta-rules/resolved-config';
```

## Why

A comment that names the lint rule enforcing an invariant is a claim about the lint config, and it
outlives the rule: a comment can name a rule that moved to another plugin, or promise one that was never
written. Nothing reads either, so a reader trusts a guard that is not there.

## What it flags

A backticked `prefix/rule-name` on a comment line (`//`, `/*` or a `*` continuation) of the scanned
source, where `prefix` (the longest registered one, so `@scope/plugin/rule` is judged against the
`@scope/plugin` plugin) is a plugin registered by a loaded config or the `plugins` option and the plugin
has no rule of that name. Reported with the line.

## What it does not flag

- A prefix no config registers: `` `apps/web` `` or `` `docs/rules` `` are paths, not rule ids.
- The same text in code, such as a template literal.
- A token whose last segment holds a `.` or is followed by more path (`vitest/config.ts`): that is a file.
- A rule that exists but is switched off. Whether it is on is another check's business.

It reports a violation, rather than passing, when a config cannot be imported or no plugin is registered
at all, so a broken load is never read as "all comments are fine".

Known limit: a module path that happens to look like a rule id under a registered prefix (`react/jsx-runtime`
with a `react` plugin registered) cannot be told from a rule and is judged as one.

## Options

```ts
createCommentRuleIdExistsRule(options?: CommentRuleIdExistsOptions): IMetaRule
```

Inert until `configGlobs` or `plugins` is set. The rule asks the project's own flat config which plugins
exist by importing it: the harness context carries no resolved config, and a resolved config lists only
the rules that are enabled, not every rule a plugin has. That is why it lives on `resolved-config`.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `configGlobs` | `string[]` | `[]` | Flat config files to import. Every plugin a loaded config registers is a known plugin. These files run, so list only configs you trust: a path under a `skipDirs` segment (such as `node_modules`) is never imported, and a pattern that is absolute or holds a `..` segment throws when the rule is created. Whatever the pattern, a match is imported only when its real path (symlinks resolved) is inside the repo root. |
| `plugins` | `Record<string, string[]>` | `{}` | Plugins named by hand, prefix to rule names, added to what the configs register. |
| `sourceGlobs` | `string[]` | every `.ts .tsx .mts .cts .js .jsx .mjs .cjs` file | The files whose comments are read. A match whose real path (symlinks resolved) is outside the repo root is skipped, never read. |
| `skipDirs` | `string[]` | `['node_modules', '.git', 'dist', '.turbo', 'coverage']` | Source paths with any of these segments are skipped. |
| `id` | `string` | `'comment-rule-id-exists'` | Rule id, for running more than one instance. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

```ts
createCommentRuleIdExistsRule({
  configGlobs: ['eslint.config.mjs', 'packages/*/eslint.config.mjs'],
  sourceGlobs: ['apps/**/*.ts', 'packages/**/*.ts'],
});
```

## When not to use it

If your comments rarely name lint rules, or your config cannot be imported where the harness runs
(it needs anything the config imports to be built first), pass `plugins` instead or skip it.
