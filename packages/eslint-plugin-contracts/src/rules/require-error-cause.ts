import { unwrapTypeWrappers, variableOf } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { createRule } from '../createRule';

const RULE_NAME = 'require-error-cause';

type MessageIds = 'missingCause' | 'addCause';

export interface RequireErrorCauseOptions {
  /**
   * Constructor names whose options argument takes `cause` in the last
   * position, so attaching it is an autofix. Other error-like constructors get
   * a suggestion instead, because appending an argument to a constructor that
   * does not take options is a type error, or silently drops the cause in JS.
   */
  readonly autofixConstructors?: readonly string[];
}

type RuleOptions = [RequireErrorCauseOptions];

/** Built-in constructors whose last argument is `{ cause }`. */
const BUILTIN_ERRORS: readonly string[] = [
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'EvalError',
  'URIError',
];

/** Constructors of the language and the platform: they take the caught error through `cause` or the list only. */
const LANGUAGE_ERRORS: ReadonlySet<string> = new Set([...BUILTIN_ERRORS, 'AggregateError', 'DOMException']);

/*
 * Inside a `catch (err)` block, re-throwing a NEW error without `{ cause: err }`
 * severs the chain to the original failure: the stack that reaches the logger
 * points only at the re-throw site, and the underlying error is gone. This rule
 * flags `throw new SomeError(...)` in a catch when no argument carries a `cause`
 * property. For the built-in errors (and any constructor listed in
 * `autofixConstructors`) it autofixes by attaching `{ cause: <binding> }`; for
 * any other `*Error` / `*Exception` it offers the same edit as a suggestion,
 * since a custom constructor may not take an options argument there.
 *
 * SCOPE — deliberately conservative to stay false-positive-free:
 *   - Only NewExpressions whose constructor's simple name ends in `Error` or
 *     `Exception` are treated as errors (`Error`, `TypeError`, `ValidationError`,
 *     `HttpException`). Throwing an unrelated `new Response(...)` is not policed.
 *   - Fires only when the enclosing catch binds a plain identifier (`catch (err)`).
 *     A parameterless `catch {}` or a destructured binding has no single name to
 *     reference, so the throw is left alone.
 *   - "Already has a cause" is satisfied by ANY `cause` property in ANY argument
 *     object (whatever its value), and by any spread the rule cannot see through
 *     — both suppress the report so a hand-written cause is never second-guessed.
 *   - The caught error object handed over another way counts too: in the list of
 *     an `AggregateError`, and, for a constructor of the project's own (not built
 *     in, not in `autofixConstructors`), as an argument or under a property other
 *     than `message`. A part of it, or a text made from it, does not.
 *
 * The enclosing-catch binding is tracked with a stack pushed on `CatchClause`
 * enter and popped on exit. Because traversal is depth-first, a `throw` nested in
 * a closure declared inside the catch still sees that catch on top of the stack —
 * the binding is genuinely in lexical scope there, so attaching it is correct.
 */

/** The constructor's simple name (`Error`, `errors.ValidationError` -> `ValidationError`), or null. */
function constructorSimpleName(node: TSESTree.NewExpression): string | null {
  const callee = node.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name;
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    return callee.property.name;
  }
  return null;
}

/** `new WebAssembly.RuntimeError()`: built in, though a project may use the bare name for its own class. */
function isWebAssembly({ callee }: TSESTree.NewExpression): boolean {
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  // Also as `globalThis.WebAssembly`.
  const owner = callee.object.type === AST_NODE_TYPES.MemberExpression ? callee.object.property : callee.object;
  return owner.type === AST_NODE_TYPES.Identifier && owner.name === 'WebAssembly';
}

/** True for a constructor name that reads as an error type. */
function isErrorLikeName(name: string): boolean {
  return /(?:Error|Exception)$/.test(name);
}

/**
 * True when the `new` expression already carries a cause — an argument object
 * with a `cause` property, or any spread the rule cannot see through (treated as
 * a possible cause so hand-written code is never flagged).
 */
