import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

/*
 * Layout-independent AST helpers for this package's rules. Helpers every plugin
 * needs come from `@noctcore/eslint-utils`, a runtime dependency of each plugin.
 */

// Shared with the other plugins through @noctcore/eslint-utils.
export { calleePath as calleeText } from '@noctcore/eslint-utils';

/** Drops all whitespace so configured source text matches however the code is wrapped. */
export function squash(text: string): string {
  return text.replace(/\s+/gu, '');
}

/**
 * Peels wrappers that do not change a value: `as`, `satisfies`, `!`, `<T>x` and
 * `await`. `await` is included because a sanitizer or signer that returns a
 * promise yields the same value once awaited.
 */
export function unwrapExpression(node: TSESTree.Expression): TSESTree.Expression {
  let current = node;
  while (
    current.type === AST_NODE_TYPES.TSAsExpression ||
    current.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    current.type === AST_NODE_TYPES.TSNonNullExpression ||
    current.type === AST_NODE_TYPES.TSTypeAssertion ||
    current.type === AST_NODE_TYPES.AwaitExpression
  ) {
    current = current.type === AST_NODE_TYPES.AwaitExpression ? current.argument : current.expression;
  }
  return current;
}

/**
 * True when the object of a `with` may stand in for the binding this read
 * resolves to, so the read is not the value the binding was given: the read
 * sits inside a `with` body, and the binding is a global (`variable` null or
 * without a definition) or is declared outside that body. A binding declared
 * inside the body is read as written (`with (o) { const e = 'x'; f(e); }`),
 * and so is a read in the `with` object expression itself, which is outside
 * the body. A `var` declared in the body belongs to the enclosing function,
 * outside the body, so the object can still hide it.
 */
export function withMayShadow(
  node: TSESTree.Node,
  variable: TSESLint.Scope.Variable | null | undefined,
): boolean {
  return shadowingWiths(node, variable).next().done !== true;
}

/**
 * The `with` statements whose object may stand in for the binding this read
 * resolves to (see {@link withMayShadow}), innermost first: each enclosing
 * `with` whose body the read sits in, up to the first one whose body holds
 * the binding's declaration. A binding declared inside a body is inside every
 * outer body too, so the walk stops there.
 */
export function* shadowingWiths(
  node: TSESTree.Node,
  variable: TSESLint.Scope.Variable | null | undefined,
): Generator<TSESTree.WithStatement, void, undefined> {
  if (variable != null && !scopeTreeHasWith(variable.scope)) {
    return;
  }
  let child: TSESTree.Node = node;
  // A program node's parent is null, so the walk stops at the top.
  for (let parent = node.parent; parent != null; child = parent, parent = parent.parent) {
    if (parent.type !== AST_NODE_TYPES.WithStatement || parent.body !== child) {
      continue;
    }
    if (variable != null && variable.defs.length > 0) {
      const block = variable.scope.block;
      if (block.range[0] >= child.range[0] && block.range[1] <= child.range[1]) {
        return;
      }
    }
    yield parent;
  }
}

/** Whether a file's scope tree holds a `with` scope, by its global scope. */
const SCOPE_TREE_HAS_WITH = new WeakMap<TSESLint.Scope.Scope, boolean>();

/**
 * True when the file `scope` belongs to has a `with` statement anywhere, so
 * a read of a binding in a file without one skips the walk in `withMayShadow`.
 */
function scopeTreeHasWith(scope: TSESLint.Scope.Scope): boolean {
  let top = scope;
  while (top.upper !== null) {
    top = top.upper;
  }
  const cached = SCOPE_TREE_HAS_WITH.get(top);
  if (cached !== undefined) {
    return cached;
  }
  const pending: TSESLint.Scope.Scope[] = [top];
  let found = false;
  for (let next = pending.pop(); next !== undefined && !found; next = pending.pop()) {
    found = next.type === 'with';
    pending.push(...next.childScopes);
  }
  SCOPE_TREE_HAS_WITH.set(top, found);
  return found;
}

