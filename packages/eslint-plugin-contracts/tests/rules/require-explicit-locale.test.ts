import { ruleTester } from '@noctcore/eslint-test-utils';

import { requireExplicitLocaleRule } from '../../src/rules/require-explicit-locale';

const FILE = 'src/features/audit/diff.ts';

ruleTester.run('require-explicit-locale', requireExplicitLocaleRule, {
  valid: [
    { code: "const s = n.toLocaleString('pl-PL');", filename: FILE },
    { code: 'const s = d.toLocaleDateString(LOCALE, { day: "2-digit" });', filename: FILE },
    { code: 'const s = d.toLocaleTimeString(locale);', filename: FILE },
    { code: "const f = new Intl.NumberFormat('pl-PL');", filename: FILE },
    { code: "const f = new Intl.DateTimeFormat(LOCALE, { timeZone: 'Europe/Warsaw' });", filename: FILE },
    { code: "const r = Intl.PluralRules('pl');", filename: FILE },
    { code: "const c = a.localeCompare(b, 'pl');", filename: FILE },
    // A code-point comparison is what a sort of machine keys wants.
    { code: 'const c = a < b ? -1 : a > b ? 1 : 0;', filename: FILE },
    // A spread may carry the locale: the argument list is opaque.
    { code: 'const f = new Intl.NumberFormat(...args);', filename: FILE },
    { code: 'const c = a.localeCompare(...args);', filename: FILE },
    // Not the policed methods or constructors.
    { code: "const s = obj['toLocaleString']();", filename: FILE },
    { code: "const l = new Intl.Locale('pl-PL');", filename: FILE },
    { code: 'const l = Intl.getCanonicalLocales();', filename: FILE },
    { code: 'const s = toLocaleString();', filename: FILE },
    { code: 'const f = new Foo.NumberFormat();', filename: FILE },
    // Reading the runtime default on purpose.
    { code: 'const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;', filename: FILE },
    { code: 'const l = new Intl.NumberFormat().resolvedOptions().locale;', filename: FILE },
    // A locally shadowed `Intl` is not the global.
    { code: 'const Intl = makeIntl(); const f = new Intl.NumberFormat();', filename: FILE },
    { code: 'function f(Intl) { return new Intl.NumberFormat(); }', filename: FILE },
    { code: "const { NumberFormat } = other; new NumberFormat();", filename: FILE },
    // A local `globalThis`, a `let` destructure, or an `Intl` shadowed where it is destructured.
    { code: 'const globalThis = make(); const f = new globalThis.Intl.NumberFormat();', filename: FILE },
    { code: 'let { NumberFormat } = Intl; new NumberFormat();', filename: FILE },
    { code: 'function g(Intl) { const { NumberFormat } = Intl; return new NumberFormat(); }', filename: FILE },
    // Tests and stories are skipped by default.
    { code: 'const s = n.toLocaleString();', filename: 'src/__tests__/time.ts' },
    { code: 'const s = n.toLocaleString();', filename: 'src/lib/time.test.ts' },
    { code: 'const c = a.localeCompare(b);', filename: 'src/ui/Button.stories.tsx' },
    // `allowIn` replaces the default list.
    {
      code: 'const c = a.localeCompare(b);',
      filename: 'tools/verify/baseline.ts',
      options: [{ allowIn: ['**/tools/**'] }],
    },
  ],
  invalid: [
    {
      code: 'const s = n.toLocaleString(void 0);',
      filename: FILE,
      errors: [{ messageId: 'toLocaleWithoutLocale' }],
    },
    {
      code: 'const f = new globalThis.Intl.NumberFormat();',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'NumberFormat' } }],
    },
    {
      code: 'const { NumberFormat } = Intl; const f = new NumberFormat();',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'NumberFormat' } }],
    },
    {
      code: 'const { DateTimeFormat: Fmt } = Intl; const f = Fmt(undefined);',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'DateTimeFormat' } }],
    },
    {
      // Only an immediate `.resolvedOptions()` is exempt; a formatter kept in a variable is not.
      code: 'const f = new Intl.DateTimeFormat(); f.format(d);',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'DateTimeFormat' } }],
    },
    {
      code: 'const s = n.toLocaleString();',
      filename: FILE,
      errors: [{ messageId: 'toLocaleWithoutLocale', data: { method: 'toLocaleString' } }],
    },
    {
      code: 'const s = d.toLocaleDateString();',
      filename: FILE,
      errors: [{ messageId: 'toLocaleWithoutLocale', data: { method: 'toLocaleDateString' } }],
    },
    {
      code: 'const s = d?.toLocaleTimeString();',
      filename: FILE,
      errors: [{ messageId: 'toLocaleWithoutLocale', data: { method: 'toLocaleTimeString' } }],
    },
    {
      // An explicit `undefined` is the default spelled out.
      code: 'const s = d.toLocaleTimeString(undefined, { hour: "2-digit" });',
      filename: FILE,
      errors: [{ messageId: 'toLocaleWithoutLocale', data: { method: 'toLocaleTimeString' } }],
    },
    {
      code: 'const f = new Intl.NumberFormat();',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'NumberFormat' } }],
    },
    {
      code: 'const f = new Intl.DateTimeFormat(undefined, { timeZone: "Europe/Warsaw" });',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'DateTimeFormat' } }],
    },
    {
      code: 'const f = Intl.Collator();',
      filename: FILE,
      errors: [{ messageId: 'intlWithoutLocale', data: { name: 'Collator' } }],
    },
    {
      code: 'rows.sort((a, b) => a.id.localeCompare(b.id));',
      filename: FILE,
      errors: [{ messageId: 'localeCompareWithoutLocale' }],
    },
    {
      code: 'const c = a.localeCompare(b, undefined, { numeric: true });',
      filename: FILE,
      errors: [{ messageId: 'localeCompareWithoutLocale' }],
    },
    {
      // A custom `allowIn` replaces the test default, so a test file is checked.
      code: 'const s = n.toLocaleString();',
      filename: 'src/lib/time.test.ts',
      options: [{ allowIn: ['**/tools/**'] }],
      errors: [{ messageId: 'toLocaleWithoutLocale' }],
    },
  ],
});
