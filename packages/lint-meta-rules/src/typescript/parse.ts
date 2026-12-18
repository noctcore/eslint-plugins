import ts from 'typescript';

/**
 * Reading JS and TS through the TypeScript parser, for the rules on the
 * `/typescript` entry point.
 *
 * A hand-written scanner cannot find comments reliably: it cannot tell the `}`
 * that closes a template substitution from any other `}`, a regex literal from
 * a division, or JSX text from code, because each needs the parser's context.
 * One wrong guess and the rest of the file reads as a string.
 */

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/u.test(file)) return ts.ScriptKind.JS;
  if (file.endsWith('.json')) return ts.ScriptKind.JSON;
  return ts.ScriptKind.TS;
}

/** Parse `source` as the file type its name says. */
export function parseSource(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
}

/** One comment: its full text (opener included) and its 1-based line. */
export interface SourceComment {
  readonly text: string;
  readonly line: number;
}

/**
 * Every comment in `source`, each exactly once.
 *
 * The parser's leaf tokens cover the file and a comment can only sit in the
 * trivia between one leaf and the next, so walking the leaves visits every
 * comment. JSX text is the one leaf with no trivia of its own: `//` there is
 * text, not a comment.
 */
export function sourceComments(file: string, source: string): SourceComment[] {
  const sourceFile = parseSource(file, source);
  const seen = new Map<number, SourceComment>();
  const collect = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      if (seen.has(range.pos)) continue;
      seen.set(range.pos, {
        text: source.slice(range.pos, range.end),
        line: sourceFile.getLineAndCharacterOfPosition(range.pos).line + 1,
      });
    }
  };
  const visit = (node: ts.Node): void => {
    // A doc comment is also a child node; its text is reached as trivia.
    if (ts.isJSDoc(node)) return;
    if (!ts.isToken(node)) {
      node.getChildren(sourceFile).forEach(visit);
      return;
    }
    if (node.kind !== ts.SyntaxKind.JsxText) {
      collect(ts.getTrailingCommentRanges(source, node.pos));
      collect(ts.getLeadingCommentRanges(source, node.pos));
    }
  };
  visit(sourceFile);
  return [...seen.values()].sort((a, b) => a.line - b.line);
}

/** The expression inside any parentheses, `as` casts, `satisfies` clauses and non-null assertions. */
export function unwrap(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    return unwrap(node.expression);
  }
  return node;
}

/** The name of a plain property key, or null for a computed one. */
export function keyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return null;
}

/** A property's value expression, or `undefined` when the key is absent, or null when it is hidden. */
export function propertyValue(
  object: ts.ObjectLiteralExpression,
  key: string,
): ts.Expression | undefined | null {
  let found: ts.Expression | undefined;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      // A spread can carry the key; the object cannot be read with confidence.
      return null;
    }
    if (property.name === undefined || keyName(property.name) !== key) continue;
    if (ts.isPropertyAssignment(property)) found = property.initializer;
    else return null;
  }
  return found;
}

/** The text of a string literal (or a template with no substitution), else null. */
export function stringLiteral(node: ts.Expression): string | null {
  const inner = unwrap(node);
  return ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner) ? inner.text : null;
}

/** An array of string literals, or null when it is not one (a variable, a spread, a call). */
export function stringArray(node: ts.Expression): string[] | null {
  const inner = unwrap(node);
  const single = stringLiteral(inner);
  if (single !== null) return [single];
  if (!ts.isArrayLiteralExpression(inner)) return null;
  const out: string[] = [];
  for (const element of inner.elements) {
    const text = ts.isExpression(element) && !ts.isSpreadElement(element) ? stringLiteral(element) : null;
    if (text === null) return null;
    out.push(text);
  }
  return out;
}

/**
 * The string literals in an array, skipping anything else (a spread of
 * `configDefaults.exclude`, a variable). For lists that only narrow a set, where
 * dropping an unreadable entry can hide a finding but never invent one.
 */
export function literalStrings(node: ts.Expression): string[] {
  const inner = unwrap(node);
  const single = stringLiteral(inner);
  if (single !== null) return [single];
  if (!ts.isArrayLiteralExpression(inner)) return [];
  return inner.elements.flatMap((element) => {
    const text = ts.isExpression(element) && !ts.isSpreadElement(element) ? stringLiteral(element) : null;
    return text === null ? [] : [text];
  });
}

/** A regex literal's source, or a string's text, as a list (`testRegex` takes either, or an array). */
export function regexArray(node: ts.Expression): RegExp[] | null {
  const inner = unwrap(node);
  const items = ts.isArrayLiteralExpression(inner) ? [...inner.elements] : [inner];
  const out: RegExp[] = [];
  for (const item of items) {
    if (!ts.isExpression(item) || ts.isSpreadElement(item)) return null;
    const value = unwrap(item);
    try {
      if (ts.isRegularExpressionLiteral(value)) {
        const text = value.text;
        const slash = text.lastIndexOf('/');
        out.push(new RegExp(text.slice(1, slash), text.slice(slash + 1)));
        continue;
      }
      const text = stringLiteral(value);
      if (text === null) return null;
      out.push(new RegExp(text, 'u'));
    } catch {
      return null;
    }
  }
  return out;
}