function alreadyHasCause(node: TSESTree.NewExpression): boolean {
  for (const arg of node.arguments) {
    if (arg.type === AST_NODE_TYPES.SpreadElement) {
      return true;
    }
    if (arg.type === AST_NODE_TYPES.ObjectExpression) {
      for (const prop of arg.properties) {
        if (prop.type === AST_NODE_TYPES.SpreadElement) {
          return true;
        }
        const key = prop.key;
        const isCause =
          (key.type === AST_NODE_TYPES.Identifier && key.name === 'cause') ||
          (key.type === AST_NODE_TYPES.Literal && key.value === 'cause');
        if (isCause) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * True when the caught error object itself reaches the new error. `ownClass` says the
 * constructor is not one whose signature the rule knows, so it may keep any argument.
 */
function handsOnCaughtError(
  node: TSESTree.NewExpression,
  ctor: string,
  binding: string,
  ownClass: boolean,
  isCaughtBinding: (node: TSESTree.Identifier) => boolean,
): boolean {
  const isCaught = (value: TSESTree.Node | null): boolean => {
    const bare = value ? unwrapTypeWrappers(value) : null;
    return bare?.type === AST_NODE_TYPES.Identifier && bare.name === binding && isCaughtBinding(bare);
  };
  if (ctor === 'AggregateError') {
    const errors = node.arguments[0];
    return errors?.type === AST_NODE_TYPES.ArrayExpression && errors.elements.some(isCaught);
  }
  const isUnderOtherKey = (prop: TSESTree.ObjectLiteralElement): boolean =>
    prop.type === AST_NODE_TYPES.Property &&
    !(prop.key.type === AST_NODE_TYPES.Identifier && prop.key.name === 'message') &&
    !(prop.key.type === AST_NODE_TYPES.Literal && prop.key.value === 'message') &&
    isCaught(prop.value);
  return (
    ownClass &&
    node.arguments.some(
      (arg) =>
        isCaught(arg) ||
        (arg.type === AST_NODE_TYPES.ObjectExpression && arg.properties.some(isUnderOtherKey)),
    )
  );
}

/**
 * The fix that attaches `{ cause: <binding> }`. Returns null when the shape is
 * one we decline to rewrite (a zero-argument `new SomeError()`, where inserting
 * an options object as the first argument could clobber a positional message).
 */
function buildFix(
  node: TSESTree.NewExpression,
  binding: string,
): TSESLint.ReportFixFunction | null {
  const args = node.arguments;
  if (args.length === 0) {
    return null;
  }
  const last = args[args.length - 1];
  if (last === undefined) {
    return null;
  }
  if (last.type === AST_NODE_TYPES.ObjectExpression) {
    const props = last.properties;
    if (props.length === 0) {
      return (fixer) => fixer.replaceText(last, `{ cause: ${binding} }`);
    }
    const lastProp = props[props.length - 1];
    if (lastProp === undefined) {
      return null;
    }
    return (fixer) => fixer.insertTextAfter(lastProp, `, cause: ${binding}`);
  }
  return (fixer) => fixer.insertTextAfter(last, `, { cause: ${binding} }`);
}

export const requireErrorCauseRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require re-thrown errors inside a `catch` to forward the caught error as `{ cause }`. A `throw new SomeError(...)` that omits the cause severs the chain to the original failure.',
    },
    fixable: 'code',
    hasSuggestions: true,
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          autofixConstructors: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            uniqueItems: true,
            description:
              'Constructors whose last argument takes { cause }, so the edit is applied by --fix. Setting it replaces the default.',
          },
        },
      },
    ],
    messages: {
      missingCause:
        'Re-throwing inside `catch` without `{ cause: {{binding}} }` drops the original error. Pass `{ cause: {{binding}} }` to `new {{ctor}}(...)` so the chain is preserved.',
      addCause: 'Attach `{ cause: {{binding}} }` (check that `{{ctor}}` accepts an options argument here).',
    },
  },
  defaultOptions: [{ autofixConstructors: [...BUILTIN_ERRORS] }],
  create(context, [options]) {
    const autofixConstructors = new Set(options.autofixConstructors ?? BUILTIN_ERRORS);
    // Nearest enclosing catch binding: the identifier name, or null when the
    // catch has no usable single-identifier binding (`catch {}` / destructured).
    const catchBindings: (string | null)[] = [];
    // Kept per variable, so many throws in one catch read its references once.
    const reassigned = new WeakMap<TSESLint.Scope.Variable, boolean>();

    // A parameter or local of the same name shadows the binding, and a binding that is
    // assigned again may hold something else: both are another value.
    const isCaughtBinding = (node: TSESTree.Identifier): boolean => {
      const variable = variableOf(node, context.sourceCode);
      if (variable?.defs[0]?.type !== 'CatchClause') {
        return false;
      }
      let written = reassigned.get(variable);
      if (written === undefined) {
        written = variable.references.some((reference) => reference.isWrite());
        reassigned.set(variable, written);
      }
      return !written;
    };

    return {
      CatchClause(node): void {
        const param = node.param;
        catchBindings.push(
          param && param.type === AST_NODE_TYPES.Identifier ? param.name : null,
        );
      },
      'CatchClause:exit'(): void {
        catchBindings.pop();
      },
      ThrowStatement(node): void {
        const binding = catchBindings[catchBindings.length - 1];
        if (binding == null) {
          return;
        }
        const arg = node.argument;
        if (arg.type !== AST_NODE_TYPES.NewExpression) {
          return;
        }
        const ctor = constructorSimpleName(arg);
        if (ctor === null || !isErrorLikeName(ctor)) {
          return;
        }
        const ownClass = !LANGUAGE_ERRORS.has(ctor) && !autofixConstructors.has(ctor) && !isWebAssembly(arg);
        if (alreadyHasCause(arg) || handsOnCaughtError(arg, ctor, binding, ownClass, isCaughtBinding)) {
          return;
        }
        const fix = buildFix(arg, binding);
        if (fix === null) {
          context.report({ node: arg, messageId: 'missingCause', data: { binding, ctor } });
        } else if (autofixConstructors.has(ctor)) {
          context.report({ node: arg, messageId: 'missingCause', data: { binding, ctor }, fix });
        } else {
          context.report({
            node: arg,
            messageId: 'missingCause',
            data: { binding, ctor },
            suggest: [{ messageId: 'addCause', data: { binding, ctor }, fix }],
          });
        }
      },
    };
  },
});
