import { isFunctionNode, walkSome } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { matchDelegateCall } from '../utils/prisma-delegate-call';
import { PRISMA_CREATE_METHODS } from '../utils/prisma-methods';
import {
  type ReceiverOptions,
  type ResolvedReceiverOptions,
  nameListSchema,
  receiverPatternSchema,
  resolveReceiverOptions,
} from '../utils/prisma-receiver';
import { isTransactionCallback } from '../utils/prisma-transaction';
import { resolveObjectLiteral, staticPropertyName } from '../utils/prisma-where';
import { receiversForCallback } from '../utils/transaction-body';

const RULE_NAME = 'create-after-find-needs-unique-mapping';

export interface CreateAfterFindNeedsUniqueMappingOptions extends ReceiverOptions {
  /** Functions or classes that recognise a unique violation (`isUniqueViolation`). */
  readonly uniqueViolationHelpers?: readonly string[];
  /** Models whose find-then-create is not reported (no unique key to race on). */
  readonly ignoreModels?: readonly string[];
}

type RuleOptions = [CreateAfterFindNeedsUniqueMappingOptions];
type MessageIds = 'unmappedCreateAfterFind';

/*
 * "Find it, and create it if it is not there" is a race. A read takes no lock,
 * so two callers both find nothing and both create; the unique index lets one
 * through and fails the other with Prisma's P2002, which surfaces as a 500
 * unless the code that creates maps it to the answer it meant (a conflict, or
 * the row the winner created). A transaction does not change that: a read
 * locks nothing, even inside one.
 *
 * The rule pairs a create (`create`, `createMany`, `createManyAndReturn`) with
 * an earlier `findUnique` or `findFirst` on the same model in the same
 * function when:
 *
 *   - the create's data could collide with what the find looked up: a
 *     top-level field of the find's `where` (or a field of a compound unique
 *     selector) is also a top-level field of the create's `data`. A `where` or
 *     `data` the rule cannot read as a literal pairs with anything;
 *   - and the two can run in the same call: they are not in the two branches
 *     of one `if`, `?:` or `switch`, and the find is not in a branch that
 *     returns or throws before the create.
 *
 * It reports the pair unless the create sits in a `try` whose `catch` checks
 * the violation (the `'P2002'` code, or a name listed in
 * `uniqueViolationHelpers`), or before a `.catch(...)` that does. The
 * `OrThrow` finds are not paired: they are lookups of a row that must exist,
 * not existence checks.
 *
 * "The same function" looks through a `$transaction` callback to the method
 * that opens it, so a `try` around the whole transaction counts. Anything
 * else is intra-function by design: a find in a service with the create in a
 * repository is not seen.
 */
const FIND_METHODS: ReadonlySet<string> = new Set(['findUnique', 'findFirst']);
const CREATE_METHODS: ReadonlySet<string> = new Set(PRISMA_CREATE_METHODS);
const UNIQUE_VIOLATION_CODE = 'P2002';
const LOGICAL_KEYS: ReadonlySet<string> = new Set(['AND', 'OR', 'NOT']);

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    uniqueViolationHelpers: nameListSchema,
    ignoreModels: nameListSchema,
    receiverPattern: receiverPatternSchema,
    clientProperties: nameListSchema,
    txRootNames: nameListSchema,
  },
};

type Owner = TSESTree.Node;

interface Find {
  readonly call: TSESTree.CallExpression;
}

/**
 * The finds of one list that sit in the same innermost branch arm (or in no
 * arm, when `arm` is the owner). Whether a find and a create are mutually
 * exclusive depends only on the arm each sits in, so a group is checked once.
 */
interface FindGroup {
  readonly arm: TSESTree.Node;
  /** The group's earliest find. */
  readonly first: Find;
}

/** Finds grouped by arm, groups in source order of their first find. */
interface FindList {
  readonly groups: FindGroup[];
  readonly byArm: Map<TSESTree.Node, FindGroup>;
  /** The first group that can run with a create in the keyed arm, found once per arm. */
  readonly pairableFor: Map<TSESTree.Node, FindGroup | null>;
}

/** The finds of one model in one function, indexed by the fields they look up. */
interface FindsOfModel {
  /** Every find. */
  readonly all: FindList;
  /** Finds whose `where` the rule cannot read: they pair with any create. */
  readonly opaque: FindList;
  /** Finds by each field their `where` names. */
  readonly byField: Map<string, FindList>;
}

