import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import type { JSONSchema4 } from '@typescript-eslint/utils/json-schema';

import { createRule } from '../createRule';

const RULE_NAME = 'props-must-be-visual';

export interface PropsMustBeVisualOptions {
  readonly denyPropNames?: readonly string[];
}

type RuleOptions = [PropsMustBeVisualOptions];
type MessageIds = 'nonVisualProp';

/*
 * Component props describe what to render, not who is acting or what secret to
 * use. Prop names that look like auth/business identity (`userId`,
 * `currentUser`, `sessionId`) or secrets at rest (`token`, `jwt`, `secret`,
 * `apiKey`) are flagged: pass derived/display values instead, and read
 * identity/secrets in the hook. A live `password` typed into a form is a
 * legitimate visual input (a strength meter must receive it), so it is not on
 * the denylist.
 *
 * A name alone is a weak signal, so the declared type is read too. A secret name
 * (`token`, `secret`, ...) reports only for a `string`, `number`, `unknown`,
 * `any` or untyped member: a flag, a callback or a named object type is not
 * taken for the secret. An identity name, and any custom pattern, reports on
 * every type that can carry the value: not a boolean, a function, a React node
 * or element, another `*Props` object or an indexed access. A secret name that
 * ends in `Id` (`credentialId`) is the id of a record, not the secret, and a
 * captcha result (`captchaToken`) is made in the browser to be sent once.
 *
 * A default name has to end where a word of the member name ends, so
 * `currentUsername` is not `currentUser`. A `.ts` module that imports nothing
 * from React and names no `React` or `JSX` type cannot render, so its `*Props`
 * are the arguments of something else (a query, a factory).
 *
 * `denyPropNames` entries are matched as case-insensitive regular expressions
 * against each member of any `*Props` interface / object-type-literal. The rule
 * keys off the `*Props` naming convention and is layout-independent.
 */
const IDENTITY_PROP_NAMES: readonly string[] = ['^userId$', '^userIds$', '^currentUser', '^sessionId$'];

const SECRET_PROP_NAMES: readonly string[] = [
  // Anchored at the end so a design `tokens` list, a `tokenCount` or a
  // `showSecretField` flag is not taken for the secret itself.
  'token$',
  'jwt',
  'secret$',
  'apiKey',
  'credential',
];

const DEFAULT_DENY_PROP_NAMES: readonly string[] = [...IDENTITY_PROP_NAMES, ...SECRET_PROP_NAMES];

const optionSchema: JSONSchema4 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    denyPropNames: { type: 'array', items: { type: 'string' }, uniqueItems: true },
  },
};

/** A file the TypeScript parser reads no JSX in. */
const PLAIN_MODULE_RE = /\.[cm]?ts$/;

/** `react`, `react-dom`, `preact`, `@scope/react-thing`, `lucide-react`. */
const REACT_MODULE_RE = /(?:^|[/@-])p?react(?:$|[/-])/;

/** A `React.ReactNode` or `JSX.Element` that needs no import. */
const REACT_NAMESPACE_RE = /\b(?:React|JSX)\./;

/** The module named after `from`, `import` or `require`, in any of their forms. */
const MODULE_NAME_RE = /\b(?:from|import|require)\s*(?:\(\s*)?['"]([^'"\n]+)['"]/g;

/** Whether nothing says the file has anything to do with rendering. */
function cannotRender(filename: string, text: string): boolean {
  return (
    PLAIN_MODULE_RE.test(filename) &&
    !REACT_NAMESPACE_RE.test(text) &&
    !Array.from(text.matchAll(MODULE_NAME_RE)).some((match) => REACT_MODULE_RE.test(match[1] ?? ''))
  );
}

/** The result of a captcha challenge: made in the browser, sent once. */
const CAPTCHA_RESULT_RE = /^(?:captcha|recaptcha|turnstile|hcaptcha)Token$/i;

/** What may follow a whole word in a camel or snake case name: not more of it. */
const WORD_END_RE = /^s?(?![a-z])/;

/** Whether a built-in pattern matches up to the end of a word, or of its plural. */
function matchesWords(pattern: RegExp, name: string): boolean {
  const match = pattern.exec(name);
  return match !== null && WORD_END_RE.test(name.slice(match.index + match[0].length));
}

function isPropsInterface(name: string): boolean {
  return /Props$/.test(name);
}

function propertyName(member: TSESTree.TypeElement): string | null {
  if (
    member.type === AST_NODE_TYPES.TSPropertySignature &&
    member.key.type === AST_NODE_TYPES.Identifier
  ) {
    return member.key.name;
  }
  return null;
}

/**
 * Compile each `denyPropNames` source into a case-insensitive RegExp, turning a
 * malformed entry into a controlled, actionable config error (naming the bad
 * pattern) instead of an opaque SyntaxError that aborts the whole lint run.
 */
export function compileDenyPropNames(sources: readonly string[]): RegExp[] {
  return sources.map((source) => {
    try {
      return new RegExp(source, 'i');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Invalid \`denyPropNames\` entry for ${RULE_NAME}: ${JSON.stringify(source)} is not a valid regular expression (${reason}).`,
        { cause: error },
      );
    }
  });
}

const IDENTITY_PATTERNS = compileDenyPropNames(IDENTITY_PROP_NAMES);
const SECRET_PATTERNS = compileDenyPropNames(SECRET_PROP_NAMES);

/** Types that may hold a secret as it is. */
const SECRET_CARRIERS: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.TSStringKeyword,
  AST_NODE_TYPES.TSNumberKeyword,
  AST_NODE_TYPES.TSUnknownKeyword,
  AST_NODE_TYPES.TSAnyKeyword,
]);

