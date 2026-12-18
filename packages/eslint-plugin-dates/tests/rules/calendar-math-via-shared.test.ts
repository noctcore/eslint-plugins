import { ruleTester } from '@noctcore/eslint-test-utils';

import { calendarMathViaSharedRule } from '../../src/rules/calendar-math-via-shared';

const WEB = 'apps/web/src/features/compliance/components/AgendaCalendar/AgendaCalendar.hooks.ts';
const HR = 'apps/api/src/modules/hr/ics/ics.util.ts';
const CALENDAR = 'packages/shared/src/constants/calendar.ts';
const ALLOW = { allowIn: ['**/packages/shared/src/constants/calendar.ts'] };

const HINT = 'Use a helper from your calendar module, or add the missing one there.';

ruleTester.run('calendar-math-via-shared', calendarMathViaSharedRule, {
  valid: [
    // The replacement: the shared helper, imported.
    {
      code: "import { addMonths } from '@repo/shared/constants'; const next = addMonths(start, 1);",
      filename: WEB,
      options: [ALLOW],
    },
    // The calendar module is the home.
    {
      code: 'export const DAY_MS = 86_400_000;\nexport const nextDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));',
      filename: CALENDAR,
      options: [ALLOW],
    },
    // A plain instant read is not calendar arithmetic.
    { code: 'const ms = value.getTime(); const iso = value.toISOString();', filename: HR },
    // `UTC` on anything but `Date` is some other API.
    { code: 'const zone = tz.UTC(); const m = moment.utc();', filename: WEB },
    // Durations that are not a day.
    { code: 'const HOUR = 60 * 60 * 1000; const WEEK_S = 7 * 24 * 60 * 60;', filename: WEB },
    { code: 'const timeoutMs = 30 * 1000; const big = 864_000_000;', filename: WEB },
    // Skipped on purpose: the rule has no types and follows no imports.
    {
      code: "import { HOUR_MS } from './time'; export const WINDOW_MS = 24 * HOUR_MS;",
      filename: WEB,
    },
    // Nor a `let`, a parameter that shadows a constant, or a property.
    {
      code: 'let MINUTE_MS = 60_000; const a = 1440 * MINUTE_MS; const HOUR_MS = 3_600_000; function f(HOUR_MS: number) { return 24 * HOUR_MS; } const b = 24 * limits.HOUR_MS;',
      filename: WEB,
    },
    // Seconds per day: what a cookie or a Redis key lifetime is written in.
    { code: 'const maxAgeSeconds = 24 * 60 * 60; const ttl = 86_400;', filename: WEB },
    // Same-file constants that are no part of a day.
    {
      code: 'const MINUTE_MS = 60 * 1000; export const IDLE_MS = 30 * MINUTE_MS; export const HALF_DAY_MS = 12 * 60 * MINUTE_MS;',
      filename: WEB,
    },
    // A division that does not add up to a day.
    { code: 'const hours = ms / 1000 / 60 / 60; const seconds = ms / 1000;', filename: WEB },
    // Multiples of a day are the `multiplesOfDay` option's business.
    {
      code: 'const week = 7 * 24 * 60 * 60 * 1000; const w = 604_800_000; const d = ms / 1000 / 60 / 60 / 24 / 7;',
      filename: WEB,
    },
    // A named day is reported where defined, and its uses stay quiet.
    {
      code: 'export const WEEK_MS = 7 * DAY_MS; export const days = (ms: number) => ms / DAY_MS;',
      filename: WEB,
    },
    // A check that is switched off reports nothing.
    { code: 'const ttl = 24 * 60 * 60 * 1000;', filename: WEB, options: [{ checks: ['utcAccessor'] }] },
  ],
  invalid: [
    {
      // The ICS shape: a day key rebuilt by hand from parts.
      code: 'const n = new Date(Date.UTC(year, month - 1, day + 1));',
      filename: HR,
      options: [ALLOW],
      errors: [{ messageId: 'handRolledCalendarMath', data: { hint: HINT, call: 'Date.UTC()' } }],
    },
    {
      // A month key rebuilt from UTC getters.
      code: 'const key = `${value.getUTCFullYear()}-${value.getUTCMonth() + 1}`;',
      filename: WEB,
      errors: [
        { messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.getUTCFullYear()' } },
        { messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.getUTCMonth()' } },
      ],
    },
    {
      // UTC getters and setters on any receiver, through `?.` and a string key.
      code: "d.setUTCDate(1); const a = maybe?.getUTCDay(); const m = key['getUTCMonth']();",
      filename: WEB,
      errors: [
        { messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.setUTCDate()' } },
        { messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.getUTCDay()' } },
        { messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.getUTCMonth()' } },
      ],
    },
    {
      // Month arithmetic by setter overflows: 31 January plus one is 3 March.
      code: 'const next = new Date(start); next.setMonth(next.getMonth() + 1);',
      filename: HR,
      errors: [{ messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.setMonth()' } }],
    },
    {
      // A day in milliseconds, written out or as a product in any order.
      code: 'const tomorrow = new Date(now.getTime() + 86400000);',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: '86400000' } }],
    },
    {
      code: 'const DAY = 24 * 60 * 60 * 1000;\nconst also = 1000 * 60 * 60 * 24;',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', line: 1, data: { hint: HINT, text: '24 * 60 * 60 * 1000' } },
        { messageId: 'msPerDay', line: 2, data: { hint: HINT, text: '1000 * 60 * 60 * 24' } },
      ],
    },
    {
      // Day counts multiplied into the product, reported once for the whole chain.
      code: 'const days = Math.round((end - start) / (1000 * 60 * 60 * 24));\nconst later = start + days * 86_400 * 1000;',
      filename: HR,
      errors: [
        { messageId: 'msPerDay', line: 1, data: { hint: HINT, text: '1000 * 60 * 60 * 24' } },
        { messageId: 'msPerDay', line: 2, data: { hint: HINT, text: 'days * 86_400 * 1000' } },
      ],
    },
    {
      // A chain of divisions that only adds up to a day.
      code: 'const days = ms / 1000 / 60 / 60 / 24;',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: 'ms / 1000 / 60 / 60 / 24' } }],
    },
    {
      // A divisor that is a day by itself is reported once, not with its chain.
      code: 'const halfDays = ms / 86_400_000 / 2;',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: '86_400_000' } }],
    },
    {
      // Divisions through a product or a same-file constant.
      code: 'const HOUR_MS = 3_600_000; const a = ms / (1000 * 60 * 60) / 24; const b = ms / HOUR_MS / 24;',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', data: { hint: HINT, text: 'ms / (1000 * 60 * 60) / 24' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: 'ms / HOUR_MS / 24' } },
      ],
    },
    {
      // A same-file constant among the factors is read at its value.
      code: 'const MINUTE_MS = 60 * 1000; export const TTL_MS = 24 * 60 * MINUTE_MS;',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: '24 * 60 * MINUTE_MS' } }],
    },
    {
      // Through more than one constant, each defined from the one before.
      code: 'const SECOND_MS = 1000; const MINUTE_MS = 60 * SECOND_MS; const HOUR_MS = 60 * MINUTE_MS; export const DAY_MS = 24 * HOUR_MS;',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: '24 * HOUR_MS' } }],
    },
    {
      // A private day constant is reported where it is defined, once, not at each use.
      code: 'const DAY_MS = 24 * 60 * 60 * 1000; export const WEEK_MS = 7 * DAY_MS; export const days = (ms: number) => ms / DAY_MS;',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: '24 * 60 * 60 * 1000' } }],
    },
    {
      // A cast, `satisfies` or non-null assertion on a factor hides nothing.
      code: 'const a = (24 as number) * 60 * 60 * 1000; const b = (86_400_000 as number) * count; const c = <number>24 * 3_600_000; const d = (24 satisfies number) * 3_600_000;',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', data: { hint: HINT, text: '(24 as number) * 60 * 60 * 1000' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: '86_400_000' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: '<number>24 * 3_600_000' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: '(24 satisfies number) * 3_600_000' } },
      ],
    },
    {
      // BigInt literals are the same numbers.
      code: 'const a = 86_400_000n; const b = 24n * 60n * 60n * 1000n;',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', data: { hint: HINT, text: '86_400_000n' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: '24n * 60n * 60n * 1000n' } },
      ],
    },
    {
      // multiplesOfDay widens the rule to whole numbers of days.
      code: 'const a = 7 * 24 * 60 * 60 * 1000; const b = 604_800_000; const c = ms / 1000 / 60 / 60 / 24 / 7; const D = 86_400_000; const w = 7 * D;',
      filename: WEB,
      options: [{ multiplesOfDay: true }],
      errors: [
        { messageId: 'msPerDay', data: { hint: HINT, text: '7 * 24 * 60 * 60 * 1000' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: '604_800_000' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: 'ms / 1000 / 60 / 60 / 24 / 7' } },
        { messageId: 'msPerDay', data: { hint: HINT, text: '86_400_000' } },
      ],
    },
    {
      // The literal numbers alone make a day: what the other factors resolve to is beside the point.
      code: 'const RETENTION_DAYS = 30; const ttl = RETENTION_DAYS * 24 * 60 * 60 * 1000;\nconst N = 7; const a = N * 86_400 * 1000;\nconst days = 2; const b = days * 86_400 * 1000;',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', line: 1, data: { hint: HINT, text: 'RETENTION_DAYS * 24 * 60 * 60 * 1000' } },
        { messageId: 'msPerDay', line: 2, data: { hint: HINT, text: 'N * 86_400 * 1000' } },
        { messageId: 'msPerDay', line: 3, data: { hint: HINT, text: 'days * 86_400 * 1000' } },
      ],
    },
    {
      // A `let` and a `const` of the same name read the same.
      code: 'let RETENTION_DAYS = 30; const a = RETENTION_DAYS * 24 * 60 * 60 * 1000;\nconst N = 7; const b = N * 86_400_000;',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', line: 1, data: { hint: HINT, text: 'RETENTION_DAYS * 24 * 60 * 60 * 1000' } },
        { messageId: 'msPerDay', line: 2, data: { hint: HINT, text: '86_400_000' } },
      ],
    },
    {
      // Seconds per day turned into milliseconds is a day in milliseconds.
      code: 'const CACHE_TTL_S = 60 * 60 * 24; export const ttl = CACHE_TTL_S * 1000;',
      filename: WEB,
      errors: [{ messageId: 'msPerDay', data: { hint: HINT, text: 'CACHE_TTL_S * 1000' } }],
    },
    {
      // A product with a day literal among its factors is reported twice, as it always was: once
      // on the product (the literals multiply to a day) and once on the literal.
      code: 'const a = 86_400_000 * 1;\nconst b = 0.5 * 2 * 86_400_000;\nconst c = ms / (86_400_000 * 1);',
      filename: WEB,
      errors: [
        { messageId: 'msPerDay', line: 1, column: 11, data: { hint: HINT, text: '86_400_000 * 1' } },
        { messageId: 'msPerDay', line: 1, column: 11, data: { hint: HINT, text: '86_400_000' } },
        { messageId: 'msPerDay', line: 2, column: 11, data: { hint: HINT, text: '0.5 * 2 * 86_400_000' } },
        { messageId: 'msPerDay', line: 2, column: 21, data: { hint: HINT, text: '86_400_000' } },
        { messageId: 'msPerDay', line: 3, column: 17, data: { hint: HINT, text: '86_400_000 * 1' } },
        { messageId: 'msPerDay', line: 3, column: 17, data: { hint: HINT, text: '86_400_000' } },
      ],
    },
    {
      // allowIn exempts only the paths it names.
      code: 'const d = key.getUTCDate();',
      filename: WEB,
      options: [ALLOW],
      errors: [{ messageId: 'handRolledCalendarMath', data: { hint: HINT, call: '.getUTCDate()' } }],
    },
    {
      // calendarModule names the fix in the message.
      code: 'const ms = 864e5;',
      filename: WEB,
      options: [{ calendarModule: '@acme/shared/calendar' }],
      errors: [
        {
          message:
            '`864e5` treats a day as 24 hours, which it is not on the two days a year clocks change. Add or compare calendar days through the calendar module. Use a helper from `@acme/shared/calendar`, or add the missing one there.',
        },
      ],
    },
  ],
});