/** The object a config module exports by default, unwrapping `defineConfig({...})` and a local const. */
export function exportedConfigObject(sourceFile: ts.SourceFile): ts.ObjectLiteralExpression | null {
  let exported: ts.Expression | undefined;
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement)) exported = statement.expression;
    if (
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      statement.expression.left.getText(sourceFile) === 'module.exports'
    ) {
      exported = statement.expression.right;
    }
  }
  return exported === undefined ? null : resolveObject(sourceFile, exported, 0);
}

function resolveObject(
  sourceFile: ts.SourceFile,
  node: ts.Expression,
  depth: number,
): ts.ObjectLiteralExpression | null {
  if (depth > 4) return null;
  const inner = unwrap(node);
  if (ts.isObjectLiteralExpression(inner)) return inner;
  if (ts.isCallExpression(inner) && inner.arguments.length === 1) {
    const argument = inner.arguments[0];
    return argument === undefined ? null : resolveObject(sourceFile, argument, depth + 1);
  }
  if (ts.isIdentifier(inner)) {
    for (const statement of sourceFile.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === inner.text && declaration.initializer) {
          return resolveObject(sourceFile, declaration.initializer, depth + 1);
        }
      }
    }
  }
  return null;
}

/** What an identifier refers to at its use site. */
export type Binding =
  | { readonly kind: 'const'; readonly initializer: ts.Expression; readonly node: ts.Node }
  /**
   * A parameter, `let`, `var`, import, function, class or destructured name: not followed. `node`
   * is the declaration (the variable declaration or the import) when there is one.
   */
  | { readonly kind: 'other'; readonly node?: ts.Node };

function bindingNameIncludes(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some((element) => !ts.isOmittedExpression(element) && bindingNameIncludes(element.name, text));
}

/** The binding a statement list declares for `text`, or null. */
function declaredIn(statements: readonly ts.Statement[], text: string): Binding | null {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const declaration of statement.declarationList.declarations) {
        if (!bindingNameIncludes(declaration.name, text)) continue;
        return isConst && ts.isIdentifier(declaration.name) && declaration.initializer !== undefined
          ? { kind: 'const', initializer: declaration.initializer, node: declaration }
          : { kind: 'other', node: declaration };
      }
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name?.text === text
    ) {
      return { kind: 'other' };
    } else if (ts.isImportDeclaration(statement) && importBinds(statement, text)) {
      return { kind: 'other', node: statement };
    } else if (ts.isImportEqualsDeclaration(statement) && statement.name.text === text) {
      return { kind: 'other', node: statement };
    }
  }
  return null;
}

function importBinds(statement: ts.ImportDeclaration, text: string): boolean {
  const clause = statement.importClause;
  if (clause === undefined) return false;
  if (clause.name?.text === text) return true;
  const bindings = clause.namedBindings;
  if (bindings === undefined) return false;
  return ts.isNamespaceImport(bindings)
    ? bindings.name.text === text
    : bindings.elements.some((element) => element.name.text === text);
}

