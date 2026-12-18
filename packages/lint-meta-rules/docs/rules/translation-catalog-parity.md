# `translation-catalog-parity`

> Every language of an i18n catalog set carries the keys the reference language has and every plural
> form its language needs.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createTranslationCatalogParityRule` from `@noctcore/lint-meta-rules/i18n` · Category `source-text` · Fails CI by default: yes
<!-- end generated rule header -->

Import it from the `i18n` entry point, which (unlike the main one) loads ESLint:

```ts
import { createTranslationCatalogParityRule } from '@noctcore/lint-meta-rules/i18n';
```

## Why

A key only one language has renders as a bare `login.submit` in exactly the sessions nobody on the team
looks at, and a Polish plural missing its `_few` form renders the `_other` sentence for one count range
only. `noctcore-contracts/translation-key-exists` and `translation-dead-keys` read ONE language, so
nothing else keeps the others in step. The catalogs are read with the loader those two share, so a file
is flattened the same way in all three.

## What it flags

For each catalog set (the files that differ only in the `{lang}` part of a template):

- a key the reference language has and another language lacks, and the reverse;
- a plural base that lacks a form its language needs, from
  `Intl.PluralRules(lang).resolvedOptions().pluralCategories` (`_one, _few, _many, _other` for `pl`);
- a catalog that is not valid JSON or not a JSON object (reported, never skipped);
- a set with catalogs but no file for the reference language;
- a template that matches no file at all, so a wrong glob is not a silent pass.

## What it does not flag

- Plural suffixes are collapsed before the key comparison: `_few` and `_many` beside the other
  language's `_one` and `_other` are two languages agreeing, not a missing key.
- A language tag `Intl` does not know: its plural forms are not checked, its keys still are.
- Catalogs that no template matches.

## Options

```ts
createTranslationCatalogParityRule(options?: TranslationCatalogParityOptions): IMetaRule
```

Inert until `catalogs` is set; there are no built-in paths.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `catalogs` | `string[]` | `[]` | Globs with a `{lang}` placeholder where the language sits (`src/**/locales/{lang}.json`, `i18n/{lang}/*.json`). A template without `{lang}` throws when the rule is created. |
| `referenceLanguage` | `string` | `'en'` | The language every other language of a set is compared with. |
| `id` | `string` | `'translation-catalog-parity'` | Rule id, for running more than one instance. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

```ts
createTranslationCatalogParityRule({
  catalogs: ['src/lib/i18n/locales/{lang}.json', 'src/features/**/locales/{lang}.json'],
  referenceLanguage: 'pl',
});
```

### Requirements

The `i18n` entry needs the optional peers `eslint` (>= 9) and `@typescript-eslint/parser`, as it shares
a module with `translation-dead-keys`; this rule itself parses no source.

## When not to use it

If the project ships one language, or the languages are allowed to differ in key set, skip it.
