import { findVariable } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import { calleeText, constInitOf, squash, unwrapExpression } from '../utils';

const RULE_NAME = 'crypto-key-from-config-must-be-decoded';

export interface CryptoKeyFromConfigMustBeDecodedOptions {
  /**
   * Config getters whose result is a raw configured string, as callee paths
   * without the call: `configService.getOrThrow`. A longer path ending in an
   * entry matches it (`this.configService.get` matches `configService.get`).
   * Replaces the defaults.
   */
  readonly configGetters?: readonly string[];
}

type RuleOptions = [CryptoKeyFromConfigMustBeDecodedOptions];
type MessageIds = 'rawConfigKey';

export const DEFAULT_CONFIG_GETTERS: readonly string[] = [
  'configService.get',
  'configService.getOrThrow',
  'this.config.get',
  'this.config.getOrThrow',
];

/*
 * A key in config or the environment is a string: usually base64 or hex text
 * that encodes the real key bytes. Passed straight to `createHmac` or
 * `createCipheriv`, Node takes the UTF-8 bytes of that text as the key. For a
 * cipher that is a key of the wrong strength (a 44-character base64 string is
 * not the 32 bytes it encodes, and the call throws or, for a short one, the
 * text is the key); for an HMAC it silently works, which is worse: the master
 * encryption key doubles as a MAC key, skipping whatever decoding and length
 * checks the project's key loader applies, and one value now protects two
 * purposes.
 *
 * Reported: the key argument (the second) of `createHmac`, `createCipheriv`
 * and `createDecipheriv` (bare or as a member, `crypto.createHmac`) when it is
 * a raw config read: a call to a configured getter (`configService.get(...)`,
 * `configService.getOrThrow(...)`, `this.config.get(...)` by default) or a
 * `process.env` read (also `process.env?.X`, and through a `const` that holds
 * `process.env`), directly, through one `const` binding, or destructured from
 * `process.env` or a getter's result (`const { KEY } = process.env`), and
 * through wrappers that keep the text: `as` / `!`, `??` / `||`, `String(x)`,
 * `x.trim()`, `x.toString()`, `new TextEncoder().encode(x)` and
 * `Buffer.from(x)` with no encoding or a text one (`utf8`, `latin1`, ...).
 *
 * Left alone: `Buffer.from(x, 'base64' | 'base64url' | 'hex')`, and every other
 * call (`hkdfSync`, `scryptSync`, `pbkdf2Sync`, a project decoder such as
 * `parseSecretKey(...)`): a function that takes the configured text and returns
 * a key is a decoder or a derivation, and the rule does not guess otherwise.
 * Keys from parameters, fields and `let` bindings are not followed.
 */

const KEY_CALLS: ReadonlySet<string> = new Set(['createHmac', 'createCipheriv', 'createDecipheriv']);
/** Encodings under which `Buffer.from(text, enc)` keeps the text's own bytes. */
const TEXT_ENCODINGS: ReadonlySet<string> = new Set([
  'utf8',
  'utf-8',
  'latin1',
  'binary',
  'ascii',
  'ucs2',
  'ucs-2',
  'utf16le',
  'utf-16le',
]);
const TEXT_METHODS: ReadonlySet<string> = new Set(['trim', 'toString', 'trimStart', 'trimEnd']);
const MAX_DEPTH = 8;

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    configGetters: {
      type: 'array',
      items: { type: 'string' },
      uniqueItems: true,
      description:
        "Config getters whose result is a raw configured string, as callee paths without the call (`configService.getOrThrow`). A longer path ending in an entry matches it (`this.configService.get` matches `configService.get`). Replaces the defaults (`configService.get`, `configService.getOrThrow`, `this.config.get`, `this.config.getOrThrow`). `process.env` reads are always raw.",
    },
  },
};