/** Files with no `with` statement, by program node, so most reads skip the walk in `withMayShadow`. */
const HAS_WITH = new WeakMap<TSESTree.Node, boolean>();

/** True when the file has a `with` statement anywhere. */
function fileHasWith(sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const cached = HAS_WITH.get(sourceCode.ast);
  if (cached !== undefined) {
    return cached;
  }
  const found = sourceCode.scopeManager?.scopes.some((scope) => scope.type === 'with') ?? true;
  HAS_WITH.set(sourceCode.ast, found);
  return found;
}

/**
 * {@link withMayShadow} for an identifier read, looking its binding up here.
 * Every resolver that trusts the value a name holds (a `const`, a global, a
 * configured trusted source) refuses a read for which this is true.
 */
export function readShadowedByWith(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  if (node.type !== AST_NODE_TYPES.Identifier || !fileHasWith(sourceCode)) {
    return false;
  }
  let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(node);
  while (scope !== null) {
    const variable = scope.set.get(node.name);
    if (variable !== undefined) {
      return withMayShadow(node, variable);
    }
    scope = scope.upper;
  }
  return withMayShadow(node, null);
}

/**
 * True when any name `node` reads is one a `with` object may hide (see
 * `withMayShadow`): `ROOT` in `ROOT + path.sep`. Property names and the
 * bodies of nested functions are not reads here.
 */
export function readsShadowedByWith(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  if (!fileHasWith(sourceCode)) {
    return false;
  }
  const visit = (current: TSESTree.Node): boolean => {
    switch (current.type) {
      case AST_NODE_TYPES.Identifier:
        return readShadowedByWith(current, sourceCode);
      case AST_NODE_TYPES.MemberExpression:
        return visit(current.object) || (current.computed && visit(current.property));
      case AST_NODE_TYPES.Property:
        return (current.computed && visit(current.key)) || visit(current.value);
      case AST_NODE_TYPES.FunctionExpression:
      case AST_NODE_TYPES.ArrowFunctionExpression:
        return false;
      default:
        break;
    }
    for (const key of sourceCode.visitorKeys[current.type] ?? []) {
      const child = (current as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item !== null && typeof item === 'object' && 'type' in item && visit(item as TSESTree.Node)) {
          return true;
        }
      }
    }
    return false;
  };
  return visit(node);
}

/** True when `node` is where a value is stored, not read. */
export function isWriteTarget(node: TSESTree.Node, parent: TSESTree.Node): boolean {
  return (
    (parent.type === AST_NODE_TYPES.AssignmentExpression && parent.left === node) ||
    parent.type === AST_NODE_TYPES.UpdateExpression ||
    (parent.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'delete') ||
    ((parent.type === AST_NODE_TYPES.ForInStatement || parent.type === AST_NODE_TYPES.ForOfStatement) &&
      parent.left === node) ||
    parent.type === AST_NODE_TYPES.ArrayPattern ||
    parent.type === AST_NODE_TYPES.RestElement ||
    (parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === node) ||
    (parent.type === AST_NODE_TYPES.Property &&
      parent.value === node &&
      parent.parent.type === AST_NODE_TYPES.ObjectPattern)
  );
}

/**
 * The name an expression is read off: `config` for `config.api.base`,
 * `getBase` for `getBase()`, `a` for `a?.b`. Null for anything else.
 */
function rootName(node: TSESTree.Node): TSESTree.Identifier | null {
  let current = node;
  for (;;) {
    if (current.type === AST_NODE_TYPES.ChainExpression) {
      current = current.expression;
    } else if (current.type === AST_NODE_TYPES.MemberExpression) {
      current = current.object;
    } else if (current.type === AST_NODE_TYPES.CallExpression) {
      current = current.callee;
    } else {
      return current.type === AST_NODE_TYPES.Identifier ? current : null;
    }
  }
}

