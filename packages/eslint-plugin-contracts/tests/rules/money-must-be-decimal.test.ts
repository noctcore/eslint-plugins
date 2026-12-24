import { ruleTester } from '@noctcore/eslint-test-utils';

import { moneyMustBeDecimalRule } from '../../src/rules/money-must-be-decimal';

ruleTester.run('money-must-be-decimal', moneyMustBeDecimalRule, {
  valid: [
    // Money name but typed as the domain money type: the desired shape.
    { code: 'const total: Decimal = sum;' },
    { code: 'class Invoice { total: Decimal; }' },
    // Non-money names typed as number are fine.
    { code: 'const count: number = 3;' },
    { code: 'const userName: string = "x";' },
    { code: 'class Widget { quantity: number; }' },
    // Money name but UNTYPED: must NOT flag (no annotation to inspect).
    { code: 'let total = 0;' },
    { code: 'class Cart { total = 0; }' },
    // Money name with a numeric-literal initializer but no annotation. The
    // initializer branch is intentionally NOT implemented (would catch
    // accumulators), so this stays valid.
    { code: 'const x = { total: 5 };' },
    { code: 'const balance = 100;' },
    // Interface / type-literal members are intentionally out of scope.
    { code: 'interface Payment { amount: number; }' },
    { code: 'type Progress = { total: number; transferred: number };' },
    // Allowlisted file by path suffix is skipped entirely.
    {
      code: 'class Legacy { total: number; }',
      options: [{ allowedFiles: ['apps/api/src/legacy/legacy.service.ts'] }],
      filename: 'apps/api/src/legacy/legacy.service.ts',
    },
    // The same exemption under the standard `allowIn` name (`allowedFiles` is its deprecated alias).
    {
      code: 'class Legacy { total: number; }',
      options: [{ allowIn: ['apps/api/src/legacy/legacy.service.ts'] }],
      filename: 'apps/api/src/legacy/legacy.service.ts',
    },
    // A plain path still matches as a suffix of an absolute filename.
    {
      code: 'class Legacy { total: number; }',
      options: [{ allowedFiles: ['apps/api/src/legacy/legacy.service.ts'] }],
      filename: '/repo/apps/api/src/legacy/legacy.service.ts',
    },
    // A glob skips a whole directory.
    {
      code: 'class Legacy { total: number; }',
      options: [{ allowedFiles: ['**/legacy/**'] }],
      filename: '/repo/apps/api/src/legacy/totals.ts',
    },
    // Custom fieldPatterns that do not match the field name leave it valid.
    {
      code: 'class Order { total: number; }',
      options: [{ fieldPatterns: ['amount', 'price'] }],
    },
    // A Stripe-style integer amount in minor units, declared as such.
    {
      code: 'class PaymentIntent { amount: number; }',
      options: [{ minorUnitPatterns: ['^amount$'] }],
    },
    {
      code: 'const unitAmount: number = 1999;',
      options: [{ minorUnitPatterns: ['^amount$', '^unitAmount$'] }],
    },
    // A suffix convention exempts every field that carries it, case-insensitively.
    {
      code: 'class Charge { amountCents: number; totalInCents: number; }',
      options: [{ minorUnitPatterns: ['cents$'] }],
    },
    // Counts and pagination totals are not money.
    { code: 'class PageMetaDto { total: number; totalPages: number; }' },
    { code: 'const totalCount: number = rows.length;' },
    { code: 'class Search { priceIndex: number; total_items: number; }' },
    { code: 'interface PaginatedResult { total: number }', options: [{ checkTypeMembers: true }] },
    // A count under zod too.
    { code: 'const Page = z.object({ total: z.number(), totalPages: z.number() });' },
    // Not under z.object, or zod checks turned off.
    { code: 'const config = { amount: z.number() };' },
    { code: 'const Invoice = z.object({ amount: z.number() });', options: [{ checkZod: false }] },
    // Parameters and type members stay opt-in.
    { code: 'function pay(amount: number, price: number | null) {}' },
    // Whole numbers by their mark or name, and totals that are not money.
    { code: "const Invoice = z.object({ amount: z.number().int().nonnegative() });" },
    { code: "const Invoice = z.object({ price: z.number().positive().int().nullable() });" },
    { code: "class Booking { @IsInt() price: number; }" },
    { code: "class Booking { @IsOptional() @IsInt({ message: 'x' }) price?: number; }" },
    { code: "const Payment = z.object({ amount_paid: z.number(), amount_total: z.number(), amount_off: z.number(), unit_amount: z.number() });" },
    { code: "const Progress = z.object({ completed: z.number(), total: z.number() });" },
    { code: "const Stats = z.object({ additions: z.number(), deletions: z.number(), total: z.number() });" },
    { code: "let total: number = 0; for (const part of parts) total += part.length;" },
    { code: "const total: number = 5;" },
    { code: "class Invoice { total: number; }" },
    { code: "type Progress = { total: number; done: number };", options: [{ checkTypeMembers: true }] },
    { code: "class Stats { totalUsage: number; totalHeight: number; totaltime: number; totalConflicts: number; totalSize: number; total_time: number; }" },
  ],
  invalid: [
    // An allowlist entry matches at a directory boundary, not inside a file name.
    {
      code: 'class Cart { totalAmount: number; }',
      options: [{ allowedFiles: ['totals.ts'] }],
      filename: '/repo/src/subtotals.ts',
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // A money key typed z.number() in a schema.
    {
      code: 'const Invoice = z.object({ amount: z.number(), note: z.string() });',
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    {
      code: 'const Invoice = v.object({ grandTotal: v.number().positive() });',
      options: [{ zodIdentifiers: ['v'] }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // Opt-in: interface members and parameters.
    {
      code: 'interface Invoice { amount: number }',
      options: [{ checkTypeMembers: true }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    {
      code: 'function pay(amount: number, price: number | null, count: number) {}',
      options: [{ checkParameters: true }],
      errors: [{ messageId: 'moneyMustBeDecimal' }, { messageId: 'moneyMustBeDecimal' }],
    },
    // An optional number is still a number.
    {
      code: 'class Invoice { discountAmount: number | undefined; }',
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // The canonical case: a class property named like money, typed number.
    {
      code: 'class Invoice { currency: string; total: number; }',
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // Annotated variable declarator named like money, typed number.
    {
      code: 'const amount: number = 5;',
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // Other default-pattern money names.
    {
      code: 'class Invoice { price: number; }',
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    {
      code: 'class LineItem { cost: number; balance: number; }',
      errors: [{ messageId: 'moneyMustBeDecimal' }, { messageId: 'moneyMustBeDecimal' }],
    },
    // Custom fieldPatterns can flag a name the default pattern would miss.
    {
      code: 'class Tx { discount: number; }',
      options: [{ fieldPatterns: ['discount'] }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // An anchored minor-unit pattern exempts only the field it names.
    {
      code: 'class Invoice { amount: number; totalAmount: number; }',
      options: [{ minorUnitPatterns: ['^amount$'] }],
      errors: [{ messageId: 'moneyMustBeDecimal', line: 1, column: 33 }],
    },
    // An empty list exempts nothing: the default behaviour.
    {
      code: 'class PaymentIntent { amount: number; }',
      options: [{ minorUnitPatterns: [] }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // A minor-unit pattern does not widen what counts as money: `discount` is
    // still only flagged because a custom fieldPatterns names it.
    {
      code: 'class Tx { discount: number; discountCents: number; }',
      options: [{ fieldPatterns: ['discount'], minorUnitPatterns: ['cents$'] }],
      errors: [{ messageId: 'moneyMustBeDecimal', column: 12 }],
    },
    // Custom decimalType flows into the message data.
    {
      code: 'const totalPrice: number = 5;',
      options: [{ decimalType: 'Money' }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // A money sibling, another money word, or no integer mark.
    ...[
      "class Invoice { price: Decimal; total: number; }",
      "const Invoice = z.object({ currency: z.string(), total: z.number() });",
      "const Order = z.object({ total: z.number(), subtotalLabel: z.string(), tax_rate: z.string() });",
      "const grandTotal: number = 5;",
      "class Invoice { subTotal: Decimal; total: number; }",
      "class Invoice { sub_total: Decimal; total: number; }",
      "class Invoice { grandTotal: Decimal; total: number; }",
      "const Invoice = z.object({ subTotal: z.string(), total: z.number() });",
      "class Invoice { taxes: Decimal; total: number; }",
      "class Invoice { discounts: Decimal; total: number; }",
      "class Invoice { balances: string; total: number; }",
      "class Invoice { currencies: string[]; total: number; }",
      "class Invoice { subtotals: string; total: number; }",
      "class Invoice { grandTotals: string; total: number; }",
      "class Invoice { vats: string; total: number; }",
      "class Plan { totalUsageFee: number; }",
      "class Plan { totalUsageCharge: number; }",
      "class Plan { total_usage_charges: number; }",
      "class Plan { totalUsageUsd: number; }",
      "class Plan { totalUsageEUR: number; }",
      "class Plan { total_time_gbp: number; }",
      "class Plan { totalTimeDiscount: number; }",
      "const Plan = z.object({ total_usage_tax: z.number() });",
      "const totalAmount: number = 5;",
      "const totalTimeCost: number = 5;",
      "const Invoice = z.object({ amount: z.number() });",
      "class Booking { @IsNumber() price: number; }",
    ].map((code) => ({ code, errors: [{ messageId: 'moneyMustBeDecimal' as const }] })),
    // Setting `minorUnitPatterns` replaces the default names.
    {
      code: 'class Charge { amount_paid: number; }',
      options: [{ minorUnitPatterns: ['cents$'] }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
    // A money parameter beside a bare `total`.
    {
      code: 'function pay(total: number, currency: string) {}',
      options: [{ checkParameters: true }],
      errors: [{ messageId: 'moneyMustBeDecimal' }],
    },
  ],
});
