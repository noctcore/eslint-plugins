import { resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { isAllowlisted } from '../utils/allowlist';
import {
  exemptFunctionsFor,
  type FunctionExemption,
  functionExemptionsSchema,
  isInExemptFunction,
} from '../utils/function-exemptions';
import { matchDelegateCall } from '../utils/prisma-delegate-call';
import { staticKeyName } from '../utils/prisma-nested-write';
import {
  type ReceiverOptions,
  nameListSchema,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { resolveObjectLiteral } from '../utils/prisma-where';

const RULE_NAME = 'findmany-requires-bound';

export interface FindmanyRequiresBoundOptions
  extends Pick<ReceiverOptions, 'receiverPattern' | 'clientProperties' | 'txRootNames'> {
  /**
   * Regular expression sources (case-sensitive) a `where` field must match for
   * a scalar equality on it to bound the read: the primary key and the foreign
   * keys that point at a parent row.
   */
  readonly boundFieldPatterns?: readonly string[];
  /**
   * Field names that match `boundFieldPatterns` but do not bound a read, such
   * as a tenant column that every row of a tenant shares.
   */
  readonly nonBoundingFields?: readonly string[];
  /** Globs of files whose `findMany` calls are deliberate whole-table reads. */
  readonly allowIn?: readonly string[];
  /** Named functions, in matching files, whose `findMany` calls are deliberate whole-table reads. */
  readonly allowInFunctions?: readonly FunctionExemption[];
}

type RuleOptions = [FindmanyRequiresBoundOptions];
type MessageIds = 'unboundedFindMany';

/*
 * A `findMany` with no `take` returns every row its `where` matches, and the
 * count of those rows is decided by production data, not by the code. A list
 * that held 40 rows when it was written holds 400,000 a year later, and the
 * endpoint that loads it into memory slows down and then falls over.
 *
 * A read is bounded when its argument object carries `take`, or when its
 * `where` pins a parent row: a scalar equality on a field that matches
 * `boundFieldPatterns` (default: `id` and any name ending in `Id`), at the top
 * level of the `where` or under `AND`. `{ invoiceId }` returns one invoice's
 * lines, which is as many as the invoice has, not as many as the table has.
 *
 * Without a schema the rule cannot know which fields really are foreign keys,
 * so the pattern is a name heuristic and the options tune it.
 *
 * Not bounds: an `in` list (it is as long as the caller made it), `OR` and
 * `NOT` branches (one unbounded branch unbounds the read), a `null` id (every
 * root row), any other operator on an id field, and a relation filter
 * (`{ invoice: { customerId } }`), which the rule does not read into.
 *
 * Opaque input is not reported: an argument object, a `where` or a spread that
 * does not resolve to an object literal in one hop may carry the bound, and a
 * guess either way would be wrong half the time. A missing argument object is
 * the opposite case and is reported, since it provably reads every row.
 *
 * Deliberate whole-table reads (a reference table, a nightly full scan) are
 * exempted by file (`allowIn`) or by function (`allowInFunctions`), never by
 * an inline comment.
 */
const FIND_MANY: ReadonlySet<string> = new Set(['findMany']);

const DEFAULT_BOUND_FIELD_PATTERNS: readonly string[] = ['^id$', 'Id$'];
const DEFAULT_NON_BOUNDING_FIELDS: readonly string[] = [];
const DEFAULT_ALLOW_IN: readonly string[] = [];
const DEFAULT_ALLOW_IN_FUNCTIONS: readonly FunctionExemption[] = [];

/** Cheap blowup guard on nested `AND`s. */
const MAX_DEPTH = 8;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    boundFieldPatterns: nameListSchema,
    nonBoundingFields: nameListSchema,
    allowIn: nameListSchema,
    allowInFunctions: functionExemptionsSchema,
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

/** What reading a node told the rule. */
type Verdict = 'bounded' | 'unbounded' | 'opaque';

interface IBoundContext {
  readonly scope: TSESLint.Scope.Scope;
  readonly isBoundField: (name: string) => boolean;
}

function combine(verdicts: readonly Verdict[]): Verdict {
  if (verdicts.includes('bounded')) {
    return 'bounded';
  }
  return verdicts.includes('opaque') ? 'opaque' : 'unbounded';
}

/**
 * True when a field's value is a scalar equality: a value, or `{ equals: value }`.
 * An awaited value, and a logical or conditional whose every arm is a scalar,
 * count too (`await getOwnerId()`, `a ?? b`, `cond ? a : b`).
 */
function isScalarEquality(value: TSESTree.Node): boolean {
  if (value.type === AST_NODE_TYPES.Literal) {
    return value.value !== null;
  }
  if (value.type === AST_NODE_TYPES.ObjectExpression) {
    return value.properties.some(
      (property) =>
        property.type === AST_NODE_TYPES.Property &&
        staticKeyName(property) === 'equals' &&
        isScalarEquality(property.value),
    );
  }
  if (value.type === AST_NODE_TYPES.Identifier) {
    return value.name !== 'undefined';
  }
  if (value.type === AST_NODE_TYPES.AwaitExpression) {
    return isScalarEquality(value.argument);
  }
  // `a ?? b`, `a || b`, `cond ? a : b`: a scalar when every arm is one.
  if (value.type === AST_NODE_TYPES.LogicalExpression) {
    return isScalarEquality(value.left) && isScalarEquality(value.right);
  }
  if (value.type === AST_NODE_TYPES.ConditionalExpression) {
    return isScalarEquality(value.consequent) && isScalarEquality(value.alternate);
  }
  return (
    value.type === AST_NODE_TYPES.MemberExpression ||
    value.type === AST_NODE_TYPES.CallExpression ||
    value.type === AST_NODE_TYPES.TemplateLiteral ||
    value.type === AST_NODE_TYPES.TSNonNullExpression ||
    value.type === AST_NODE_TYPES.TSAsExpression
  );
}

/** Whether a `where` object (or an `AND` operand) pins a parent row. */
function whereVerdict(node: TSESTree.Node, ctx: IBoundContext, depth: number): Verdict {
  if (depth > MAX_DEPTH) {
    return 'opaque';
  }
  if (node.type === AST_NODE_TYPES.ArrayExpression) {
    // `AND: [...]`: any one operand that bounds the read bounds all of it.
    return combine(
      node.elements.map((element) =>
        element === null || element.type === AST_NODE_TYPES.SpreadElement
          ? 'opaque'
          : whereVerdict(element, ctx, depth + 1),
      ),
    );
  }
  const object = resolveObjectLiteral(node, ctx.scope);
  if (object === null) {
    return 'opaque';
  }
  return combine(
    object.properties.map((property): Verdict => {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        return whereVerdict(property.argument, ctx, depth + 1);
      }
      const key = staticKeyName(property);
      if (key === null) {
        return 'opaque';
      }
      if (key === 'AND') {
        return whereVerdict(property.value, ctx, depth + 1);
      }
      return ctx.isBoundField(key) && isScalarEquality(property.value) ? 'bounded' : 'unbounded';
    }),
  );
}

/** Whether the call's argument object carries `take` or a bounding `where`. */
function argsVerdict(node: TSESTree.Node, ctx: IBoundContext, depth: number): Verdict {
  const args = resolveObjectLiteral(node, ctx.scope);
  if (args === null || depth > MAX_DEPTH) {
    return 'opaque';
  }
  return combine(
    args.properties.map((property): Verdict => {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        return argsVerdict(property.argument, ctx, depth + 1);
      }
      const key = staticKeyName(property);
      if (key === 'take') {
        return 'bounded';
      }
      if (key === 'where') {
        return whereVerdict(property.value, ctx, 0);
      }
      return key === null ? 'opaque' : 'unbounded';
    }),
  );
}

