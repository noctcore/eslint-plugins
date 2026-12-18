import { AST_NODE_TYPES, fileMatchesAnyGlob, type TSESTree } from '@noctcore/eslint-utils';

import { createRule } from '../createRule';
import {
  allowInSchema,
  calendarHint,
  calendarModuleSchema,
  calledMethod,
  constInitializer,
  isDateStaticCall,
  numberValue,
  unwrap,
} from '../utils/dates';

const RULE_NAME = 'calendar-math-via-shared';

/** The shapes this rule can check, each switched on through `checks`. */
const CHECKS = ['utcAccessor', 'dateUtc', 'setMonth', 'msPerDay'] as const;
type Check = (typeof CHECKS)[number];

export interface CalendarMathViaSharedOptions {
  /** Globs of the files exempt from the rule: the calendar module itself. */
  readonly allowIn?: readonly string[];
  /** The shapes to report. */
  readonly checks?: readonly Check[];
  /** Import path of the calendar module, named in the message. */
  readonly calendarModule?: string;
  /** Also report whole numbers of days (a week, `604_800_000`), not only exactly one day. */
  readonly multiplesOfDay?: boolean;
}

type RuleOptions = [CalendarMathViaSharedOptions];
type MessageIds = 'handRolledCalendarMath' | 'msPerDay';

/*
 * Calendar arithmetic has edges every hand-rolled copy re-derives on its own:
 * a month added to 31 January, a day added across a daylight saving change, the
 * day an instant falls on just after midnight, an end date that is exclusive.
 * The UTC accessors are the correct tools, which is why copies of them spread:
 * each one looks right in isolation, and two of them disagree on an edge
 * nobody tested. The answers belong in one module with one set of tests, and
 * this rule keeps the arithmetic there.
 *
 * - `getUTC*` / `setUTC*` and `Date.UTC()` are the building blocks of day
 *   arithmetic;
 * - `setMonth` overflows (31 January plus one month is 3 March) in any zone;
 * - `86_400_000`, or `24 * 60 * 60 * 1000` in any order, assumes every day is
 *   24 hours long, which is false twice a year wherever clocks change.
 *
 * `msPerDay` reads values, not spelling: a number or BigInt literal, under any
 * cast, or a same-file `const` whose own value is known, is a factor; a `*`
 * chain whose known factors multiply to a day, and a chain of divisions by
 * such values (`ms / 1000 / 60 / 60 / 24`), are reported. A same-file constant
 * that is a day by itself is reported where it is defined, once, not at each
 * use. Not followed, because the rule has no types: a factor imported from
 * another module, a `let`, a parameter or a property. Seconds per day
 * (`24 * 60 * 60`) is no day in milliseconds and is left alone.
 *
 * The rule is syntactic: methods are matched by name on any receiver, and the
 * calendar module goes in `allowIn`.
 */

const UTC_ACCESSOR = /^(?:get|set)UTC[A-Z]/u;
const MS_PER_DAY = 86_400_000;

/** How the call reads in the message for the call checks, or null. */
function calendarCall(node: TSESTree.CallExpression, checks: ReadonlySet<Check>): string | null {
  if (checks.has('dateUtc') && isDateStaticCall(node, 'UTC')) return 'Date.UTC()';
  const method = calledMethod(node);
  if (method === null) return null;
  if (checks.has('utcAccessor') && UTC_ACCESSOR.test(method)) return `.${method}()`;
  if (checks.has('setMonth') && method === 'setMonth') return '.setMonth()';
  return null;
}

type Binary = TSESTree.BinaryExpression;

function isBinary(node: TSESTree.Node | undefined, operator: '*' | '/'): node is Binary {
  return node?.type === AST_NODE_TYPES.BinaryExpression && node.operator === operator;
}

/** The node a value sits in once the casts around it are looked through. */
function parentBeyondCasts(node: TSESTree.Node): TSESTree.Node | undefined {
  let parent: TSESTree.Node | undefined = node.parent;
  while (
    parent?.type === AST_NODE_TYPES.TSAsExpression ||
    parent?.type === AST_NODE_TYPES.TSNonNullExpression ||
    parent?.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    parent?.type === AST_NODE_TYPES.TSTypeAssertion
  ) {
    parent = parent.parent;
  }
  return parent;
}

/** The value of a number or BigInt literal, or null for anything else. */
function literalValue(node: TSESTree.Node): number | null {
  if (node.type !== AST_NODE_TYPES.Literal) return null;
  if (typeof node.value === 'number') return node.value;
  return typeof node.value === 'bigint' ? Number(node.value) : null;
}

/** Every operand of a multiplication, however it is grouped or cast: `a * (b * c)` is three. */
function factorsOf(node: TSESTree.Node): TSESTree.Node[] {
  const inner = unwrap(node);
  if (!isBinary(inner, '*')) return [inner];
  return [...factorsOf(inner.left), ...factorsOf(inner.right)];
}

/** The divisors of `x / a / b / c`, which parses as `((x / a) / b) / c`. */
function divisorsOf(node: Binary): TSESTree.Node[] {
  const divisors: TSESTree.Node[] = [];
  let current: TSESTree.Node = node;
  while (isBinary(current, '/')) {
    divisors.push(unwrap(current.right));
    current = unwrap(current.left);
  }
  return divisors;
}

/** The product of the values that are known, or null when none is. */
function productOf(values: readonly (number | null)[]): number | null {
  let product: number | null = null;
  for (const value of values) {
    if (value !== null) product = (product ?? 1) * value;
  }
  return product;
}