/**
 * True when the name an expression is read off (see `rootName`) is a read a
 * `with` object may hide. Source text alone cannot tell a configured trusted
 * name (`config.apiBase`, `getSecret()`) from the same name a `with` object
 * holds, so a match on text does not count for such a read.
 */
export function rootShadowedByWith(node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const root = rootName(node);
  return root !== null && readShadowedByWith(root, sourceCode);
}

/**
 * The initializer of the `const NAME = <expr>` this identifier refers to, when
 * it is declared exactly once in this file. Anything else (a parameter, a `let`,
 * an import, a destructured binding) returns `undefined`: its value is runtime.
 * A proof that the value is safe uses {@link provenConstInitOf} instead.
 */
export function constInitOf(
  node: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Expression | undefined {
  let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(node);
  while (scope !== null) {
    const variable = scope.set.get(node.name);
    if (variable !== undefined) {
      const def = variable.defs.at(0);
      if (
        variable.defs.length !== 1 ||
        def === undefined ||
        def.type !== 'Variable' ||
        def.parent.kind !== 'const' ||
        def.node.id.type !== AST_NODE_TYPES.Identifier ||
        def.node.init === null
      ) {
        return undefined;
      }
      return def.node.init;
    }
    scope = scope.upper;
  }
  return undefined;
}

/**
 * {@link constInitOf} for a proof that the value is safe: `undefined` also
 * when a `with` object may stand in for the binding (see `withMayShadow`).
 * A check that reports what the `const` holds keeps `constInitOf`, since
 * refusing the read there would hide a finding instead of a proof.
 */
export function provenConstInitOf(
  node: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Expression | undefined {
  return readShadowedByWith(node, sourceCode) ? undefined : constInitOf(node, sourceCode);
}

/**
 * A source-text vocabulary from options: plain entries match an expression's
 * text, and an entry ending in `()` matches any call to that callee, whatever
 * its arguments (`getWebhookSecret()`, `renderMarkdown()`).
 */
export interface SourceVocabulary {
  readonly texts: ReadonlySet<string>;
  readonly callees: ReadonlySet<string>;
}

export function toVocabulary(entries: readonly string[]): SourceVocabulary {
  const texts = new Set<string>();
  const callees = new Set<string>();
  for (const entry of entries) {
    const text = squash(entry);
    if (text.endsWith('()')) {
      callees.add(text.slice(0, -2));
    } else {
      texts.add(text);
    }
  }
  return { texts, callees };
}

/** Whether an expression is named by a {@link SourceVocabulary}. */
export function matchesVocabulary(
  node: TSESTree.Expression,
  vocabulary: SourceVocabulary,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean {
  if (vocabulary.texts.has(squash(sourceCode.getText(node)))) {
    return true;
  }
  return (
    node.type === AST_NODE_TYPES.CallExpression &&
    vocabulary.callees.has(squash(sourceCode.getText(node.callee)))
  );
}

/**
 * True when `token` is the `]` that closes a key read at run time: a member
 * (`value[k]`, `value?.[k]`, `value['a' + b]`) or a destructuring key
 * (`const { [k]: v } = value`) that is not a string or number literal.
 */
export function closesRuntimeKey(token: TSESTree.Token, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  if (token.type !== 'Punctuator' || token.value !== ']') {
    return false;
  }
  const node = sourceCode.getNodeByRangeIndex(token.range[0]);
  if (node?.type === AST_NODE_TYPES.MemberExpression) {
    return node.computed && node.range[1] === token.range[1] && !isLiteralKey(node.property);
  }
  return (
    node?.type === AST_NODE_TYPES.Property &&
    node.computed &&
    node.parent.type === AST_NODE_TYPES.ObjectPattern &&
    !isLiteralKey(node.key)
  );
}

/** True for a string or number literal used as a key. */
function isLiteralKey(key: TSESTree.Node): boolean {
  return key.type === AST_NODE_TYPES.Literal && (typeof key.value === 'string' || typeof key.value === 'number');
}