export const findmanyRequiresBoundRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a Prisma `findMany` to carry `take` or a scalar equality on a parent id in its `where`, so the rows it returns are bounded by the code and not by how large the table has grown.',
    },
    schema: [optionSchema],
    messages: {
      unboundedFindMany:
        '`{{model}}.findMany` has no `take` and no parent id in its `where`, so it returns every matching row however large the table grows. Add `take` (and page with a cursor), filter by a parent id, or list a deliberate whole-table read in `allowIn` or `allowInFunctions`.',
    },
  },
  defaultOptions: [
    {
      boundFieldPatterns: [...DEFAULT_BOUND_FIELD_PATTERNS],
      nonBoundingFields: [...DEFAULT_NON_BOUNDING_FIELDS],
      allowInFunctions: [...DEFAULT_ALLOW_IN_FUNCTIONS],
    },
  ],
  create(context, [options]) {
    if (isAllowlisted(context.filename, resolveAllowIn(options, [], DEFAULT_ALLOW_IN), context.cwd)) {
      return {};
    }
    const exemptFunctions = exemptFunctionsFor(
      context.filename,
      options.allowInFunctions ?? DEFAULT_ALLOW_IN_FUNCTIONS,
      context.cwd,
    );
    const receivers = resolveReceiverOptions(options);
    const patterns = (options.boundFieldPatterns ?? DEFAULT_BOUND_FIELD_PATTERNS).map(
      (source) => new RegExp(source, 'u'),
    );
    const nonBounding = new Set(options.nonBoundingFields ?? DEFAULT_NON_BOUNDING_FIELDS);
    const isBoundField = (name: string): boolean =>
      !nonBounding.has(name) && patterns.some((pattern) => pattern.test(name));

    return {
      CallExpression(node): void {
        const call = matchDelegateCall(node, FIND_MANY, receivers);
        if (call === null) {
          return;
        }
        const arg = node.arguments[0];
        const verdict =
          arg === undefined
            ? 'unbounded'
            : argsVerdict(arg, { scope: context.sourceCode.getScope(node), isBoundField }, 0);
        if (verdict !== 'unbounded' || isInExemptFunction(node, exemptFunctions)) {
          return;
        }
        context.report({ node, messageId: 'unboundedFindMany', data: { model: call.model } });
      },
    };
  },
});
