import { fileMatchesAnyGlob, resolveAllowIn } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { unwrapExpression } from '../utils';

const RULE_NAME = 'no-insecure-random-in-security-context';

export interface NoInsecureRandomInSecurityContextOptions {
  /**
   * Words that mark a security context. Matched against whole words of a name
   * (`apiKey` is `api` + `key`; `monkey` is one word), with an optional plural
   * `s`; a camelCase entry (`inviteCode`) matches those words in a row.
   * Replaces the defaults.
   */
  readonly names?: readonly string[];
  /** Globs of files the rule skips (seed scripts, fixtures, demos). */
  readonly allowIn?: readonly string[];
}

type RuleOptions = [NoInsecureRandomInSecurityContextOptions];
type MessageIds = 'insecureRandom';

export const DEFAULT_SECURITY_NAMES: readonly string[] = ['token', 'secret', 'key', 'nonce', 'password', 'salt', 'otp'];

/*
 * `Math.random()` (also through a `const` alias, destructured from `Math`, or
 * read off `globalThis`) is a fast PRNG with a small internal state. V8's xorshift128+
 * can be recovered from a handful of outputs, after which every past and future
 * value is known, so a reset token, an OTP, a nonce or a salt minted from it can
 * be predicted by anyone who sees a few others.
 *
 * The rule cannot know what a number is for, so it reads names, segment by
 * segment: the binding the value lands in (a `const`, an assignment target, an
 * object or class property), every function around the call (a declaration,
 * the binding or property a function expression is stored in, a method), and
 * the file's own name. A name matches when one of its words is a configured
 * word (or its plural): `resetToken`, `API_KEY` and `token.service.ts` match
 * `token` / `key`; `monkey`, `keyboard` and `tokenizer` do not. The search for
 * a binding stops at the statement, so a value passed on is judged only by
 * where it is created.
 */

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    names: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      uniqueItems: true,
      description:
        'Words that mark a security context, matched against whole words of binding, function and file names (with an optional plural `s`); a camelCase entry matches its words in a row. Replaces the defaults (`token`, `secret`, `key`, `nonce`, `password`, `salt`, `otp`).',
    },
    allowIn: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description: 'Globs of files the rule skips: seed scripts, fixtures, demos.',
    },
  },
};

/** Lower-case words of a name: `APIKey` → api, key; `reset_token-v2` → reset, token, v, 2. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .replace(/([A-Za-z])([0-9])/gu, '$1 $2')
    .replace(/([0-9])([A-Za-z])/gu, '$1 $2')
    .split(/[^A-Za-z0-9]+/u)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

function matchesWords(words: readonly string[], pattern: readonly string[]): boolean {
  const last = pattern.length - 1;
  for (let start = 0; start + last < words.length; start += 1) {
    const hit = pattern.every((part, index) => {
      const word = words[start + index];
      return word === part || (index === last && word === `${part}s`);
    });
    if (hit) {
      return true;
    }
  }
  return false;
}

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'window', 'self', 'global']);

/** `Math`, or `Math` read off the global object (`globalThis.Math`). */
function isMath(raw: TSESTree.Node): boolean {
  const node = unwrapExpression(raw as TSESTree.Expression);
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name === 'Math';
  }
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    node.property.type === AST_NODE_TYPES.Identifier &&
    node.property.name === 'Math' &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_OBJECTS.has(node.object.name)
  );
}

/** `Math.random`, `Math['random']` or `globalThis.Math.random`, as a value. */
function isMathRandomMember(raw: TSESTree.Node): boolean {
  const node = unwrapExpression(raw as TSESTree.Expression);
  if (node.type !== AST_NODE_TYPES.MemberExpression || !isMath(node.object)) {
    return false;
  }
  const { property } = node;
  return node.computed
    ? property.type === AST_NODE_TYPES.Literal && property.value === 'random'
    : property.type === AST_NODE_TYPES.Identifier && property.name === 'random';
}

/**
 * A call of `Math.random`: directly, through a `const` alias
 * (`const r = Math.random; r()`), or destructured
 * (`const { random } = Math; random()`).
 */
function isMathRandom(node: TSESTree.CallExpression, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const callee = unwrapExpression(node.callee as TSESTree.Expression);
  if (isMathRandomMember(callee)) {
    return true;
  }
  if (callee.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(callee), callee);
  const def = variable?.defs[0];
  if (variable == null || variable.defs.length !== 1 || def?.type !== 'Variable' || def.parent.kind !== 'const' || def.node.init === null) {
    return false;
  }
  const { id, init } = def.node;
  if (id.type === AST_NODE_TYPES.Identifier) {
    return isMathRandomMember(init);
  }
  if (id.type !== AST_NODE_TYPES.ObjectPattern || !isMath(init)) {
    return false;
  }
  return id.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      property.key.name === 'random' &&
      property.value.type === AST_NODE_TYPES.Identifier &&
      property.value.name === callee.name,
  );
}

