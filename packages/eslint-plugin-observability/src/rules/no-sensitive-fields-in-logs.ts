import {
  AST_NODE_TYPES,
  calleeName,
  isNode,
  type TSESTree,
  unwrapTypeWrappers,
} from '@noctcore/eslint-utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';
import {
  DEFAULT_LOG_METHODS,
  DEFAULT_LOGGERS,
  type LoggerCallOptions,
  loggerCallMatcher,
  loggerCallMethod,
  loggerCallOptionProperties,
  makeNameMatcher,
  plainSegments,
} from '../utils';

const RULE_NAME = 'no-sensitive-fields-in-logs';

export interface NoSensitiveFieldsInLogsOptions extends LoggerCallOptions {
  readonly denyNames?: readonly string[];
  readonly redactors?: readonly string[];
  readonly allowNames?: readonly string[];
  readonly matchPlurals?: boolean;
}

type RuleOptions = [NoSensitiveFieldsInLogsOptions];
type MessageIds = 'sensitiveField';

/*
 * A name-heuristic tripwire for secrets in logs. Any identifier, member-access,
 * or object-property NAME inside a logger call that matches the denylist
 * (`password`, `token`, `secret`, ...) is very likely leaking a credential into
 * a log sink. This is a HEURISTIC (it reads names, never what a variable holds).
 *
 * Matching is name-segment aware to keep the signal: a single-word denyName
 * (`token`) matches a camelCase / snake_case SEGMENT (`accessToken`,
 * `access_token`) but not a longer word that merely contains it (`tokenize`,
 * `tokenizer`). A multi-word denyName (`apiKey`) matches on the compacted name
 * (`myApiKey` → `myapikey` contains `apikey`). String LITERAL arguments are never
 * inspected — only names — so `log.info('password reset sent')` is fine.
 *
 * A call to a redactor (`redact(token)`, `mask(user.password)`, configurable via
 * `redactors`) is a boundary: the walk does not enter it, and an object key whose
 * value is a redactor call is not reported. Names that read as a flag, a count or
 * a timestamp about the secret rather than the secret itself are exempt
 * (`hasPassword`, `isTokenValid`, `tokenCount`, `passwordLength`,
 * `tokenExpiresAt`, `cookieConsent`), and so is the id of a token or API key
 * record (`tokenId`, `apiKeyId`).
 *
 * Two shapes are skipped whole, because what they write is not the secret: an
 * object key over a fixed value (`{ password: 'x' }`, which only repeats the
 * source) and the object a length, a size or other metadata is read from
 * (`secret.length`, `accessToken.expires_at`). A fixed value that a later spread
 * or `Object.assign` source can write over is not fixed. A method that is called
 * is not such a read, whatever its name: `token.charAt(0)` writes part of the
 * token.
 *
 * Names split on acronym runs too (`CSRFToken` is `csrf`, `token`), and with
 * `matchPlurals` a plural segment matches its singular denyName (`passwords`).
 */
const DEFAULT_DENY_NAMES: readonly string[] = [
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'apiKey',
  'ssn',
];

const DEFAULT_REDACTORS: readonly string[] = ['redact', 'mask'];

/** A leading segment that makes a name a flag about the field (`hasPassword`). */
const FLAG_PREFIXES: ReadonlySet<string> = new Set([
  'is',
  'has',
  'should',
  'can',
  'did',
  'was',
  'needs',
  'show',
]);

/** A trailing segment that makes a name metadata about the field (`tokenCount`). */
const METADATA_SUFFIXES: ReadonlySet<string> = new Set([
  'count',
  'length',
  'size',
  'ttl',
  'at',
  'in',
  'expires',
  'expiry',
  'consent',
  'enabled',
  'required',
]);

/** The words before a trailing `in` that make it a countdown (`expiresIn`), not a name (`linkedIn`). */
const EXPIRY_WORDS: ReadonlySet<string> = new Set(['expire', 'expires', 'expiry', 'expiration']);

/** True for `tokenId` and `apiKeyId`: the id of the record, not the credential in it. */
function isRecordId(segs: readonly string[]): boolean {
  return /(?:^| )(?:token|api ?key) id$/.test(segs.join(' '));
}

/** True when a name reads as a flag, count, timestamp or record id rather than the value. */
function isMetadataName(name: string): boolean {
  // Plain segments: an acronym split must not create a flag prefix (`DIDAccessToken`).
  const segs = plainSegments(name);
  if (segs.length < 2) {
    return false;
  }
  return (
    FLAG_PREFIXES.has(segs[0] ?? '') ||
    METADATA_SUFFIXES.has(segs[segs.length - 1] ?? '') ||
    isRecordId(segs)
  );
}

/** A property read that yields a fact about its object, not the object (`secret.length`). */
function readsMetadata(node: TSESTree.Node): boolean {
  if (
    node.type !== AST_NODE_TYPES.MemberExpression ||
    node.computed ||
    node.property?.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }
  const { name } = node.property;
  if (name === 'length' || name === 'size') {
    return true;
  }
  // A property read goes quiet with everything inside it, so a bare `in` is not enough, and
  // `did` can be a decentralised identifier (`didPrivateKey`).
  const segs = plainSegments(name);
  if (
    segs[0] === 'did' ||
    (segs[segs.length - 1] === 'in' && !EXPIRY_WORDS.has(segs[segs.length - 2] ?? ''))
  ) {
    return false;
  }
  return isMetadataName(name);
}

/** The member a call runs, seen through `?.`, `!` and `as`. */
function calledExpression(callee: TSESTree.Node): TSESTree.Node {
  const inner = unwrapTypeWrappers(callee);
  return inner.type === AST_NODE_TYPES.ChainExpression
    ? unwrapTypeWrappers(inner.expression)
    : inner;
}