function newFindList(): FindList {
  return { groups: [], byArm: new Map(), pairableFor: new Map() };
}

function addFind(list: FindList, find: Find, arm: TSESTree.Node): void {
  if (!list.byArm.has(arm)) {
    const group: FindGroup = { arm, first: find };
    list.byArm.set(arm, group);
    list.groups.push(group);
  }
}

interface Create {
  readonly call: TSESTree.CallExpression;
  readonly owner: Owner;
  readonly model: string;
  readonly method: string;
  /** The top-level fields of `data`, or null when the rule cannot read them. */
  readonly fields: ReadonlySet<string> | null;
  /** The innermost branch arm holding the create, or the owner. */
  readonly arm: TSESTree.Node;
  /**
   * False when the create sits in the test of an `if`/`?:` or the
   * discriminant of a `switch` below its arm: such a create shares the
   * construct with a find in one of its arms, so its pairing is not the
   * arm's pairing and is worked out on its own.
   */
  readonly cacheable: boolean;
}

/** True when `node` sits in an `if`/`?:` test or a `switch` discriminant before reaching `arm`. */
function inConditionHead(node: TSESTree.Node, arm: TSESTree.Node): boolean {
  let child: TSESTree.Node = node;
  for (let parent = node.parent; parent != null && child !== arm; child = parent, parent = parent.parent) {
    if (
      ((parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.ConditionalExpression) &&
        parent.test === child) ||
      (parent.type === AST_NODE_TYPES.SwitchStatement && parent.discriminant === child)
    ) {
      return true;
    }
  }
  return false;
}

/** The innermost `if`/`?:` arm or `switch` case holding `node` below `owner`, or `owner` itself. */
function innermostArm(node: TSESTree.Node, owner: Owner): TSESTree.Node {
  let child: TSESTree.Node = node;
  for (let parent = node.parent; parent != null && parent !== owner; child = parent, parent = parent.parent) {
    if (
      ((parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.ConditionalExpression) &&
        parent.test !== child) ||
      child.type === AST_NODE_TYPES.SwitchCase
    ) {
      return child;
    }
  }
  return owner;
}

/** The function a call belongs to, looking through `$transaction` callbacks; the Program at module level. */
function ownerOf(node: TSESTree.Node): Owner {
  let last: TSESTree.Node = node;
  for (let current = node.parent; current != null; current = current.parent) {
    if (isFunctionNode(current) && !isTransactionCallback(current)) {
      return current;
    }
    last = current;
  }
  return last;
}

