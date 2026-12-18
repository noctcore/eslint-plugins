import { enclosingFunction, findVariable, isSelfOrAncestor, unwrapTypeWrappers, walkSome } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { matchDelegateCall } from '../utils/prisma-delegate-call';
import {
  type ReceiverOptions,
  nameListSchema,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { resolveObjectLiteral } from '../utils/prisma-where';

const RULE_NAME = 'cas-where-must-pin-observed-state';

export interface CasWhereMustPinObservedStateOptions extends ReceiverOptions {
  /** Fenced state fields: `state` on any model, or `order.state` on one. */
  readonly fields?: readonly string[];
  /** Optimistic-lock fields: pinning one fences the row as it was read. */
  readonly versionFields?: readonly string[];
  /** Fields that name one row; a where that pins one is a single-row compare-and-swap. */
  readonly keyFields?: readonly string[];
}

type RuleOptions = [CasWhereMustPinObservedStateOptions];
type MessageIds = 'fromSetPredicate';

/*
 * A state transition written as a compare-and-swap,
 * `updateMany({ where: { id, state: { in: FROM_STATES } } })`, looks safe and
 * is not. At READ COMMITTED an UPDATE that blocks on another writer's row lock
 * re-evaluates its WHERE against the row that writer committed. If the new
 * state is also in the set, the update goes through: a transition the code
 * decided against one state (and audited as leaving it) lands on another. The
 * predicate has to pin the state the code read (`state: row.state`), or a
 * version the code read, so a changed row makes the update claim nothing.
 *
 * The rule reports an `updateMany` or `updateManyAndReturn` that pins one row
 * (a `keyFields` entry with a single value) and a configured fenced field to
 * `{ in: X }`, where X is not a value read in this function (a local declared
 * from an awaited call, or built from one), and that pins no `versionFields`
 * entry. A sweep that pins no single row means every row in the set and is
 * left alone.
 *
 * Inert until `fields` names the fenced state fields.
 */
const DEFAULT_VERSION_FIELDS: readonly string[] = ['version'];
const DEFAULT_KEY_FIELDS: readonly string[] = ['id'];
const CAS_METHODS: ReadonlySet<string> = new Set(['updateMany', 'updateManyAndReturn']);
/** How many local hops a value is followed back to the read it came from. */
const MAX_HOPS = 4;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    fields: nameListSchema,
    versionFields: nameListSchema,
    keyFields: nameListSchema,
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

function propertyKey(property: TSESTree.ObjectLiteralElement): string | null {
  if (property.type !== AST_NODE_TYPES.Property || property.computed) {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string'
    ? property.key.value
    : null;
}

function findProperty(object: TSESTree.ObjectExpression, key: string): TSESTree.Property | null {
  for (const property of object.properties) {
    if (property.type === AST_NODE_TYPES.Property && propertyKey(property) === key) {
      return property;
    }
  }
  return null;
}

/** The identifier an expression is rooted at: `rows` for `rows.map(...)`, `row` for `row.state`. */
function rootIdentifier(node: TSESTree.Node): TSESTree.Identifier | null {
  let current = unwrapTypeWrappers(node);
  for (;;) {
    if (current.type === AST_NODE_TYPES.MemberExpression) {
      current = unwrapTypeWrappers(current.object);
    } else if (current.type === AST_NODE_TYPES.CallExpression) {
      current = unwrapTypeWrappers(current.callee);
    } else if (current.type === AST_NODE_TYPES.ChainExpression) {
      current = current.expression;
    } else {
      break;
    }
  }
  return current.type === AST_NODE_TYPES.Identifier ? current : null;
}

export const casWhereMustPinObservedStateRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a single-row `updateMany` compare-and-swap on a configured state field to pin the state the code read, or a version, rather than a set of allowed from-states.',
      requiresOptions: true,
    },
    schema: [optionSchema],
    messages: {
      fromSetPredicate:
        'This `{{method}}` pins `{{field}}` to a set of states, not the state this code read. At READ COMMITTED a blocked update re-checks its where against the row another writer committed, so the transition can land on a state it was never decided against. Pin the observed value (`{{field}}: row.{{field}}`) or a version field.',
    },
  },
  defaultOptions: [
    { fields: [], versionFields: [...DEFAULT_VERSION_FIELDS], keyFields: [...DEFAULT_KEY_FIELDS] },
  ],
  create(context, [options]) {
    const fields = options.fields ?? [];
    if (fields.length === 0) {
      return {};
    }
    const versionFields = new Set(options.versionFields ?? DEFAULT_VERSION_FIELDS);
    const keyFields = new Set(options.keyFields ?? DEFAULT_KEY_FIELDS);
    const receivers = resolveReceiverOptions(options);
    const sourceCode = context.sourceCode;

    const fencedFor = (model: string): string[] =>
      fields.flatMap((entry) => {
        const dot = entry.indexOf('.');
        if (dot === -1) {
          return [entry];
        }
        return entry.slice(0, dot) === model ? [entry.slice(dot + 1)] : [];
      });

    /**
     * True when the value was read in `owner`: rooted at a local of that
     * function declared from an awaited call, directly or through other locals.
     */
    function isObserved(
      node: TSESTree.Node,
      owner: TSESTree.Node | null,
      scope: TSESLint.Scope.Scope,
      hops: number,
    ): boolean {
      const value = unwrapTypeWrappers(node);
      if (value.type === AST_NODE_TYPES.ArrayExpression) {
        return (
          value.elements.length > 0 &&
          value.elements.every(
            (element) =>
              element !== null &&
              isObserved(
                element.type === AST_NODE_TYPES.SpreadElement ? element.argument : element,
                owner,
                scope,
                hops,
              ),
          )
        );
      }
      const root = rootIdentifier(value);
      if (root === null || owner === null || hops > MAX_HOPS) {
        return false;
      }
      const variable = findVariable(scope, root);
      return (
        variable !== null &&
        variable.defs.some((def) => {
          if (
            def.node.type !== AST_NODE_TYPES.VariableDeclarator ||
            def.node.init === null ||
            !isSelfOrAncestor(owner, def.node)
          ) {
            return false;
          }
          const init = def.node.init;
          return (
            walkSome(init, sourceCode.visitorKeys, (child) => child.type === AST_NODE_TYPES.AwaitExpression) ||
            isObserved(init, owner, sourceCode.getScope(init), hops + 1)
          );
        })
      );
    }

    return {
      CallExpression(node): void {
        const delegate = matchDelegateCall(node, CAS_METHODS, receivers);
        if (delegate === null) {
          return;
        }
        const fenced = fencedFor(delegate.model);
        const first = node.arguments[0];
        if (fenced.length === 0 || first === undefined) {
          return;
        }
        const scope = sourceCode.getScope(node);
        const args = resolveObjectLiteral(first, scope);
        const whereProperty = args === null ? null : findProperty(args, 'where');
        const where = whereProperty === null ? null : resolveObjectLiteral(whereProperty.value, scope);
        if (where === null) {
          return;
        }
        const keys = where.properties.map(propertyKey);
        if (keys.some((key) => key !== null && versionFields.has(key))) {
          return;
        }
        const pinsOneRow = where.properties.some((property) => {
          const key = propertyKey(property);
          return (
            key !== null &&
            keyFields.has(key) &&
            property.type === AST_NODE_TYPES.Property &&
            property.value.type !== AST_NODE_TYPES.ObjectExpression
          );
        });
        if (!pinsOneRow) {
          return;
        }
        const owner = enclosingFunction(node);
        for (const field of fenced) {
          const property = findProperty(where, field);
          if (property === null || property.value.type !== AST_NODE_TYPES.ObjectExpression) {
            continue;
          }
          const set = findProperty(property.value, 'in');
          // `{ in: [] }` matches no row at all, so it cannot land on a wrong one.
          const empty =
            set !== null &&
            set.value.type === AST_NODE_TYPES.ArrayExpression &&
            set.value.elements.length === 0;
          if (set === null || empty || isObserved(set.value, owner, scope, 0)) {
            continue;
          }
          context.report({
            node: property,
            messageId: 'fromSetPredicate',
            data: { method: delegate.method, field },
          });
        }
      },
    };
  },
});
