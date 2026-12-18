# `noctcore-dates/calendar-math-via-shared`

> Day and month arithmetic lives in one calendar module with one set of tests.

<!-- begin generated rule header -->
🔘 Opt-in: not in `recommended` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Calendar arithmetic has edges that every hand-rolled copy works out again on its own: one month
after 31 January, a day added across a daylight saving change, the day an instant falls on just
after midnight, an end date that is exclusive. The UTC accessors are the right tools, which is why
copies spread: each one looks correct, and two of them disagree on an edge nobody tested. The
answers belong in one module, and every other file imports them:

```ts bad filename=src/billing/period.ts options={"allowIn":["**/src/lib/calendar.ts"]}
export function nextPeriodStart(start: Date): Date {
  const next = new Date(start);
  next.setMonth(next.getMonth() + 1);
  return next;
}
```

```ts good filename=src/billing/period.ts options={"allowIn":["**/src/lib/calendar.ts"]}
import { addMonths } from '../lib/calendar';

export function nextPeriodStart(start: Date): Date {
  return addMonths(start, 1);
}
```

## What it flags

Outside the files in `allowIn`, four shapes, each one a `checks` entry:

- **`utcAccessor`**: every `getUTC*` and `setUTC*` call, on any receiver.
- **`dateUtc`**: `Date.UTC(...)`.
- **`setMonth`**: month arithmetic by setter, which overflows (31 January plus one month is
  3 March) in any zone.
- **`msPerDay`**: a day written in milliseconds, as `86400000` (`86_400_000`, `864e5`) or as a
  product whose number factors multiply to it in any order (`24 * 60 * 60 * 1000`,
  `days * 86_400 * 1000`). It assumes every day is 24 hours long, which is false twice a year
  wherever clocks change. It reads values, so it also sees through:
  - a chain of divisions that adds up to a day (`ms / 1000 / 60 / 60 / 24`);
  - a factor that is a `const` of the same file with a known value (`const MINUTE_MS = 60 * 1000;`
    then `24 * 60 * MINUTE_MS`), however many constants deep;
  - BigInt literals (`86_400_000n`, `24n * 60n * 60n * 1000n`) and a cast, `satisfies` or `!`
    around a factor (`(24 as number) * 3_600_000`).

  A same-file constant that is a day by itself is reported where it is defined, once, and not
  again at each use (`7 * DAY_MS`, `ms / DAY_MS`).

```ts bad filename=src/leave/offsets.ts options={"allowIn":["**/src/lib/calendar.ts"]} reports=3
const MINUTE_MS = 60 * 1000;
export const TTL_MS = 24 * 60 * MINUTE_MS;
export const days = (ms: number) => ms / 1000 / 60 / 60 / 24;
export const DAY = 24n * 60n * 60n * 1000n;
```

```ts bad filename=src/leave/days.ts options={"allowIn":["**/src/lib/calendar.ts"]} reports=2
export const daysBetween = (from: Date, to: Date) =>
  Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));

export const monthKey = (day: Date) => `${day.getUTCFullYear()}`;
```

## What it does not flag

- Any file matched by `allowIn`.
- Reading an instant: `getTime()`, `toISOString()`, `Date.now()`.
- A `UTC` method on anything but the global `Date` (`moment.utc()`).
- Durations that are not a day (`60 * 60 * 1000`, `30 * 1000`), and a whole number of days
  (`7 * 24 * 60 * 60 * 1000`, `604_800_000`) unless `multiplesOfDay` is on.
- Seconds per day (`24 * 60 * 60`, `86_400`), which is what a cookie or a Redis key lifetime is
  written in. It is left alone only while it stays seconds: `const TTL_S = 60 * 60 * 24;` is
  fine, but `TTL_S * 1000` is a day in milliseconds and is reported.
- A factor the rule cannot read: one imported from another module, a `let`, a parameter or a
  property (`24 * limits.HOUR_MS`). It has no types and follows no imports. A constant that is
  only a fraction of a day, times literals that make a day (`const HALF = 0.5;` then
  `HALF * 24 * 60 * 60 * 1000`), is still reported, because the literals alone make a day.

```ts good filename=src/lib/calendar.ts options={"allowIn":["**/src/lib/calendar.ts"]} relocation
export function addMonths(day: Date, months: number): Date {
  const year = day.getUTCFullYear();
  const month = day.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day.getUTCDate(), lastDay)));
}
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allowIn` | `string[]` (globs) | `[]` | Files exempt from the rule (the calendar module and its tests), matched against the absolute path and the path relative to the working directory or workspace root, so `src/calendar/**` and `**/calendar/**` both work. |
| `checks` | `string[]` | all four | The shapes to report: `utcAccessor`, `dateUtc`, `setMonth`, `msPerDay`. |
| `calendarModule` | `string` | none | Import path of your calendar module, named in the message. |
| `multiplesOfDay` | `boolean` | `false` | Also report a whole number of days in milliseconds (a week, `604_800_000`), not only exactly one day. Applies to `msPerDay`. |

```js
'noctcore-dates/calendar-math-via-shared': ['error', {
  allowIn: ['**/src/lib/calendar.ts'],
  calendarModule: '@acme/shared/calendar',
}]
```

Without `allowIn` the calendar module itself is reported. To scope the rule to part of a repo,
set `files` on the config block that enables it.

## When not to use it

A codebase with no calendar module yet should write one first. Code that uses a day in
milliseconds as a plain duration (a one-day cookie `maxAge`, a cache TTL) either drops `msPerDay`
from `checks` or names the constant in the calendar module.