function memberName(node: TSESTree.Node): string | undefined {
  if (node.type !== AST_NODE_TYPES.MemberExpression) {
    return undefined;
  }
  if (!node.computed && node.property.type === AST_NODE_TYPES.Identifier) {
    return node.property.name;
  }
  return node.property.type === AST_NODE_TYPES.Literal && typeof node.property.value === 'string'
    ? node.property.value
    : undefined;
}

/** The name a crypto call is made by: `createHmac(...)` or `crypto.createHmac(...)`. */
function keyCallName(node: TSESTree.CallExpression): string | undefined {
  const callee = unwrapExpression(node.callee as TSESTree.Expression);
  const name = callee.type === AST_NODE_TYPES.Identifier ? callee.name : memberName(callee);
  return name !== undefined && KEY_CALLS.has(name) ? name : undefined;
}

function isProcessEnvText(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  return squash(sourceCode.getText(node)).replace(/\?\./gu, '.') === 'process.env';
}

/** The `const` binding an identifier resolves to: its declarator, when it is the only definition. */
function constDeclarator(node: TSESTree.Identifier, sourceCode: Readonly<TSESLint.SourceCode>): TSESTree.VariableDeclarator | undefined {
  const variable = findVariable(sourceCode.getScope(node), node);
  const def = variable?.defs[0];
  if (variable == null || variable.defs.length !== 1 || def?.type !== 'Variable' || def.parent.kind !== 'const' || def.node.init === null) {
    return undefined;
  }
  return def.node;
}

