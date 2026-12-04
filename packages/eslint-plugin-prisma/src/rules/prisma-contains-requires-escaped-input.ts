import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { matchDelegateCall } from '../utils/prisma-delegate-call';
import { PRISMA_DELEGATE_METHODS } from '../utils/prisma-methods';
import { staticKeyName } from '../utils/prisma-nested-write';
import {
  type ReceiverOptions,
  nameListSchema,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { resolveObjectLiteral, staticPropertyName } from '../utils/prisma-where';

const RULE_NAME = 'prisma-contains-requires-escaped-input';

export interface PrismaContainsRequiresEscapedInputOptions
  extends Pick<ReceiverOptions, 'receiverPattern' | 'clientProperties' | 'txRootNames'> {
  /**
   * Functions that escape `%`, `_` and `\` for a LIKE pattern. A call to one,
   * as a bare function or as a method, is an escaped value.
   */
  readonly escapers?: readonly string[];
}

type RuleOptions = [PrismaContainsRequiresEscapedInputOptions];
type MessageIds = 'unescapedTextMatch' | 'unescapedTextMatchNoEscaper';

/*
 * Prisma compiles `contains`, `startsWith` and `endsWith` to a LIKE (ILIKE with
 * `mode: 'insensitive'`), and it passes the value through unchanged: the value
 * is a PATTERN, not text. A user who searches for `_` matches every row, `%`
 * does the same, and `50%_a\b` reaches the database as a pattern of its own.
 * On a search box that is a wrong result set, and on a filter that gates what
 * a caller may see it is a filter bypass.
 *
 * The rule reports the value of one of those operators when it is neither a
 * string literal (or a template with no expressions) nor a call to one of the
 * configured `escapers`. A `const` bound to one of those, one hop away, counts
 * as the same thing.
 *
 * It only reads filters it can tie to Prisma, so a `contains` key on an
 * unrelated object stays silent:
 *   - the `where` of a model-delegate call, and the nested `where` of a
 *     relation under its `include` or `select`;
 *   - an object or array whose type annotation names a Prisma where input
 *     (`const where: Prisma.UserWhereInput = ...`, `satisfies
 *     Prisma.UserWhereInput`, or the return value of a function declared to
 *     return one).
 * Inside those it follows nested objects and arrays (relation filters, `AND`,
 * `OR`, `NOT`), spreads, both arms of a conditional, and one hop of binding
 * resolution, including the objects pushed onto a list the filter names
 * (`and.push({ ... })` then `{ AND: and }`).
 *
 * With no `escapers` configured, every non-literal value is reported: there is
 * no safe call to recognise yet, and the message says to add one.
 */
const OPERATORS: ReadonlySet<string> = new Set(['contains', 'startsWith', 'endsWith']);
const DELEGATE_METHODS: ReadonlySet<string> = new Set(PRISMA_DELEGATE_METHODS);
const LIST_ADDERS: ReadonlySet<string> = new Set(['push', 'unshift']);
const WHERE_TYPE = /Where(?:Unique)?Input$/u;
const DEFAULT_ESCAPERS: readonly string[] = [];

/** Cheap blowup guard; real Prisma filters nest a handful of levels. */
const MAX_DEPTH = 16;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    escapers: nameListSchema,
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

function unwrap(node: TSESTree.Node): TSESTree.Node {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSAsExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    current = current.expression;
  }
  return current;
}

/** True when a type annotation names a Prisma where input, or a list or union of them. */
function isWhereType(type: TSESTree.TypeNode | undefined): boolean {
  if (type === undefined) {
    return false;
  }
  switch (type.type) {
    case AST_NODE_TYPES.TSTypeReference: {
      const name =
        type.typeName.type === AST_NODE_TYPES.TSQualifiedName ? type.typeName.right : type.typeName;
      if (name.type === AST_NODE_TYPES.Identifier && WHERE_TYPE.test(name.name)) {
        return true;
      }
      // `Array<Prisma.UserWhereInput>`, `ReadonlyArray<...>`.
      return (type.typeArguments?.params ?? []).some(isWhereType);
    }
    case AST_NODE_TYPES.TSArrayType:
      return isWhereType(type.elementType);
    case AST_NODE_TYPES.TSTypeOperator:
      return isWhereType(type.typeAnnotation);
    case AST_NODE_TYPES.TSUnionType:
      return type.types.some(isWhereType);
    default:
      return false;
  }
}

export const prismaContainsRequiresEscapedInputRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require the value of `contains`, `startsWith` or `endsWith` in a Prisma filter to be a literal or a call to a configured LIKE escaper. Prisma compiles them to a LIKE, so `%` and `_` in user input match every row.',
      requiresOptions: true,
    },
    schema: [optionSchema],
    messages: {
      unescapedTextMatch:
        'The value of `{{operator}}` is not escaped. Prisma compiles it to a LIKE, so a `%` or `_` in it matches every row. Pass it through {{escapers}}.',
      unescapedTextMatchNoEscaper:
        'The value of `{{operator}}` is not a literal. Prisma compiles it to a LIKE, so a `%` or `_` in it matches every row. Escape it with a function that escapes `%`, `_` and `\\`, and name that function in the `escapers` option.',
    },
  },
  defaultOptions: [{ escapers: [...DEFAULT_ESCAPERS] }],
  create(context, [options]) {
    const receivers = resolveReceiverOptions(options);
    const escaperList = options.escapers ?? DEFAULT_ESCAPERS;
    const escapers = new Set(escaperList);
    const escaperText = escaperList.map((name) => `${name}()`).join(' or ');
    const reported = new Set<TSESTree.Node>();
    const scopeOf = (node: TSESTree.Node): TSESLint.Scope.Scope => context.sourceCode.getScope(node);

    function isEscaperCall(node: TSESTree.Node): boolean {
      if (node.type !== AST_NODE_TYPES.CallExpression) {
        return false;
      }
      const callee = node.callee;
      if (callee.type === AST_NODE_TYPES.Identifier) {
        return escapers.has(callee.name);
      }
      if (callee.type === AST_NODE_TYPES.MemberExpression) {
        const name = staticPropertyName(callee);
        return name !== null && escapers.has(name);
      }
      return false;
    }

    function isStaticOrEscaped(node: TSESTree.Node): boolean {
      const value = unwrap(node);
      if (value.type === AST_NODE_TYPES.Literal) {
        return typeof value.value === 'string';
      }
      if (value.type === AST_NODE_TYPES.TemplateLiteral) {
        return value.expressions.length === 0;
      }
      return isEscaperCall(value);
    }

    /** A literal, an escaper call, or a `const` bound to one. */
    function isSafeValue(node: TSESTree.Node): boolean {
      const value = unwrap(node);
      if (isStaticOrEscaped(value)) {
        return true;
      }
      if (value.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const variable = ASTUtils.findVariable(scopeOf(value), value);
      return (
        variable !== null &&
        variable.defs.length === 1 &&
        variable.defs.some(
          (def) =>
            def.node.type === AST_NODE_TYPES.VariableDeclarator &&
            def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
            def.parent.kind === 'const' &&
            def.node.init !== null &&
            isStaticOrEscaped(def.node.init),
        )
      );
    }

    function checkOperator(property: TSESTree.Property, operator: string): void {
      if (reported.has(property) || isSafeValue(property.value)) {
        return;
      }
      reported.add(property);
      if (escaperList.length === 0) {
        context.report({ node: property, messageId: 'unescapedTextMatchNoEscaper', data: { operator } });
        return;
      }
      context.report({
        node: property,
        messageId: 'unescapedTextMatch',
        data: { operator, escapers: escaperText },
      });
    }

    /** The values a bare identifier stands for: its initializer and what is pushed onto it. */
    function bindingValues(identifier: TSESTree.Identifier): TSESTree.Node[] {
      const variable = ASTUtils.findVariable(scopeOf(identifier), identifier);
      if (variable === null) {
        return [];
      }
      const values: TSESTree.Node[] = [];
      for (const def of variable.defs) {
        if (def.node.type === AST_NODE_TYPES.VariableDeclarator && def.node.init !== null) {
          values.push(def.node.init);
        }
      }
      for (const reference of variable.references) {
        const member = reference.identifier.parent;
        if (
          member.type === AST_NODE_TYPES.MemberExpression &&
          member.object === reference.identifier &&
          LIST_ADDERS.has(staticPropertyName(member) ?? '') &&
          member.parent.type === AST_NODE_TYPES.CallExpression &&
          member.parent.callee === member
        ) {
          values.push(...member.parent.arguments);
        }
      }
      return values;
    }

    /** Walk a filter value, checking every text-match operator in it. */
    function walkFilter(node: TSESTree.Node, depth: number, visited: Set<TSESTree.Node>): void {
      const value = unwrap(node);
      if (depth > MAX_DEPTH || visited.has(value)) {
        return;
      }
      visited.add(value);
      switch (value.type) {
        case AST_NODE_TYPES.ObjectExpression:
          for (const property of value.properties) {
            if (property.type === AST_NODE_TYPES.SpreadElement) {
              walkFilter(property.argument, depth + 1, visited);
              continue;
            }
            const key = staticKeyName(property);
            // A column that happens to be named `contains` is filtered by an object.
            if (key !== null && OPERATORS.has(key) && unwrap(property.value).type !== AST_NODE_TYPES.ObjectExpression) {
              checkOperator(property, key);
            } else {
              walkFilter(property.value, depth + 1, visited);
            }
          }
          break;
        case AST_NODE_TYPES.ArrayExpression:
          for (const element of value.elements) {
            if (element !== null) {
              walkFilter(element.type === AST_NODE_TYPES.SpreadElement ? element.argument : element, depth + 1, visited);
            }
          }
          break;
        case AST_NODE_TYPES.SpreadElement:
          walkFilter(value.argument, depth + 1, visited);
          break;
        case AST_NODE_TYPES.ConditionalExpression:
          walkFilter(value.consequent, depth + 1, visited);
          walkFilter(value.alternate, depth + 1, visited);
          break;
        case AST_NODE_TYPES.LogicalExpression:
          walkFilter(value.left, depth + 1, visited);
          walkFilter(value.right, depth + 1, visited);
          break;
        case AST_NODE_TYPES.Identifier:
          for (const bound of bindingValues(value)) {
            walkFilter(bound, depth + 1, visited);
          }
          break;
        default:
          break;
      }
    }

    /** Walk a delegate argument object: its `where`, and relations under `include` / `select`. */
    function walkArgs(node: TSESTree.Node, depth: number, visited: Set<TSESTree.Node>): void {
      const args = resolveObjectLiteral(unwrap(node), scopeOf(node));
      if (args === null || depth > MAX_DEPTH) {
        return;
      }
      for (const property of args.properties) {
        if (property.type === AST_NODE_TYPES.SpreadElement) {
          walkArgs(property.argument, depth + 1, visited);
          continue;
        }
        const key = staticKeyName(property);
        if (key === 'where') {
          walkFilter(property.value, 0, visited);
        } else if (key === 'include' || key === 'select') {
          const selection = resolveObjectLiteral(unwrap(property.value), scopeOf(property.value));
          for (const relation of selection?.properties ?? []) {
            if (relation.type === AST_NODE_TYPES.Property) {
              walkArgs(relation.value, depth + 1, visited);
            }
          }
        }
      }
    }

    function enclosingFunction(node: TSESTree.Node): TSESTree.FunctionLike | null {
      for (let current = node.parent; current; current = current.parent) {
        if (
          current.type === AST_NODE_TYPES.FunctionDeclaration ||
          current.type === AST_NODE_TYPES.FunctionExpression ||
          current.type === AST_NODE_TYPES.ArrowFunctionExpression
        ) {
          return current;
        }
      }
      return null;
    }

    function returnsWhere(fn: TSESTree.FunctionLike | null): boolean {
      return fn !== null && isWhereType(fn.returnType?.typeAnnotation);
    }

    return {
      CallExpression(node): void {
        const arg = node.arguments[0];
        if (arg === undefined || matchDelegateCall(node, DELEGATE_METHODS, receivers) === null) {
          return;
        }
        walkArgs(arg, 0, new Set());
      },
      VariableDeclarator(node): void {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          isWhereType(node.id.typeAnnotation?.typeAnnotation)
        ) {
          walkFilter(node.id, 0, new Set());
        }
      },
      'TSSatisfiesExpression, TSAsExpression'(
        node: TSESTree.TSSatisfiesExpression | TSESTree.TSAsExpression,
      ): void {
        if (isWhereType(node.typeAnnotation)) {
          walkFilter(node.expression, 0, new Set());
        }
      },
      ReturnStatement(node): void {
        if (node.argument !== null && returnsWhere(enclosingFunction(node))) {
          walkFilter(node.argument, 0, new Set());
        }
      },
      ArrowFunctionExpression(node): void {
        if (node.body.type !== AST_NODE_TYPES.BlockStatement && returnsWhere(node)) {
          walkFilter(node.body, 0, new Set());
        }
      },
    };
  },
});
