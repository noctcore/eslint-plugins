---
'@noctcore/eslint-plugin-dates': minor
---

Read same-file date-only constants in `dateOnlyParse`, and match `msPerDay` by value, with a new `multiplesOfDay` option.

`no-local-calendar-time` now reads a date-only string held in a `const` of the same file for `dateOnlyParse`: `const DUE = '2026-03-31'; new Date(DUE)` and `Date.parse(DUE)` are reported like the inline string and the expression-free template literal already were. A `let`, a parameter, an import, a string with a time or zone, and a template with expressions stay unreported.

`calendar-math-via-shared` reads `msPerDay` by value. It now also reports a chain of divisions that adds up to a day (`ms / 1000 / 60 / 60 / 24`), a factor that is a same-file `const` with a known value (`const MINUTE_MS = 60 * 1000;` then `24 * 60 * MINUTE_MS`), BigInt literals, and a cast, `satisfies` or `!` around a factor. A same-file constant that is a day by itself is reported once where it is defined, not at each use. A factor that is imported, a `let`, a parameter or a property, and seconds per day (`24 * 60 * 60`), are still left alone. A new option, `multiplesOfDay` (default `false`), also reports whole numbers of days such as `7 * 24 * 60 * 60 * 1000` and `604_800_000`.

Both rules stay opt-in and are not in `recommended`. A project that has `msPerDay` on may see new errors where a day was spelled with a same-file constant, a division chain, a BigInt or a cast; add the file to `allowIn` or use the calendar module's constant. A project that spreads `recommended` as-is sees nothing new.