/** The key a destructuring pattern reads into `name`: `KEY` for `{ KEY }` and `{ KEY: name }`. */
function destructuredKey(pattern: TSESTree.ObjectPattern, name: TSESTree.Identifier): string | undefined {
  for (const property of pattern.properties) {
    if (property.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    const value = property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
    if (value.type !== AST_NODE_TYPES.Identifier || value.name !== name.name) {
      continue;
    }
    if (property.computed) {
      return property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string' ? property.key.value : undefined;
    }
    return property.key.type === AST_NODE_TYPES.Identifier ? property.key.name : undefined;
  }
  return undefined;
}

export const cryptoKeyFromConfigMustBeDecodedRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'A `createHmac` / `createCipheriv` / `createDecipheriv` key must be decoded or derived, not the raw string read from config or `process.env`.',
      cwe: ['CWE-326'],
      owasp: ['A02:2021'],
      securitySeverity: 5.3,
    },
    schema: [optionSchema],
    messages: {
      rawConfigKey:
        '`{{call}}` is keyed with the raw configured string `{{source}}`, so the key is the text of the value, not the bytes it encodes, and it skips the checks your key loader applies. Decode it (`Buffer.from(value, \'base64\')`, your key parser) or derive a purpose-bound subkey (`hkdfSync`).',
    },
  },
  defaultOptions: [{ configGetters: [...DEFAULT_CONFIG_GETTERS] }],
  create(context, [options]) {
    const { sourceCode } = context;
    const getters = (options.configGetters ?? DEFAULT_CONFIG_GETTERS).map(squash);

    const isConfigGetter = (call: TSESTree.CallExpression): boolean => {
      const path = calleeText(call.callee, { allowThis: true });
      if (path === null) {
        return false;
      }
      const text = squash(path);
      return getters.some((getter) => text === getter || text.endsWith(`.${getter}`));
    };

    /** True for `process.env`, `process?.env`, or a `const` in this file that holds it. */
    const isEnvObject = (raw: TSESTree.Node): boolean => {
      const node = unwrapExpression(raw as TSESTree.Expression);
      if (isProcessEnvText(node, sourceCode)) {
        return true;
      }
      if (node.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const declarator = constDeclarator(node, sourceCode);
      return (
        declarator?.id.type === AST_NODE_TYPES.Identifier &&
        declarator.init !== null &&
        isProcessEnvText(unwrapExpression(declarator.init), sourceCode)
      );
    };

    const textOf = (node: TSESTree.Node): string => sourceCode.getText(node).replace(/\s+/gu, ' ');

    /** The raw config read `raw` carries unchanged, as source text, if any. */
    const rawRead = (raw: TSESTree.Node, depth: number, hopped: boolean): string | undefined => {
      if (depth > MAX_DEPTH || raw.type === AST_NODE_TYPES.SpreadElement) {
        return undefined;
      }
      const node = unwrapExpression(raw as TSESTree.Expression);
      const next = (child: TSESTree.Node | undefined, hop = hopped): string | undefined =>
        child === undefined ? undefined : rawRead(child, depth + 1, hop);

      switch (node.type) {
        case AST_NODE_TYPES.Identifier: {
          if (hopped) {
            return undefined;
          }
          const declarator = constDeclarator(node, sourceCode);
          if (declarator?.id.type === AST_NODE_TYPES.ObjectPattern && declarator.init !== null) {
            // `const { KEY } = process.env`, `const { KEY: k } = configService.get('crypto')`
            const key = destructuredKey(declarator.id, node);
            const init = unwrapExpression(declarator.init);
            if (key === undefined) {
              return undefined;
            }
            if (isEnvObject(init)) {
              return `process.env.${key}`;
            }
            return init.type === AST_NODE_TYPES.CallExpression && isConfigGetter(init) ? `${textOf(init)}.${key}` : undefined;
          }
          return next(constInitOf(node, sourceCode), true);
        }
        case AST_NODE_TYPES.ChainExpression:
          return next(node.expression);
        case AST_NODE_TYPES.MemberExpression:
          return isEnvObject(node.object) ? squash(sourceCode.getText(node)) : undefined;
        case AST_NODE_TYPES.LogicalExpression:
          return node.operator === '&&' ? undefined : (next(node.left) ?? next(node.right));
        case AST_NODE_TYPES.TemplateLiteral:
          return node.expressions.length === 1 && node.quasis.every((quasi) => quasi.value.cooked === '')
            ? next(node.expressions[0])
            : undefined;
        case AST_NODE_TYPES.CallExpression: {
          if (isConfigGetter(node)) {
            return textOf(node);
          }
          const { callee } = node;
          if (callee.type === AST_NODE_TYPES.Identifier && callee.name === 'String') {
            return next(node.arguments[0]);
          }
          const method = memberName(callee);
          if (callee.type !== AST_NODE_TYPES.MemberExpression || method === undefined) {
            return undefined;
          }
          if (TEXT_METHODS.has(method)) {
            return next(callee.object);
          }
          // `new TextEncoder().encode(text)`: the same UTF-8 bytes of the text.
          if (
            method === 'encode' &&
            callee.object.type === AST_NODE_TYPES.NewExpression &&
            callee.object.callee.type === AST_NODE_TYPES.Identifier &&
            callee.object.callee.name === 'TextEncoder'
          ) {
            return next(node.arguments[0]);
          }
          if (method === 'from' && callee.object.type === AST_NODE_TYPES.Identifier && callee.object.name === 'Buffer') {
            const encoding = node.arguments[1];
            if (encoding === undefined) {
              return next(node.arguments[0]);
            }
            return encoding.type === AST_NODE_TYPES.Literal &&
              typeof encoding.value === 'string' &&
              TEXT_ENCODINGS.has(encoding.value.toLowerCase())
              ? next(node.arguments[0])
              : undefined;
          }
          return undefined;
        }
        default:
          return undefined;
      }
    };

    return {
      CallExpression(node: TSESTree.CallExpression): void {
        const call = keyCallName(node);
        const key = node.arguments[1];
        if (call === undefined || key === undefined) {
          return;
        }
        const source = rawRead(key, 0, false);
        if (source === undefined) {
          return;
        }
        context.report({ node: key, messageId: 'rawConfigKey', data: { call, source } });
      },
    };
  },
});
