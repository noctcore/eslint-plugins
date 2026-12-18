# `noctcore-contracts/require-explicit-locale`

> Name the locale on `toLocaleString`, `Intl` constructors and `localeCompare`, so output does not follow the machine.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

A locale-sensitive call with no locale takes the runtime's default: the browser's UI language on the web,
the container's on a server (often `en-US`, or none at all in an image without ICU data). The same code then
prints `10/2/2026` on one machine and `2.10.2026` on another, formats `1,234.5` or `1 234,5`, and sorts a
list differently. Tests that pass on a laptop fail in CI, and a server renders what the browser then
disagrees with.

## What it flags

`toLocaleString()`, `toLocaleDateString()` and `toLocaleTimeString()` with no locale argument, the `Intl`
constructors that take a locale (`Collator`, `DateTimeFormat`, `DisplayNames`, `ListFormat`, `NumberFormat`,
`PluralRules`, `RelativeTimeFormat`, `Segmenter`) with no locale, called with `new` or as a function, and
`localeCompare()` with no second argument.

```ts bad reports=4
const price = amount.toLocaleString();
const day = date.toLocaleDateString();
const format = new Intl.NumberFormat();
rows.sort((a, b) => a.name.localeCompare(b.name));
```

```ts good
const price = amount.toLocaleString('pl-PL');
const day = date.toLocaleDateString(LOCALE, { day: '2-digit' });
const format = new Intl.NumberFormat(LOCALE);
rows.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
```

An explicit `undefined` or `void 0` in the locale slot is the default spelled out, so it is reported too. The
constructors are also found as `globalThis.Intl.X` and through `const { NumberFormat } = Intl`, as long as `Intl`
is the global and not a local binding:

```ts bad reports=2
const time = date.toLocaleTimeString(undefined, { hour: '2-digit' });
const order = a.localeCompare(b, undefined, { numeric: true });
```

When the strings being sorted are machine keys (ids, codes, ISO timestamps), the fix is not a locale but a
plain code-point comparison:

```ts good
rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
```

## What it does not flag

Any value in the locale slot (a string, a constant, a variable): it counts as a decision someone made. A
spread in the arguments (`new Intl.NumberFormat(...args)`), which may carry the locale. A computed member
(`value['toLocaleString']()`). `Intl.Locale`, which requires a tag, and the `Intl` helper functions
(`Intl.getCanonicalLocales()`). An `Intl` construction whose result is immediately read with `.resolvedOptions()`
(`Intl.DateTimeFormat().resolvedOptions().timeZone`), which asks for the runtime default on purpose. A locally
shadowed `Intl`. Test, spec, story and `__tests__` files.

```ts good
const format = new Intl.NumberFormat(...args);
const locale = new Intl.Locale('pl-PL');
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
```

A receiver that is not a `Date`, `Number` or `String` but has a method named `toLocaleString` is reported
too; the rule is syntactic and cannot see types.

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | `['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '**/*.stories.{ts,tsx,js,jsx}', '**/__tests__/**']` | Files the rule skips. Passing it replaces the default list. |

Globs are matched against the file's absolute path and its path relative to the working directory and to
the workspace root, so `tools/**` and `**/tools/**` both work.

```js
'noctcore-contracts/require-explicit-locale': ['error', {
  allowIn: ['**/*.{test,spec}.{ts,tsx}', '**/scripts/**'],
}]
```

**In `recommended`:** no. It needs no options, but it is opt-in in this release: a project that formats
without a locale today would see an error on every call.

## When not to use it

If the output is meant to follow each viewer's own locale (a browser UI that deliberately respects the
user's settings), leave the rule off, or scope it to the files that must be stable (server code, exports,
emails) with a `files` entry in your config.