export const calendarMathViaSharedRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow hand-rolled calendar arithmetic (`getUTC*` / `setUTC*`, `Date.UTC()`, `setMonth`, and milliseconds-per-day constants) outside the calendar module listed in `allowIn`.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          allowIn: allowInSchema,
          checks: {
            type: 'array',
            items: { type: 'string', enum: [...CHECKS] },
            uniqueItems: true,
            description:
              'The shapes to report: `utcAccessor`, `dateUtc`, `setMonth` and `msPerDay`. Defaults to all four.',
          },
          calendarModule: calendarModuleSchema,
          multiplesOfDay: {
            type: 'boolean',
            description:
              'Also report a whole number of days written in milliseconds (`7 * 24 * 60 * 60 * 1000`, `604_800_000`), not only exactly one day. Defaults to false.',
          },
        },
      },
    ],
    messages: {
      handRolledCalendarMath:
        'Hand-rolled calendar arithmetic: `{{call}}`. Every copy re-derives the month-end and midnight edges on its own, outside the calendar module and its tests. {{hint}}',
      msPerDay:
        '`{{text}}` treats a day as 24 hours, which it is not on the two days a year clocks change. Add or compare calendar days through the calendar module. {{hint}}',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    if (fileMatchesAnyGlob(context.filename, options.allowIn ?? [], context.cwd)) return {};

    const checks: ReadonlySet<Check> = new Set(options.checks ?? CHECKS);
    const hint = calendarHint(options.calendarModule);

    const multiples = options.multiplesOfDay === true;
    /** True when `ms` is a day, or with `multiplesOfDay` a whole number of them. */
    const isDays = (ms: number | null): ms is number =>
      ms !== null &&
      Number.isFinite(ms) &&
      ms > 0 &&
      (multiples ? ms % MS_PER_DAY === 0 : ms === MS_PER_DAY);

    const reportMsPerDay = (node: TSESTree.Node): void => {
      const text = context.sourceCode.getText(node);
      context.report({ node, messageId: 'msPerDay', data: { text, hint } });
    };

    /** What each same-file constant is worth, by its initializer: a chain of them is read once. */
    const resolved = new Map<TSESTree.Node, number | null>();
    const resolving = new Set<TSESTree.Node>();

    /**
     * The value of a literal, of a product whose every factor has one, or of a
     * same-file `const` initialised with either. Null for anything else.
     */
    const knownValue = (node: TSESTree.Node): number | null => {
      const inner = unwrap(node);
      const literal = literalValue(inner);
      if (literal !== null) return literal;
      if (isBinary(inner, '*')) {
        const values = factorsOf(inner).map(knownValue);
        return values.includes(null) ? null : productOf(values);
      }
      if (inner.type !== AST_NODE_TYPES.Identifier) return null;
      const initializer = constInitializer(inner, context.sourceCode);
      if (initializer === null) return null;
      if (resolved.has(initializer)) return resolved.get(initializer) ?? null;
      // A constant that reads itself, directly or through others, has no value.
      if (resolving.has(initializer)) return null;
      resolving.add(initializer);
      const value = knownValue(initializer);
      resolving.delete(initializer);
      resolved.set(initializer, value);
      return value;
    };

    /**
     * What an operand counts for in a product or a chain of divisions: its known
     * value, except that a named constant which is a day by itself counts for
     * nothing here. Its definition is where that one is reported.
     */
    const operandValue = (node: TSESTree.Node): number | null => {
      const value = knownValue(node);
      return unwrap(node).type === AST_NODE_TYPES.Identifier && isDays(value) ? null : value;
    };

    return {
      CallExpression(node): void {
        const call = calendarCall(node, checks);
        if (call !== null) {
          context.report({ node, messageId: 'handRolledCalendarMath', data: { call, hint } });
        }
      },
      Literal(node): void {
        // A day written as one number is reported on that number, whatever multiplies it.
        if (checks.has('msPerDay') && isDays(literalValue(node))) reportMsPerDay(node);
      },
      BinaryExpression(node): void {
        if (!checks.has('msPerDay')) return;
        if (node.operator === '*') {
          // Only the outermost multiplication of a chain speaks for it.
          if (isBinary(parentBeyondCasts(node), '*')) return;
          const factors = factorsOf(node);
          // The number literals alone make a day, whatever the other factors are.
          const numbers = factors.map(numberValue).filter((value) => value !== null);
          const literalsMakeADay = numbers.length >= 2 && productOf(numbers) === MS_PER_DAY;
          // A factor that is a day by itself is reported on its own too, so the
          // value-based reading adds nothing beside it.
          const hasDayFactor = factors.some((factor) => isDays(literalValue(factor)));
          if (literalsMakeADay || (!hasDayFactor && isDays(productOf(factors.map(operandValue))))) {
            reportMsPerDay(node);
          }
          return;
        }
        if (node.operator === '/') {
          // Likewise the outermost division: an inner one is its left operand.
          const parent = parentBeyondCasts(node);
          if (isBinary(parent, '/') && unwrap(parent.left) === node) return;
          const values = divisorsOf(node).map(operandValue);
          // A divisor that is a day by itself (a literal, a product) reports itself.
          if (values.some((value) => isDays(value))) return;
          if (isDays(productOf(values))) reportMsPerDay(node);
        }
      },
    };
  },
});