/** React and JSX types of things to render or to call, matched by spelling. */
const RENDER_TYPE_RE =
  /^(?:(?:React\.)?(?:ReactNode|ReactElement|ReactPortal|JSX\.Element|ComponentType|ElementType|FC|FunctionComponent|ComponentClass|Dispatch)|VoidFunction|Function|(?:React\.)?\w+EventHandler)$|Props$/;

function typeNameText(name: TSESTree.EntityName): string {
  if (name.type === AST_NODE_TYPES.Identifier) return name.name;
  return name.type === AST_NODE_TYPES.TSQualifiedName ? `${typeNameText(name.left)}.${name.right.name}` : '';
}

/** The members of a union, without `null` and `undefined`. */
function typeMembers(type: TSESTree.TypeNode): TSESTree.TypeNode[] {
  if (type.type === AST_NODE_TYPES.TSUnionType) return type.types.flatMap(typeMembers);
  return type.type === AST_NODE_TYPES.TSNullKeyword || type.type === AST_NODE_TYPES.TSUndefinedKeyword ? [] : [type];
}

/** True when a member of this type cannot be the identity value itself. */
function cannotCarry(type: TSESTree.TypeNode): boolean {
  switch (type.type) {
    case AST_NODE_TYPES.TSBooleanKeyword:
    case AST_NODE_TYPES.TSNeverKeyword:
    case AST_NODE_TYPES.TSFunctionType:
    case AST_NODE_TYPES.TSConstructorType:
    case AST_NODE_TYPES.TSIndexedAccessType:
      return true;
    case AST_NODE_TYPES.TSLiteralType:
      return type.literal.type === AST_NODE_TYPES.Literal && typeof type.literal.value === 'boolean';
    case AST_NODE_TYPES.TSTypeReference:
      return RENDER_TYPE_RE.test(typeNameText(type.typeName));
    default:
      return false;
  }
}

/** `credentialId`, `apiKeyID`, `credential_ids`; case matters, so `Paid` is a word. */
const RECORD_ID_RE = /(?:Id|ID|_id)s?$/;

/** A name that only the built-in secret patterns deny, as opposed to an identity name. */
function isSecretName(name: string): boolean {
  return (
    SECRET_PATTERNS.some((pattern) => matchesWords(pattern, name)) &&
    !IDENTITY_PATTERNS.some((pattern) => matchesWords(pattern, name))
  );
}

/** Whether the declared type of a denied member leaves the name standing. */
function typeCanCarry(secret: boolean, type: TSESTree.TypeNode | undefined): boolean {
  if (type === undefined) return true;
  const members = typeMembers(type);
  if (members.length === 0) return true;
  return secret
    ? members.every((member) => SECRET_CARRIERS.has(member.type))
    : !members.every(cannotCarry);
}

export const propsMustBeVisualRule = createRule<RuleOptions, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description:
        'Component props must be visual. Auth/business-identity and credential prop names (`userId`, `currentUser`, `*token*`, `*jwt*`, `*secret*`, `apiKey`, ...) are disallowed. A live `password` input is a legitimate visual concern and is intentionally allowed.',
    },
    schema: [optionSchema],
    messages: {
      nonVisualProp:
        'Prop `{{prop}}` looks like auth/business logic, not a visual concern. Pass a derived/display value and read identity or secrets in the hook.',
    },
  },
  defaultOptions: [{ denyPropNames: [...DEFAULT_DENY_PROP_NAMES] }],
  create(context, [options]) {
    const sources = options.denyPropNames ?? DEFAULT_DENY_PROP_NAMES;
    const builtIn = compileDenyPropNames(sources.filter((source) => DEFAULT_DENY_PROP_NAMES.includes(source)));
    const custom = compileDenyPropNames(sources.filter((source) => !DEFAULT_DENY_PROP_NAMES.includes(source)));

    function isDenied(name: string): boolean {
      return (
        custom.some((pattern) => pattern.test(name)) ||
        (!CAPTCHA_RESULT_RE.test(name) && builtIn.some((pattern) => matchesWords(pattern, name)))
      );
    }

    /** A built-in secret name. A pattern of the user's own that matches it is read like an identity name. */
    function isBuiltInSecret(name: string): boolean {
      return isSecretName(name) && !custom.some((pattern) => pattern.test(name));
    }

    function checkMembers(members: readonly TSESTree.TypeElement[]): void {
      for (const member of members) {
        const name = propertyName(member);
        const type = (member as TSESTree.TSPropertySignature).typeAnnotation?.typeAnnotation;
        if (name === null || !isDenied(name)) continue;
        const secret = isBuiltInSecret(name);
        // `credentialId` is the id of a record, not the secret in it.
        if (!(secret && RECORD_ID_RE.test(name)) && typeCanCarry(secret, type)) {
          context.report({ node: member, messageId: 'nonVisualProp', data: { prop: name } });
        }
      }
    }

    const { sourceCode } = context;
    if (cannotRender(context.filename, sourceCode.text)) {
      return {};
    }

    return {
      TSInterfaceDeclaration(node): void {
        if (!isPropsInterface(node.id.name)) {
          return;
        }
        checkMembers(node.body.body);
      },
      // `type XProps = { ... }` — an object type literal alias is a props surface
      // just like an interface.
      TSTypeAliasDeclaration(node): void {
        if (
          !isPropsInterface(node.id.name) ||
          node.typeAnnotation.type !== AST_NODE_TYPES.TSTypeLiteral
        ) {
          return;
        }
        checkMembers(node.typeAnnotation.members);
      },
    };
  },
});