/** A `var` named `text` anywhere in `body`, outside nested functions: it belongs to the function scope. */
function hoistedVar(body: ts.Node, text: string): Binding | null {
  let found: Binding | null = null;
  const visit = (node: ts.Node): void => {
    if (found !== null || (node !== body && ts.isFunctionLike(node))) return;
    if (ts.isVariableDeclarationList(node) && (node.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
      const declaration = node.declarations.find((candidate) => bindingNameIncludes(candidate.name, text));
      if (declaration !== undefined) {
        found = { kind: 'other', node: declaration };
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/**
 * What `identifier` refers to where it is written: the innermost enclosing block,
 * function, loop or catch clause that declares the name wins, as in the language,
 * so two functions that each declare `const dir` never see each other's. Returns
 * null for a name nothing in the file declares (a global).
 */
export function lookupBinding(identifier: ts.Identifier): Binding | null {
  const text = identifier.text;
  for (let node: ts.Node | undefined = identifier.parent; node !== undefined; node = node.parent) {
    if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
      const found = declaredIn(node.statements, text);
      if (found !== null) return found;
      if (ts.isSourceFile(node)) {
        const hoisted = hoistedVar(node, text);
        if (hoisted !== null) return hoisted;
      }
    } else if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
      const found = declaredIn(node.statements, text);
      if (found !== null) return found;
    } else if (ts.isFunctionLike(node)) {
      if (node.parameters.some((parameter) => bindingNameIncludes(parameter.name, text))) return { kind: 'other' };
      const body = (node as ts.FunctionLikeDeclaration).body;
      const hoisted = body === undefined ? null : hoistedVar(body, text);
      if (hoisted !== null) return hoisted;
    } else if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const initializer = node.initializer;
      if (
        initializer !== undefined &&
        ts.isVariableDeclarationList(initializer) &&
        initializer.declarations.some((declaration) => bindingNameIncludes(declaration.name, text))
      ) {
        return { kind: 'other' };
      }
    } else if (ts.isCatchClause(node)) {
      const variable = node.variableDeclaration;
      if (variable !== undefined && bindingNameIncludes(variable.name, text)) return { kind: 'other' };
    }
  }
  return null;
}

/** Local names a file binds to a module's exports. */
export interface ModuleBindings {
  /** Local name to the export it was imported as (`import { spawn as run }` gives `run` to `spawn`). */
  readonly functions: Map<string, string>;
  /** Local names that hold the whole module (`import cp`, `import * as cp`, `const cp = require(...)`). */
  readonly namespaces: Set<string>;
  /**
   * The import or variable declarations that made those bindings, so a use can be checked against
   * the binding visible there: a local `const spawn = ...` is not the imported one.
   */
  readonly declarations: Set<ts.Node>;
}

/** The module name a `require('x')` or `await import('x')` loads, or null. */
function loadedModule(node: ts.Expression): string | null {
  let inner = unwrap(node);
  if (ts.isAwaitExpression(inner)) inner = unwrap(inner.expression);
  if (!ts.isCallExpression(inner)) return null;
  const callee = inner.expression;
  const isLoader =
    callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
  const [argument] = inner.arguments;
  return isLoader && argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : null;
}

/**
 * The imports of the modules `isModule` accepts, and every `require` or `await import` of them
 * at any depth (a `require` inside a function is as real as one at the top). A
 * `promisify(fn)` of a bound function, assigned to a new name, binds that name to the same export.
 */
export function collectModuleBindings(sourceFile: ts.SourceFile, isModule: (name: string) => boolean): ModuleBindings {
  const functions = new Map<string, string>();
  const namespaces = new Set<string>();
  const declarations = new Set<ts.Node>();
  const bindNamed = (names: ts.NamedImports | ts.ObjectBindingPattern, declaration: ts.Node): void => {
    for (const element of names.elements) {
      const local = element.name;
      const imported = element.propertyName ?? element.name;
      if (ts.isIdentifier(local) && ts.isIdentifier(imported)) {
        functions.set(local.text, imported.text);
        declarations.add(declaration);
      }
    }
  };
  const later: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const from = ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier.text : null;
      const clause = node.importClause;
      if (from !== null && clause !== undefined && isModule(from)) {
        declarations.add(node);
        if (clause.name !== undefined) namespaces.add(clause.name.text);
        const bindings = clause.namedBindings;
        if (bindings !== undefined) {
          if (ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
          else bindNamed(bindings, node);
        }
      }
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference;
      if (
        ts.isExternalModuleReference(reference) &&
        ts.isStringLiteralLike(reference.expression) &&
        isModule(reference.expression.text)
      ) {
        namespaces.add(node.name.text);
        declarations.add(node);
      }
      return;
    }
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      const from = loadedModule(node.initializer);
      const initializer = unwrap(node.initializer);
      // `const spawn = require('child_process').spawn`: one export, bound to the new name.
      const member = ts.isPropertyAccessExpression(initializer) ? loadedModule(initializer.expression) : null;
      if (member !== null && isModule(member) && ts.isIdentifier(node.name) && ts.isPropertyAccessExpression(initializer)) {
        functions.set(node.name.text, initializer.name.text);
        declarations.add(node);
      } else if (from !== null && isModule(from)) {
        declarations.add(node);
        if (ts.isIdentifier(node.name)) namespaces.add(node.name.text);
        else if (ts.isObjectBindingPattern(node.name)) bindNamed(node.name, node);
      } else {
        later.push(node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  // `const { execFile } = cp`: a destructuring of a namespace binding binds the same exports.
  for (const declaration of later) {
    const source = declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
    if (source !== undefined && ts.isIdentifier(source) && namespaces.has(source.text) && ts.isObjectBindingPattern(declaration.name)) {
      bindNamed(declaration.name, declaration);
    }
  }
  for (const declaration of later) {
    const call = declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
    if (call === undefined || !ts.isCallExpression(call) || !ts.isIdentifier(declaration.name)) continue;
    const callee = call.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    const [argument] = call.arguments;
    const wrapped = argument !== undefined && ts.isIdentifier(argument) ? functions.get(argument.text) : undefined;
    if (name === 'promisify' && wrapped !== undefined) {
      functions.set(declaration.name.text, wrapped);
      declarations.add(declaration);
    }
  }
  return { functions, namespaces, declarations };
}
