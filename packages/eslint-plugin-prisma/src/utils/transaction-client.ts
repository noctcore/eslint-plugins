import { calleeName, isFunctionNode, unwrapTypeWrappers, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { type ResolvedReceiverOptions, receiverLooksLikePrisma } from './prisma-receiver';
import { isTransactionCall } from './prisma-transaction';

/**
 * Which calls open a transaction, and which parameters hold a transaction
 * client, for a rule that has to know a write is already atomic.
 *
 * Wider than `isTransactionCall` on purpose: the rules that police what runs
 * inside a transaction keep the narrow `$transaction` match, because every
 * shape recognised here would make them report more.
 */
export interface TransactionClients {
  /**
   * `<anything>.$transaction(...)`, a call to one of the configured wrappers, or
   * a function or array passed to `<prisma-like>.transaction` (also through a
   * local `transaction` binding taken from one).
   */
  opensTransaction(call: TSESTree.CallExpression): boolean;
  /**
   * The identifier is a parameter that holds a transaction client: typed
   * `Prisma.TransactionClient`, the first parameter of the callback of a call
   * named like a transaction, one named `tx` that no call in the file hands
   * another client, or the parameter of a local helper that every call in the
   * file passes a transaction client to.
   */
  isClientParameter(identifier: TSESTree.Identifier): boolean;
}

/** A parameter annotated `Prisma.TransactionClient`. */
function isTypedClient(name: TSESTree.Node): boolean {
  if (name.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const type = name.typeAnnotation?.typeAnnotation;
  return (
    type?.type === AST_NODE_TYPES.TSTypeReference &&
    type.typeName.type === AST_NODE_TYPES.TSQualifiedName &&
    type.typeName.left.type === AST_NODE_TYPES.Identifier &&
    type.typeName.left.name === 'Prisma' &&
    type.typeName.right.name === 'TransactionClient'
  );
}

/** `$transaction(prisma, 'name', callback)`, `runInTransaction(callback)`. */
const TRANSACTION_NAME_RE = /transaction$/i;

/** The name a transaction client goes by when a caller passes it on. */
const CLIENT_NAME = 'tx';

/** A parameter annotated `PrismaClient`: the root client, whatever its name. */
function isTypedRoot(name: TSESTree.Node): boolean {
  if (name.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const type = name.typeAnnotation?.typeAnnotation;
  return (
    type?.type === AST_NODE_TYPES.TSTypeReference &&
    type.typeName.type === AST_NODE_TYPES.Identifier &&
    type.typeName.name === 'PrismaClient'
  );
}

const EXPORTS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.ExportNamedDeclaration,
  AST_NODE_TYPES.ExportDefaultDeclaration,
]);

export function createTransactionClients(
  sourceCode: Readonly<TSESLint.SourceCode>,
  receivers: ResolvedReceiverOptions,
  wrappers: ReadonlySet<string>,
): TransactionClients {
  // One read of its references per variable, however often it is asked about.
  const unwritten = new Map<TSESLint.Scope.Variable, boolean>();

  /**
   * True when nothing puts another value in the variable: no assignment and no
   * default. Either could be the root client.
   */
  function isNeverWritten(variable: TSESLint.Scope.Variable): boolean {
    let never = unwritten.get(variable);
    if (never === undefined) {
      never = !variable.references.some((reference) => reference.isWrite());
      unwritten.set(variable, never);
    }
    return never;
  }

  /** `<prisma-like>.transaction`, the function itself. */
  function isTransactionMember(raw: TSESTree.Node): boolean {
    const node = unwrapTypeWrappers(raw);
    return (
      node.type === AST_NODE_TYPES.MemberExpression &&
      !node.computed &&
      node.property.type === AST_NODE_TYPES.Identifier &&
      node.property.name === 'transaction' &&
      receiverLooksLikePrisma(node.object, receivers)
    );
  }

  /** `const t = prisma.transaction`, or `transaction` destructured from a Prisma-like value. */
  function isTransactionBinding(identifier: TSESTree.Identifier): boolean {
    const name = variableOf(identifier, sourceCode)?.defs[0]?.name;
    const holder = name?.parent;
    if (holder?.type === AST_NODE_TYPES.VariableDeclarator) {
      return holder.id === name && holder.init != null && isTransactionMember(holder.init);
    }
    if (
      holder?.type !== AST_NODE_TYPES.Property ||
      holder.key.type !== AST_NODE_TYPES.Identifier ||
      holder.key.name !== 'transaction' ||
      holder.parent.type !== AST_NODE_TYPES.ObjectPattern
    ) {
      return false;
    }
    const pattern = holder.parent.parent;
    const source =
      pattern?.type === AST_NODE_TYPES.VariableDeclarator
        ? pattern.init
        : pattern?.type === AST_NODE_TYPES.AssignmentPattern
          ? pattern.right
          : null;
    return source != null && receiverLooksLikePrisma(unwrapTypeWrappers(source), receivers);
  }

  function opensTransaction(call: TSESTree.CallExpression): boolean {
    if (isTransactionCall(call) || wrappers.has(calleeName(call.callee) ?? '')) {
      return true;
    }
    const first = call.arguments[0];
    if (first === undefined || !(isFunctionNode(first) || first.type === AST_NODE_TYPES.ArrayExpression)) {
      return false;
    }
    const callee = unwrapTypeWrappers(call.callee);
    return callee.type === AST_NODE_TYPES.Identifier
      ? isTransactionBinding(callee)
      : isTransactionMember(callee);
  }

  /** A typed client, or the client parameter of a transaction callback. */
  function isHandedOut(variable: TSESLint.Scope.Variable): boolean {
    const def = variable.defs[0];
    if (def?.type !== 'Parameter' || !isNeverWritten(variable)) {
      return false;
    }
    if (isTypedClient(def.name)) {
      return true;
    }
    const fn = def.node as TSESTree.FunctionLike;
    const call = fn.parent;
    return (
      fn.params[0] === def.name &&
      call?.type === AST_NODE_TYPES.CallExpression &&
      call.arguments.some((argument) => argument === fn) &&
      (opensTransaction(call) || TRANSACTION_NAME_RE.test(calleeName(call.callee) ?? ''))
    );
  }

  /** A parameter named `tx` that nothing replaces and no annotation makes the root client. */
  function isNamedClient(variable: TSESLint.Scope.Variable): boolean {
    const def = variable.defs[0];
    return (
      def?.type === 'Parameter' &&
      variable.name === CLIENT_NAME &&
      !isTypedRoot(def.name) &&
      isNeverWritten(variable)
    );
  }

  /** What a function goes by: its declaration's name, its own, or the constant holding it. */
  function namesOf(fn: TSESTree.Node): TSESLint.Scope.Variable[] {
    const declared =
      fn.type === AST_NODE_TYPES.FunctionDeclaration || fn.type === AST_NODE_TYPES.FunctionExpression
        ? sourceCode.getDeclaredVariables(fn).filter((variable) => variable.defs[0]?.type === 'FunctionName')
        : [];
    const holder = fn.parent;
    return holder?.type === AST_NODE_TYPES.VariableDeclarator
      ? [...declared, ...sourceCode.getDeclaredVariables(holder)]
      : declared;
  }

  /** Whether a call in the file passes another Prisma client in this parameter's place. */
  function isHandedAnotherClient(parameter: TSESLint.Scope.Variable): boolean {
    const def = parameter.defs[0];
    if (def?.type !== 'Parameter') {
      return false;
    }
    const fn = def.node as TSESTree.FunctionLike;
    const index = fn.params.indexOf(def.name as TSESTree.Parameter);
    if (index < 0) {
      return false;
    }
    return namesOf(fn).some((helper) =>
      helper.references.some((reference) => {
        const identifier = reference.identifier as TSESTree.Node;
        const call = identifier.parent;
        const passed =
          call?.type === AST_NODE_TYPES.CallExpression && call.callee === identifier
            ? call.arguments[index]
            : undefined;
        if (passed === undefined || passed.type === AST_NODE_TYPES.SpreadElement) {
          return false;
        }
        const argument = unwrapTypeWrappers(passed);
        if (!receiverLooksLikePrisma(argument, receivers)) {
          return false;
        }
        const source =
          argument.type === AST_NODE_TYPES.Identifier ? variableOf(argument, sourceCode) : null;
        return source === null || !(isHandedOut(source) || isNamedClient(source));
      }),
    );
  }

  /** The variable a local, unexported function is called by. */
  function localBinding(fn: TSESTree.Node): TSESLint.Scope.Variable | undefined {
    const parent = fn.parent;
    if (fn.type === AST_NODE_TYPES.FunctionDeclaration) {
      return fn.id !== null && !EXPORTS.has(parent?.type ?? '')
        ? sourceCode.getDeclaredVariables(fn)[0]
        : undefined;
    }
    // A function expression with its own name can call itself by it, and those
    // calls are not among the variable's references.
    if (fn.type === AST_NODE_TYPES.FunctionExpression && fn.id !== null) {
      return undefined;
    }
    return parent?.type === AST_NODE_TYPES.VariableDeclarator &&
      parent.id.type === AST_NODE_TYPES.Identifier &&
      !EXPORTS.has(parent.parent.parent?.type ?? '')
      ? sourceCode.getDeclaredVariables(parent)[0]
      : undefined;
  }

  /**
   * Whether every use of the helper is a call that passes a transaction client
   * in this parameter's place. A recursive call that hands the parameter on says
   * nothing either way, so at least one other call has to.
   */
  function everyCallPassesClient(parameter: TSESLint.Scope.Variable): boolean {
    const def = parameter.defs[0];
    if (def?.type !== 'Parameter') {
      return false;
    }
    const fn = def.node as TSESTree.FunctionLike;
    const index = fn.params.indexOf(def.name as TSESTree.Parameter);
    const helper = index < 0 ? undefined : localBinding(fn);
    let passed = false;
    for (const reference of helper?.references ?? []) {
      if (reference.init === true) {
        continue;
      }
      const identifier = reference.identifier as TSESTree.Node;
      const call = identifier.parent;
      if (call?.type !== AST_NODE_TYPES.CallExpression || call.callee !== identifier) {
        return false;
      }
      const before = call.arguments.slice(0, index + 1);
      if (before.length <= index || before.some((a) => a.type === AST_NODE_TYPES.SpreadElement)) {
        return false;
      }
      const argument = unwrapTypeWrappers(before[index] as TSESTree.Node);
      const source =
        argument.type === AST_NODE_TYPES.Identifier ? variableOf(argument, sourceCode) : null;
      if (source === parameter) {
        continue;
      }
      if (source === null || !(isHandedOut(source) || isNamedClient(source))) {
        return false;
      }
      passed = true;
    }
    return passed;
  }

  // One answer per parameter: a helper's calls are read once, however many
  // writes it holds.
  const parameters = new Map<TSESLint.Scope.Variable, boolean>();

  return {
    opensTransaction,
    isClientParameter(identifier): boolean {
      const variable = variableOf(identifier, sourceCode);
      const def = variable?.defs[0];
      if (!variable || def?.type !== 'Parameter' || !isNeverWritten(variable)) {
        return false;
      }
      let known = parameters.get(variable);
      if (known === undefined) {
        known =
          isHandedOut(variable) ||
          (isNamedClient(variable) && !isHandedAnotherClient(variable)) ||
          everyCallPassesClient(variable);
        parameters.set(variable, known);
      }
      return known;
    },
  };
}
