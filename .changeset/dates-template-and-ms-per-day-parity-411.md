---
'@noctcore/eslint-plugin-dates': minor
---

Read same-file date-only constants in `dateOnlyParse`, and match `msPerDay` by value, with a new `multiplesOfDay` option.

`no-local-calendar-time` now reads a date-only string held in a `const` of the same file for `dateOnlyParse`: `const DUE = '2026-03-31'; new Date(DUE)` and `Date.parse(DUE)` are reported like the inline string and the expression-free template literal already were. A `let`, a parameter, an import, a string with a time or zone, and a template with expressions stay unreported.

`calendar-math-via-shared` reads `msPerDay` by value. Every report it made before it still makes, on the same node. What an existing `msPerDay` user may now see as new errors, all on by default:

- a chain of divisions that adds up to a day (`ms / 1000 / 60 / 60 / 24`);
- a factor that is a same-file `const` with a known value (`const MINUTE_MS = 60 * 1000;` then `24 * 60 * MINUTE_MS`), however many constants deep, and a seconds constant turned into milliseconds (`const CACHE_TTL_S = 60 * 60 * 24;` then `CACHE_TTL_S * 1000`, which is a day in milliseconds);
- BigInt literals (`86_400_000n`, `24n * 60n * 60n * 1000n`);
- a cast, `satisfies` or `!` around a factor (`(24 as number) * 60 * 60 * 1000`).

A same-file constant that is a day by itself is reported once where it is defined, not at each use. Where a number literal is a day by itself (`86_400_000`) the report stays on that literal, and where the number literals multiply to a day the report stays on the whole product, so an existing `eslint-disable-next-line` keeps working; the new shapes are reported on the whole product or chain. No report that existed before has been dropped. Imported factors, a `let`, a parameter, a property and seconds per day (`24 * 60 * 60`, while it stays seconds) are still left alone. A new option, `multiplesOfDay` (default `false`), also reports whole numbers of days such as `7 * 24 * 60 * 60 * 1000` and `604_800_000`.

Both rules stay opt-in and are not in `recommended`. Add a file to `allowIn` or use the calendar module's constant to clear a new report. A project that spreads `recommended` as-is sees nothing new.
