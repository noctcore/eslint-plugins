import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { isAllowlisted } from './allowlist';
import { nonEmptyNameListSchema } from './prisma-receiver';

/**
 * `allowInFunctions`: an exemption narrower than `allowIn`. It exempts only the
 * calls made inside the named functions of the matching files and keeps
 * policing every other call in them, for when an omission is one query's
 * judgement, not the file's.
 *
 * A call belongs to its NEAREST NAMED enclosing function: a class method, a
 * function declaration, or a function bound to a variable or an object key.
 * Anonymous callbacks are looked through, so a call inside `Promise.all([...])`
 * or a `$transaction(async (tx) => ...)` body still belongs to the method
 * around it. A named helper declared inside an exempt function is its own
 * function and is policed.
 */

/** One `allowInFunctions` entry: these functions, in these files. */
export interface FunctionExemption {
  /** Globs of the files the entry applies to, matched like `allowIn`. */
  readonly files: readonly string[];
  /** Names of the functions whose own calls are not policed. */
  readonly functions: readonly string[];
}

/** JSON schema of the `allowInFunctions` option. */
export const functionExemptionsSchema: JSONSchema4 = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['files', 'functions'],
    properties: {
      files: nonEmptyNameListSchema,
      functions: nonEmptyNameListSchema,
    },
  },
};

/**
 * The functions exempt in THIS file: the union over every entry whose globs
 * match it. Empty for most files, which then pay nothing per call.
 */
export function exemptFunctionsFor(
  filename: string,
  entries: readonly FunctionExemption[],
  cwd?: string,
): ReadonlySet<string> {
  return new Set(
    entries
      .filter((entry) => isAllowlisted(filename, entry.files, cwd))
      .flatMap((entry) => entry.functions),
  );
}

/** The name a function node is known by at its definition site, if any. */
function functionName(fn: TSESTree.FunctionLike): string | null {
  if (
    (fn.type === AST_NODE_TYPES.FunctionDeclaration ||
      fn.type === AST_NODE_TYPES.FunctionExpression) &&
    fn.id !== null
  ) {
    return fn.id.name;
  }
  const parent = fn.parent;
  if (
    (parent.type === AST_NODE_TYPES.MethodDefinition ||
      parent.type === AST_NODE_TYPES.PropertyDefinition ||
      parent.type === AST_NODE_TYPES.Property) &&
    !parent.computed &&
    parent.value === fn
  ) {
    if (parent.key.type === AST_NODE_TYPES.Identifier) {
      return parent.key.name;
    }
    if (parent.key.type === AST_NODE_TYPES.Literal && typeof parent.key.value === 'string') {
      return parent.key.value;
    }
    return null;
  }
  if (
    parent.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === fn &&
    parent.id.type === AST_NODE_TYPES.Identifier
  ) {
    return parent.id.name;
  }
  return null;
}

const FUNCTION_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.FunctionDeclaration,
  AST_NODE_TYPES.FunctionExpression,
  AST_NODE_TYPES.ArrowFunctionExpression,
]);

/**
 * The nearest named function around a node, looking through anonymous ones
 * (callbacks), or null at module level.
 */
export function enclosingFunctionName(node: TSESTree.Node): string | null {
  // A truthiness test, not `!== undefined`: ESLint 10 sets `Program.parent` to
  // null while the typings declare it absent, so a strict check walks off the
  // root.
  for (let current: TSESTree.Node | undefined = node.parent; current; current = current.parent) {
    if (FUNCTION_TYPES.has(current.type)) {
      const name = functionName(current as TSESTree.FunctionLike);
      if (name !== null) {
        return name;
      }
    }
  }
  return null;
}

/** True when the call sits in one of the exempt functions. */
export function isInExemptFunction(node: TSESTree.Node, exempt: ReadonlySet<string>): boolean {
  if (exempt.size === 0) {
    return false;
  }
  const owner = enclosingFunctionName(node);
  return owner !== null && exempt.has(owner);
}