/**
 * The children of `node` that a later spread, or a later `Object.assign` source, can write over.
 * A fixed value there is only a default, and what is logged may come from runtime.
 */
function writtenOver(node: TSESTree.Node): readonly TSESTree.Node[] {
  if (node.type === AST_NODE_TYPES.ObjectExpression) {
    const properties = node.properties ?? [];
    const lastSpread = properties.map((p) => p.type).lastIndexOf(AST_NODE_TYPES.SpreadElement);
    return properties.slice(0, Math.max(lastSpread, 0));
  }
  if (
    node.type === AST_NODE_TYPES.CallExpression &&
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    node.callee.object.type === AST_NODE_TYPES.Identifier &&
    node.callee.object.name === 'Object' &&
    calleeName(node.callee) === 'assign'
  ) {
    return node.arguments.slice(0, -1);
  }
  return [];
}

/** A key over a literal or a template without expressions. */
function isFixedProperty(node: TSESTree.Node): boolean {
  if (node.type !== AST_NODE_TYPES.Property || node.computed) {
    return false;
  }
  const { value } = node;
  return (
    value?.type === AST_NODE_TYPES.Literal ||
    (value?.type === AST_NODE_TYPES.TemplateLiteral && !value.expressions?.length)
  );
}

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    denyNames: {
      type: 'array',
      items: { type: 'string' },
      description: 'Field names to treat as sensitive (case-insensitive, segment-aware); replaces the default denylist.',
    },
    redactors: {
      type: 'array',
      items: { type: 'string' },
      description: 'Function names whose call output is safe to log; the walk does not enter their arguments.',
    },
    allowNames: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact names never reported, even when they match the denylist.',
    },
    matchPlurals: {
      type: 'boolean',
      description:
        'Also match a plural segment against a single-word denyName (`passwords`, `authTokens`, `addresses`, `policies`). Default false.',
    },
    ...loggerCallOptionProperties,
  },
};

export const noSensitiveFieldsInLogsRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'A logger call must not reference an identifier, property, or object key whose name matches a sensitive-field denylist (password, token, secret, ...). Redact it before logging.',
    },
    schema: [optionSchema],
    messages: {
      sensitiveField:
        '`{{name}}` looks like a sensitive field being written to a log sink. Pass it through a redactor (e.g. `redact({{name}})`) or omit it, because logs are long-lived and widely readable.',
    },
  },
  defaultOptions: [
    {
      denyNames: DEFAULT_DENY_NAMES,
      redactors: DEFAULT_REDACTORS,
      allowNames: [],
      matchPlurals: false,
      loggers: DEFAULT_LOGGERS,
      methods: DEFAULT_LOG_METHODS,
    },
  ],
  create(context, [options]) {
    const denied = makeNameMatcher(options.denyNames ?? DEFAULT_DENY_NAMES, {
      matchPlurals: options.matchPlurals === true,
    });
    const redactors = new Set(options.redactors ?? DEFAULT_REDACTORS);
    const allowNames = new Set(options.allowNames ?? []);
    const matcher = loggerCallMatcher(options);

    const matches = (name: string): boolean =>
      !allowNames.has(name) && !isMetadataName(name) && denied(name);

    const isRedactorCall = (node: TSESTree.Node): boolean => {
      if (node.type !== AST_NODE_TYPES.CallExpression) {
        return false;
      }
      const name = calleeName(node.callee);
      return name !== null && redactors.has(name);
    };

    const keys = context.sourceCode.visitorKeys;
    /** The callees met on the way down: a member that is called is not a metadata read. */
    const called = new WeakSet<TSESTree.Node>();

    /**
     * Descent over an argument subtree along the parser's visitor keys, pruning
     * redactor calls, object properties whose value is a redactor call or is fixed
     * and not written over, and the object that only metadata is read from.
     */
    function walk(
      node: TSESTree.Node,
      visit: (n: TSESTree.Node) => void,
      overwritable = false,
    ): void {
      if (isRedactorCall(node)) {
        return;
      }
      if (node.type === AST_NODE_TYPES.Property && isRedactorCall(node.value)) {
        return;
      }
      if ((!overwritable && isFixedProperty(node)) || (readsMetadata(node) && !called.has(node))) {
        return;
      }
      if (node.type === AST_NODE_TYPES.CallExpression) {
        called.add(calledExpression(node.callee));
      }
      visit(node);
      const covered = new Set(writtenOver(node));
      const enter = (child: TSESTree.Node): void => {
        walk(child, visit, overwritable || covered.has(child));
      };
      for (const key of keys[node.type] ?? []) {
        const value: unknown = Reflect.get(node, key);
        if (Array.isArray(value)) {
          for (const child of value) {
            if (isNode(child)) {
              enter(child);
            }
          }
        } else if (isNode(value)) {
          enter(value);
        }
      }
    }

    return {
      CallExpression(node): void {
        if (loggerCallMethod(node, matcher) === null) {
          return;
        }
        const reported = new Set<number>();
        const report = (name: string, target: TSESTree.Node): void => {
          const at = target.range[0];
          if (reported.has(at)) {
            return;
          }
          reported.add(at);
          context.report({
            node: target,
            messageId: 'sensitiveField',
            data: { name },
          });
        };

        for (const arg of node.arguments) {
          walk(arg, (n) => {
            if (n.type === AST_NODE_TYPES.Identifier && matches(n.name)) {
              report(n.name, n);
            } else if (
              n.type === AST_NODE_TYPES.Property &&
              n.key.type === AST_NODE_TYPES.Literal &&
              typeof n.key.value === 'string' &&
              matches(n.key.value)
            ) {
              report(n.key.value, n.key);
            }
          });
        }
      },
    };
  },
});