function keyOf(property: TSESTree.ObjectLiteralElement): string | null {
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

function propertyOf(object: TSESTree.ObjectExpression, key: string): TSESTree.Property | null {
  for (const property of object.properties) {
    if (property.type === AST_NODE_TYPES.Property && keyOf(property) === key) {
      return property;
    }
  }
  return null;
}

/** The literal argument object of a call, resolved one hop through a local. */
function argsOf(call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): TSESTree.ObjectExpression | null {
  const first = call.arguments[0];
  return first === undefined ? null : resolveObjectLiteral(first, scope);
}

/** `createMany({ ..., skipDuplicates: true })` never raises the violation. */
function skipsDuplicates(args: TSESTree.ObjectExpression | null): boolean {
  const property = args === null ? null : propertyOf(args, 'skipDuplicates');
  return (
    property !== null &&
    property.value.type === AST_NODE_TYPES.Literal &&
    property.value.value === true
  );
}

/**
 * The fields a find looks up: each top-level `where` key, and for a compound
 * unique selector (`tenantId_email: { tenantId, email }`) the keys inside it.
 * Null when the `where` cannot be read, or holds only logical operators.
 */
function lookedUpFields(args: TSESTree.ObjectExpression | null, scope: TSESLint.Scope.Scope): string[] | null {
  const whereProperty = args === null ? null : propertyOf(args, 'where');
  const where = whereProperty === null ? null : resolveObjectLiteral(whereProperty.value, scope);
  if (where === null) {
    return null;
  }
  const fields: string[] = [];
  for (const property of where.properties) {
    const key = keyOf(property);
    if (key === null || property.type !== AST_NODE_TYPES.Property) {
      return null;
    }
    if (LOGICAL_KEYS.has(key)) {
      continue;
    }
    if (key.includes('_') && property.value.type === AST_NODE_TYPES.ObjectExpression) {
      for (const inner of property.value.properties) {
        const innerKey = keyOf(inner);
        if (innerKey === null) {
          return null;
        }
        fields.push(innerKey);
      }
    } else {
      fields.push(key);
    }
  }
  return fields.length === 0 ? null : fields;
}

/**
 * Operators that only a relation field takes in create data. `set` is left out:
 * a scalar list takes it too, so it does not show a relation.
 */
const NESTED_WRITE_OPERATORS: ReadonlySet<string> = new Set([
  'connect',
  'connectOrCreate',
  'create',
  'createMany',
  'upsert',
]);

/** A `data` property whose value is an object naming a nested relation write operator. */
function isNestedRelationWrite(property: TSESTree.ObjectLiteralElement): boolean {
  return (
    property.type === AST_NODE_TYPES.Property &&
    property.value.type === AST_NODE_TYPES.ObjectExpression &&
    property.value.properties.some((inner) => {
      const name = keyOf(inner);
      return name !== null && NESTED_WRITE_OPERATORS.has(name);
    })
  );
}

/** The top-level fields a create writes, or null when `data` is not literal objects. */
function writtenFields(args: TSESTree.ObjectExpression | null, scope: TSESLint.Scope.Scope): Set<string> | null {
  const dataProperty = args === null ? null : propertyOf(args, 'data');
  if (dataProperty === null) {
    return null;
  }
  const rows =
    dataProperty.value.type === AST_NODE_TYPES.ArrayExpression
      ? dataProperty.value.elements
      : [dataProperty.value];
  const fields = new Set<string>();
  for (const row of rows) {
    const object =
      row === null || row.type === AST_NODE_TYPES.SpreadElement ? null : resolveObjectLiteral(row, scope);
    if (object === null) {
      return null;
    }
    for (const property of object.properties) {
      const key = keyOf(property);
      // A nested relation write (`user: { connect: { id } }`) sets the
      // relation's scalar keys without naming them, so it pairs with anything.
      // A Json value or a scalar-list `{ set: [...] }` pairs by its key as usual.
      if (key === null || isNestedRelationWrite(property)) {
        return null;
      }
      fields.add(key);
    }
  }
  return fields;
}

/** A statement list whose last statement leaves the function. */
function endsInExit(statements: readonly TSESTree.Node[]): boolean {
  const last = statements[statements.length - 1];
  return (
    last !== undefined &&
    (last.type === AST_NODE_TYPES.ReturnStatement ||
      last.type === AST_NODE_TYPES.ThrowStatement ||
      (last.type === AST_NODE_TYPES.BlockStatement && endsInExit(last.body)))
  );
}

/** A branch (an `if` arm or a `switch` case) that always leaves the function. */
function branchExits(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.ReturnStatement || node.type === AST_NODE_TYPES.ThrowStatement) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.BlockStatement) {
    return endsInExit(node.body);
  }
  return node.type === AST_NODE_TYPES.SwitchCase && endsInExit(node.consequent);
}

/** A switch case that cannot fall through into the next one. */
function caseEnds(node: TSESTree.SwitchCase): boolean {
  return endsCase(node.consequent);
}

/** A statement list whose last statement leaves the case, looking into a trailing block (`case 'a': { ... break; }`). */
function endsCase(statements: readonly TSESTree.Node[]): boolean {
  const last = statements[statements.length - 1];
  return (
    last !== undefined &&
    (last.type === AST_NODE_TYPES.BreakStatement ||
      last.type === AST_NODE_TYPES.ReturnStatement ||
      last.type === AST_NODE_TYPES.ThrowStatement ||
      last.type === AST_NODE_TYPES.ContinueStatement ||
      (last.type === AST_NODE_TYPES.BlockStatement && endsCase(last.body)))
  );
}

/**
 * True when the find and the create cannot both run in one call: they sit in
 * the two arms of one `if`, `?:` or `switch`, or the find sits in an arm that
 * returns or throws, which the create (written after it, outside it) follows.
 */
