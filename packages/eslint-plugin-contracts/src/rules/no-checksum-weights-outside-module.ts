import { fileMatchesAnyGlob, resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'no-checksum-weights-outside-module';

export interface ChecksumWeightVector {
  /** Name shown in the report, such as `PESEL`. */
  readonly name: string;
  /** The weights, in order. */
  readonly weights: readonly number[];
}

export interface NoChecksumWeightsOutsideModuleOptions {
  /** Weight vectors to police. Replaces the default list. */
  readonly vectors?: readonly ChecksumWeightVector[];
  /** Globs of files that may hold the vectors (the one validators module). Replaces the default list. */
  readonly allowIn?: readonly string[];
}

type RuleOptions = [NoChecksumWeightsOutsideModuleOptions];
type MessageIds = 'checksumWeights';

/*
 * The weights of an identifier checksum (a national ID number, a tax number)
 * are a fixed, distinctive sequence. A second copy of one in application code
 * is almost always a second validator, and the two drift apart. This reports an
 * array literal whose elements are numeric literals equal, in order, to a
 * configured vector, in any file outside `allowIn`.
 *
 * Only an exact match counts: a spread, a hole, a non-numeric element or a
 * computed value never matches, and neither does an array of another length or
 * order. The defaults are the public weights of the Polish PESEL, NIP and REGON
 * (9 digits) numbers.
 */
const DEFAULT_VECTORS: readonly ChecksumWeightVector[] = [
  { name: 'PESEL', weights: [1, 3, 7, 9, 1, 3, 7, 9, 1, 3] },
  { name: 'NIP', weights: [6, 5, 7, 2, 3, 4, 5, 6, 7] },
  { name: 'REGON', weights: [8, 9, 2, 3, 4, 5, 6, 7] },
];

// Tests assert on the vectors on purpose; the rule is about what ships.
const DEFAULT_ALLOW_IN: readonly string[] = ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    vectors: {
      type: 'array',
      description:
        'Weight vectors to report, each a name and its weights in order. Replaces the defaults (PESEL, NIP, REGON).',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'weights'],
        properties: {
          name: { type: 'string', minLength: 1 },
          weights: { type: 'array', items: { type: 'number' }, minItems: 2 },
        },
      },
    },
    allowIn: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description:
        'Globs of files that may hold the vectors, usually the one validators module. Replaces the default list of test and spec files.',
    },
  },
};

/** The value of a numeric literal, with a leading `-` or `+`, else null. */
function numericValue(node: TSESTree.Node): number | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'number') {
    return node.value;
  }
  if (
    node.type === AST_NODE_TYPES.UnaryExpression &&
    (node.operator === '-' || node.operator === '+')
  ) {
    const inner = numericValue(node.argument);
    return inner === null ? null : node.operator === '-' ? -inner : inner;
  }
  return null;
}

/** The numeric values of an array literal, or null when any element is not a plain numeric literal. */
function literalNumbers(node: TSESTree.ArrayExpression): number[] | null {
  const values: number[] = [];
  for (const element of node.elements) {
    const value = element === null ? null : numericValue(element);
    if (value === null) {
      return null;
    }
    values.push(value);
  }
  return values;
}

export const noChecksumWeightsOutsideModuleRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Report an array literal equal to an identifier checksum weight vector (PESEL, NIP, REGON by default) outside the module that owns the validators.',
    },
    schema: [optionSchema],
    messages: {
      checksumWeights:
        'These are the {{name}} checksum weights. Import the validator from the module that owns it instead of keeping a second copy that can drift.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const allowIn = resolveAllowIn(options, [], DEFAULT_ALLOW_IN);
    if (fileMatchesAnyGlob(context.filename, allowIn, context.cwd)) {
      return {};
    }
    const vectors = options.vectors ?? DEFAULT_VECTORS;
    if (vectors.length === 0) {
      return {};
    }

    return {
      ArrayExpression(node): void {
        const values = literalNumbers(node);
        if (values === null) {
          return;
        }
        const match = vectors.find(
          (vector) =>
            vector.weights.length === values.length &&
            vector.weights.every((weight, index) => weight === values[index]),
        );
        if (match !== undefined) {
          context.report({ node, messageId: 'checksumWeights', data: { name: match.name } });
        }
      },
    };
  },
});