function isFunction(
  node: TSESTree.Node,
): node is TSESTree.FunctionDeclaration | TSESTree.FunctionExpression | TSESTree.ArrowFunctionExpression {
  return (
    node.type === AST_NODE_TYPES.FunctionDeclaration ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression
  );
}

/** The static name of a key or binding target, when it has one. */
function staticName(node: TSESTree.Node | null | undefined): string | undefined {
  if (node == null) {
    return undefined;
  }
  if (node.type === AST_NODE_TYPES.Identifier || node.type === AST_NODE_TYPES.PrivateIdentifier) {
    return node.name;
  }
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === AST_NODE_TYPES.MemberExpression) {
    return node.computed ? staticName(node.property.type === AST_NODE_TYPES.Literal ? node.property : null) : staticName(node.property);
  }
  return undefined;
}

/** The name a node is stored under: a `const` binding, an assignment target, a property. */
function storedName(node: TSESTree.Node): string | undefined {
  switch (node.type) {
    case AST_NODE_TYPES.VariableDeclarator:
      return staticName(node.id);
    case AST_NODE_TYPES.AssignmentExpression:
      return staticName(node.left);
    case AST_NODE_TYPES.Property:
    case AST_NODE_TYPES.PropertyDefinition:
    case AST_NODE_TYPES.MethodDefinition:
      return node.computed && node.key.type !== AST_NODE_TYPES.Literal ? undefined : staticName(node.key);
    default:
      return undefined;
  }
}

/** The name of a function: its own id, or what it is stored under. */
function functionName(
  fn: TSESTree.FunctionDeclaration | TSESTree.FunctionExpression | TSESTree.ArrowFunctionExpression,
): string | undefined {
  if (fn.id != null) {
    return fn.id.name;
  }
  return storedName(fn.parent);
}

function isStatement(node: TSESTree.Node): boolean {
  return (
    node.type.endsWith('Statement') ||
    node.type.endsWith('Declaration') ||
    node.type === AST_NODE_TYPES.Program ||
    node.type === AST_NODE_TYPES.ClassBody
  );
}

export const noInsecureRandomInSecurityContextRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        '`Math.random()` must not mint a token, key, secret, nonce, password, salt or OTP; use `crypto.randomBytes`, `randomInt`, `randomUUID` or `getRandomValues`.',
      cwe: ['CWE-338'],
      owasp: ['A02:2021'],
      securitySeverity: 5.9,
    },
    schema: [optionSchema],
    messages: {
      insecureRandom:
        '`Math.random()` in {{where}} is predictable: a few outputs reveal its state, and with it every other value. Use `crypto.randomBytes`, `crypto.randomInt`, `crypto.randomUUID` or `crypto.getRandomValues` for anything an attacker must not guess.',
    },
  },
  defaultOptions: [{ names: [...DEFAULT_SECURITY_NAMES] }],
  create(context, [options]) {
    if (fileMatchesAnyGlob(context.filename, resolveAllowIn(options, [], []), context.cwd)) {
      return {};
    }
    const patterns = (options.names ?? DEFAULT_SECURITY_NAMES).map(nameWords).filter((words) => words.length > 0);
    const matches = (name: string | undefined): name is string =>
      name !== undefined && patterns.some((pattern) => matchesWords(nameWords(name), pattern));

    const base = context.filename.split(/[\\/]/u).at(-1) ?? '';
    const fileWords = base.replace(/\.[^.]*$/u, '');

    /** Where the call sits in a security context, as the message phrases it. */
    const securityContext = (call: TSESTree.CallExpression): string | undefined => {
      // The bindings the value lands in, up to its statement.
      for (let node: TSESTree.Node | null | undefined = call.parent; node != null; node = node.parent) {
        if (isFunction(node)) {
          break;
        }
        const name = storedName(node);
        if (matches(name)) {
          return `the binding \`${name}\``;
        }
        if (isStatement(node) && node.type !== AST_NODE_TYPES.VariableDeclaration) {
          break;
        }
      }
      // Every function around it.
      for (let node: TSESTree.Node | null | undefined = call.parent; node != null; node = node.parent) {
        if (isFunction(node)) {
          const name = functionName(node);
          if (matches(name)) {
            return `the function \`${name}\``;
          }
        }
      }
      return matches(fileWords) ? `the file \`${base}\`` : undefined;
    };

    return {
      CallExpression(node: TSESTree.CallExpression): void {
        if (!isMathRandom(node, context.sourceCode)) {
          return;
        }
        const where = securityContext(node);
        if (where !== undefined) {
          context.report({ node, messageId: 'insecureRandom', data: { where } });
        }
      },
    };
  },
});