function mutuallyExclusive(find: TSESTree.Node, create: TSESTree.Node, owner: Owner): boolean {
  const createSide = new Set<TSESTree.Node>();
  for (let current: TSESTree.Node | undefined = create; current != null && current !== owner; current = current.parent) {
    createSide.add(current);
  }
  let child: TSESTree.Node = find;
  for (let parent = find.parent; parent != null && parent !== owner; child = parent, parent = parent.parent) {
    if (!createSide.has(parent)) {
      if (
        (parent.type === AST_NODE_TYPES.IfStatement && parent.test !== child && branchExits(child)) ||
        (child.type === AST_NODE_TYPES.SwitchCase && branchExits(child))
      ) {
        return true;
      }
      continue;
    }
    // `parent` is the nearest node holding both: compare the arms they sit in.
    const createChild = [...createSide].find((node) => node.parent === parent);
    if (createChild === undefined || createChild === child) {
      return false;
    }
    if (parent.type === AST_NODE_TYPES.IfStatement || parent.type === AST_NODE_TYPES.ConditionalExpression) {
      return parent.test !== child && parent.test !== createChild;
    }
    return (
      parent.type === AST_NODE_TYPES.SwitchStatement &&
      child.type === AST_NODE_TYPES.SwitchCase &&
      caseEnds(child)
    );
  }
  return false;
}

export const createAfterFindNeedsUniqueMappingRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a Prisma create that follows a find on the same model and fields in one function to sit in a `try` whose `catch` maps the unique violation (P2002), since two callers can both find nothing.',
    },
    schema: [optionSchema],
    messages: {
      unmappedCreateAfterFind:
        '`{{model}}.{{method}}` creates after a find on `{{model}}` (line {{line}}): two callers can both find nothing and both create, and the loser fails with a unique violation (P2002). Catch it around the create and map it to a conflict or to the row the winner created.',
    },
  },
  defaultOptions: [{ uniqueViolationHelpers: [], ignoreModels: [] }],
  create(context, [options]) {
    const helpers = new Set(options.uniqueViolationHelpers ?? []);
    const ignoreModels = new Set(options.ignoreModels ?? []);
    const baseReceivers = resolveReceiverOptions(options);
    const sourceCode = context.sourceCode;
    const keys = sourceCode.visitorKeys;

    /** Receivers in scope: the configured ones plus each enclosing transaction callback's client. */
    const receiverStack: ResolvedReceiverOptions[] = [baseReceivers];
    const finds = new Map<Owner, Map<string, FindsOfModel>>();
    const creates: Create[] = [];
    /** Whether a `catch` clause or `.catch` handler checks the violation, read once per handler. */
    const handlerChecks = new Map<TSESTree.Node, boolean>();

    function checksViolation(node: TSESTree.Node): boolean {
      const cached = handlerChecks.get(node);
      if (cached !== undefined) {
        return cached;
      }
      const checks = walkSome(node, keys, (child) => {
        if (child.type === AST_NODE_TYPES.Literal) {
          return child.value === UNIQUE_VIOLATION_CODE;
        }
        if (child.type === AST_NODE_TYPES.TemplateElement) {
          return child.value.cooked?.includes(UNIQUE_VIOLATION_CODE) === true;
        }
        return child.type === AST_NODE_TYPES.Identifier && helpers.has(child.name);
      });
      handlerChecks.set(node, checks);
      return checks;
    }

    /** True when a `try`/`catch` or a `.catch(...)` between the create and its owner maps the violation. */
    function isMapped(create: Create): boolean {
      let child: TSESTree.Node = create.call;
      for (
        let current: TSESTree.Node | undefined = child.parent;
        current != null && current !== create.owner;
        current = current.parent
      ) {
        if (
          current.type === AST_NODE_TYPES.TryStatement &&
          current.block === child &&
          current.handler !== null &&
          checksViolation(current.handler)
        ) {
          return true;
        }
        if (
          current.type === AST_NODE_TYPES.MemberExpression &&
          current.object === child &&
          staticPropertyName(current) === 'catch' &&
          current.parent.type === AST_NODE_TYPES.CallExpression &&
          current.parent.callee === current
        ) {
          const handler = current.parent.arguments[0];
          if (handler !== undefined && checksViolation(handler)) {
            return true;
          }
        }
        child = current;
      }
      return false;
    }

    function recordFind(node: TSESTree.CallExpression, model: string): void {
      const owner = ownerOf(node);
      const byModel = finds.get(owner) ?? new Map<string, FindsOfModel>();
      finds.set(owner, byModel);
      let ofModel = byModel.get(model);
      if (ofModel === undefined) {
        ofModel = { all: newFindList(), opaque: newFindList(), byField: new Map() };
        byModel.set(model, ofModel);
      }
      const find: Find = { call: node };
      const arm = innermostArm(node, owner);
      addFind(ofModel.all, find, arm);
      const scope = sourceCode.getScope(node);
      const fields = lookedUpFields(argsOf(node, scope), scope);
      if (fields === null) {
        addFind(ofModel.opaque, find, arm);
        return;
      }
      for (const field of new Set(fields)) {
        let list = ofModel.byField.get(field);
        if (list === undefined) {
          list = newFindList();
          ofModel.byField.set(field, list);
        }
        addFind(list, find, arm);
      }
    }

    /**
     * The first find in `list` (source order) before the create that can run
     * with it. Groups are checked once per arm a create sits in, not once per
     * create, and a group stands for every find in its arm.
     *
     * One shape stays quadratic: many mutually exclusive arms (switch cases,
     * if/else chains) that each hold both a find and a create. Each arm is a
     * new cache key and scans the groups of every earlier arm once, so n such
     * arms cost about n * n / 2 group checks. Real code rarely has more than a
     * handful of such arms per function.
     */
    function firstPairable(list: FindList, create: Create): Find | null {
      let group = create.cacheable ? list.pairableFor.get(create.arm) : undefined;
      if (group === undefined) {
        group =
          list.groups.find(
            (candidate) =>
              candidate.arm === create.owner || !mutuallyExclusive(candidate.first.call, create.call, create.owner),
          ) ?? null;
        if (create.cacheable) {
          list.pairableFor.set(create.arm, group);
        }
      }
      return group !== null && group.first.call.range[1] <= create.call.range[0] ? group.first : null;
    }

    /** The earliest find this create pairs with, or null. */
    function pairedFind(create: Create): Find | null {
      const ofModel = finds.get(create.owner)?.get(create.model);
      if (ofModel === undefined) {
        return null;
      }
      if (create.fields === null) {
        return firstPairable(ofModel.all, create);
      }
      let earliest: Find | null = firstPairable(ofModel.opaque, create);
      for (const field of create.fields) {
        const list = ofModel.byField.get(field);
        const candidate = list === undefined ? null : firstPairable(list, create);
        if (candidate !== null && (earliest === null || candidate.call.range[0] < earliest.call.range[0])) {
          earliest = candidate;
        }
      }
      return earliest;
    }

    function enterFunction(node: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression): void {
      if (isTransactionCallback(node)) {
        receiverStack.push(receiversForCallback(node, receiverStack[receiverStack.length - 1] ?? baseReceivers));
      }
    }

    function exitFunction(node: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression): void {
      if (isTransactionCallback(node)) {
        receiverStack.pop();
      }
    }

    return {
      ArrowFunctionExpression: enterFunction,
      FunctionExpression: enterFunction,
      'ArrowFunctionExpression:exit': exitFunction,
      'FunctionExpression:exit': exitFunction,
      CallExpression(node): void {
        const receivers = receiverStack[receiverStack.length - 1] ?? baseReceivers;
        const find = matchDelegateCall(node, FIND_METHODS, receivers);
        if (find !== null) {
          recordFind(node, find.model);
          return;
        }
        const created = matchDelegateCall(node, CREATE_METHODS, receivers);
        if (created === null || ignoreModels.has(created.model)) {
          return;
        }
        const scope = sourceCode.getScope(node);
        const args = argsOf(node, scope);
        if (skipsDuplicates(args)) {
          return;
        }
        const arm = innermostArm(node, ownerOf(node));
        creates.push({
          call: node,
          owner: ownerOf(node),
          model: created.model,
          method: created.method,
          fields: writtenFields(args, scope),
          arm,
          cacheable: !inConditionHead(node, arm),
        });
      },
      'Program:exit'(): void {
        for (const create of creates) {
          const find = pairedFind(create);
          if (find === null || isMapped(create)) {
            continue;
          }
          context.report({
            node: create.call,
            messageId: 'unmappedCreateAfterFind',
            data: {
              model: create.model,
              method: create.method,
              line: String(find.call.loc.start.line),
            },
          });
        }
      },
    };
  },
});
