import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { closesRuntimeKey } from './utils';
import { flowSteps, importedBinding, peelTypeWrappers } from './value-flow';

/*
 * A field of a NestJS request DTO that `class-validator` restricts to a list
 * of literals:
 *
 *   class DigDto {
 *     @IsIn(['a.example.com', 'b.example.com'])
 *     domain!: string;
 *   }
 *
 *   @Controller('dns')
 *   class DnsController {
 *     @Post('dig')
 *     dig(@Body(new ValidationPipe()) dto: DigDto) { ... dto.domain ... }
 *   }
 *
 * `fieldLiteralTexts` gives the texts such a field can hold, or null. It turns
 * a report into no report, so every step is read from an allow-list and
 * anything else gives null:
 *
 *   - the value is `dto.field`, or `field` from `const { field } = dto`, where
 *     `dto` is a parameter that is never written and whose every use reads a
 *     field by a fixed name or is destructured by a `const`;
 *   - the parameter belongs to a method with one route decorator (`@Get`,
 *     `@Post` ...) and otherwise only `@HttpCode`, `@Header`, `@Version`,
 *     `@UseGuards` or `@UsePipes`, in a class declaration with `@Controller`
 *     and otherwise only `@UseGuards` or `@UsePipes`: another decorator may
 *     register the method somewhere that calls it without the pipes;
 *   - nothing else in the file names that method, reads a member by a
 *     runtime name on any object (`c[k]`, `const { [k]: f } = c`,
 *     `Reflect.get(c, k)`, `Object.values(c)`; see `readsByRuntimeName`),
 *     uses `this` other than to read a
 *     member by a fixed name, or uses the controller class other than in the
 *     `controllers: [...]` of a `@Module({...})` decorator (no `new`,
 *     `extends`, type or alias), and the handler does not mention
 *     `arguments`, so only the framework calls it and the parameter has no
 *     other name;
 *   - every other parameter of the handler takes one named value of the
 *     request (`@Param('id')`, `@Query('page')`, `@Body('note')`,
 *     `@Headers('x')`): without `transform` the pipe hands over the
 *     request's own object, so `@Req()` or a second `@Body()` would be
 *     another name for it;
 *   - the parameter has exactly one decorator, `@Body`, `@Query` or `@Param`,
 *     whose arguments are all `new ValidationPipe(...)`; every `@UsePipes` on
 *     the method and the class holds only such pipes too, and at least one
 *     pipe is in place (a pipe after the validation could change the value);
 *   - each `new ValidationPipe(...)` has no argument or an object literal of
 *     options that cannot switch a check off (`whitelist`, `transform`,
 *     `forbidNonWhitelisted` ...): `groups`, `skipMissingProperties`,
 *     `expectedType` and any other option give null;
 *   - the parameter's type is a class declared in the file before the
 *     controller, with no superclass and no decorator, and named nowhere
 *     else but in types;
 *   - that class declares the field once, with `@IsIn([...])` holding only
 *     string literals and no options (`each`, `groups`), next to nothing but
 *     `@IsString()`, `@IsNotEmpty()` or `@IsDefined()` without arguments
 *     (`@ValidateIf` and `@IsOptional` let other values through);
 *   - every decorator and `ValidationPipe` is bound by an import of
 *     `class-validator` or `@nestjs/common`.
 *
 * What it cannot see: a pipe registered with `app.useGlobalPipes` that runs
 * after the validation, a caller of the method in another file, and a build
 * that drops the parameter type the pipe reads (no `emitDecoratorMetadata`).
 */

type SourceCode = Readonly<TSESLint.SourceCode>;

const NEST_COMMON = '@nestjs/common';
const CLASS_VALIDATOR = 'class-validator';

/** Parameter decorators that hand the pipe the request data. */
const SOURCE_DECORATORS: ReadonlySet<string> = new Set(['Body', 'Query', 'Param']);
/** Method decorators that make a method a route handler. */
const ROUTE_DECORATORS: ReadonlySet<string> = new Set([
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
  'All',
  'Options',
  'Head',
]);
/** Method decorators that only describe the response or the route, or add a guard before the pipes. */
const METHOD_METADATA_DECORATORS: ReadonlySet<string> = new Set(['HttpCode', 'Header', 'Version', 'UseGuards', 'UsePipes']);
/** Class decorators a controller may carry. */
const CONTROLLER_DECORATORS: ReadonlySet<string> = new Set(['Controller', 'UseGuards', 'UsePipes']);
/** Parameter decorators that hand over one named value of the request (`@Param('id')`). */
const NAMED_VALUE_DECORATORS: ReadonlySet<string> = new Set(['Body', 'Query', 'Param', 'Headers']);
/** `ValidationPipe` options that cannot switch a check off. */
const HARMLESS_PIPE_OPTIONS: ReadonlySet<string> = new Set([
  'whitelist',
  'forbidNonWhitelisted',
  'transform',
  'disableErrorMessages',
  'errorHttpStatusCode',
  'stopAtFirstError',
  'dismissDefaultMessages',
  'enableDebugMessages',
]);
/** Field decorators that only add a check. */
const NARROWING_DECORATORS: ReadonlySet<string> = new Set(['IsString', 'IsNotEmpty', 'IsDefined']);

function variableOf(node: TSESTree.Identifier, sourceCode: SourceCode): TSESLint.Scope.Variable | null {
  return ASTUtils.findVariable(sourceCode.getScope(node), node);
}

/** A fixed property name: `a.b`, `a['b']`, `{ b: 1 }`; else null. */
function fixedKey(key: TSESTree.Node, computed: boolean): string | null {
  if (!computed && key.type === AST_NODE_TYPES.Identifier) {
    return key.name;
  }
  return key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string' ? key.value : null;
}

/**
 * The export of `module` an expression names: `IsIn` bound by an import or a
 * `require`, or `validators.IsIn` on a namespace that is only used to read
 * its members. Null for anything else.
 */
function importedName(node: TSESTree.Node, module: string, sourceCode: SourceCode): string | null {
  if (node.type === AST_NODE_TYPES.Identifier) {
    const binding = importedBinding(node, sourceCode);
    return binding?.module === module && binding.imported !== '*' && binding.imported !== 'default'
      ? binding.imported
      : null;
  }
  if (
    node.type !== AST_NODE_TYPES.MemberExpression ||
    node.computed ||
    node.optional ||
    node.object.type !== AST_NODE_TYPES.Identifier ||
    node.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return null;
  }
  const namespace = node.object;
  const binding = importedBinding(namespace, sourceCode);
  const variable = variableOf(namespace, sourceCode);
  const onlyRead =
    variable?.references.every((reference) => {
      const member = reference.identifier.parent;
      return (
        reference.init === true ||
        (member?.type === AST_NODE_TYPES.MemberExpression &&
          member.object === reference.identifier &&
          !member.computed &&
          !(member.parent.type === AST_NODE_TYPES.AssignmentExpression && member.parent.left === member))
      );
    }) === true;
  return binding?.module === module && binding.imported === '*' && onlyRead ? node.property.name : null;
}

/** The export of `module` a decorator calls, with the call: `@IsIn([...])`. */
function decoratorCall(
  decorator: TSESTree.Decorator,
  module: string,
  sourceCode: SourceCode,
): { readonly name: string; readonly call: TSESTree.CallExpression } | null {
  const call = decorator.expression;
  if (call.type !== AST_NODE_TYPES.CallExpression || call.optional) {
    return null;
  }
  const name = importedName(call.callee, module, sourceCode);
  return name === null ? null : { name, call };
}

/** True for `ValidationPipe`, `new ValidationPipe()` or one whose options cannot switch a check off. */
function isValidationPipe(node: TSESTree.Node, sourceCode: SourceCode): boolean {
  // `@UsePipes(ValidationPipe)`: the framework makes one with no options.
  if (node.type !== AST_NODE_TYPES.NewExpression) {
    return importedName(node, NEST_COMMON, sourceCode) === 'ValidationPipe';
  }
  if (
    importedName(node.callee, NEST_COMMON, sourceCode) !== 'ValidationPipe' ||
    node.arguments.length > 1
  ) {
    return false;
  }
  const [options] = node.arguments;
  if (options === undefined) {
    return true;
  }
  return (
    options.type === AST_NODE_TYPES.ObjectExpression &&
    options.properties.every((property) => {
      if (property.type !== AST_NODE_TYPES.Property || property.kind !== 'init' || property.method) {
        return false;
      }
      const key = fixedKey(property.key, property.computed);
      const value = property.value;
      return (
        key !== null &&
        HARMLESS_PIPE_OPTIONS.has(key) &&
        value.type === AST_NODE_TYPES.Literal &&
        (typeof value.value === 'boolean' || typeof value.value === 'number')
      );
    })
  );
}

/**
 * How many validation pipes a list of decorators puts in place through
 * `@UsePipes(...)`, or null when one of them holds anything else.
 */
function usedPipes(decorators: readonly TSESTree.Decorator[], sourceCode: SourceCode): number | null {
  let count = 0;
  for (const decorator of decorators) {
    const used = decoratorCall(decorator, NEST_COMMON, sourceCode);
    if (used?.name !== 'UsePipes') {
      continue;
    }
    if (!used.call.arguments.every((argument) => isValidationPipe(argument, sourceCode))) {
      return null;
    }
    count += used.call.arguments.length;
  }
  return count;
}

/** The literals `@IsIn([...])` allows on a field of `dto`, when nothing on the field lets another value through. */
function fieldTexts(dto: TSESTree.ClassDeclaration, field: string, sourceCode: SourceCode): string[] | null {
  const declared = dto.body.body.filter(
    (member) =>
      (member.type === AST_NODE_TYPES.PropertyDefinition ||
        member.type === AST_NODE_TYPES.MethodDefinition ||
        member.type === AST_NODE_TYPES.AccessorProperty) &&
      (member.computed || fixedKey(member.key, false) === field),
  );
  const [property] = declared;
  if (
    declared.length !== 1 ||
    property?.type !== AST_NODE_TYPES.PropertyDefinition ||
    property.computed ||
    property.static
  ) {
    return null;
  }
  let texts: string[] | null = null;
  for (const decorator of property.decorators) {
    const check = decoratorCall(decorator, CLASS_VALIDATOR, sourceCode);
    if (check === null) {
      return null;
    }
    if (NARROWING_DECORATORS.has(check.name) && check.call.arguments.length === 0) {
      continue;
    }
    const [list] = check.call.arguments;
    const allowed = list === undefined ? null : peelTypeWrappers(list);
    if (check.name !== 'IsIn' || check.call.arguments.length !== 1 || allowed?.type !== AST_NODE_TYPES.ArrayExpression) {
      return null;
    }
    const values: string[] = [];
    for (const element of allowed.elements) {
      if (element?.type !== AST_NODE_TYPES.Literal || typeof element.value !== 'string') {
        return null;
      }
      values.push(element.value);
    }
    texts ??= values;
  }
  return texts === null || texts.length === 0 ? null : texts;
}

/** The class a parameter's type names, when it is declared in the file, extends nothing and is never reassigned. */
function parameterClass(param: TSESTree.Identifier, sourceCode: SourceCode): TSESTree.ClassDeclaration | null {
  const type = param.typeAnnotation?.typeAnnotation;
  if (
    type?.type !== AST_NODE_TYPES.TSTypeReference ||
    type.typeName.type !== AST_NODE_TYPES.Identifier ||
    type.typeArguments !== undefined
  ) {
    return null;
  }
  const variable = variableOf(type.typeName, sourceCode);
  const def = variable?.defs[0];
  if (
    variable === null ||
    variable.defs.length !== 1 ||
    def?.type !== 'ClassName' ||
    def.node.type !== AST_NODE_TYPES.ClassDeclaration ||
    def.node.superClass !== null ||
    def.node.decorators.length > 0 ||
    // Only named as a type: a value use (`patch(DigDto)`, `DigDto.prototype`) may change what it checks.
    variable.references.some((reference) => reference.isWrite() || reference.isValueReference)
  ) {
    return null;
  }
  return def.node;
}

/** Names that read a member by a runtime name, run text as code, or reach the global object. */
const RUNTIME_NAME_READERS: ReadonlySet<string> = new Set([
  'Reflect',
  'eval',
  'Function',
  'globalThis',
  'global',
  'window',
  'self',
]);

/** `Object` methods that hand back no member value: the rest (`values`, `entries`, `getOwnPropertyDescriptor` ...) do. */
const OBJECT_NAME_SAFE_METHODS: ReadonlySet<string> = new Set(['keys', 'freeze', 'isFrozen', 'is', 'hasOwn', 'fromEntries']);

/**
 * True when `token` is part of a member read by a name the rule cannot see,
 * which can be any method of an object the rule cannot tell from the
 * controller:
 *
 *   - the `]` of a member or a destructuring key computed at run time
 *     (`c[k]`, `c?.[k]`, `const { [k]: f } = c`);
 *   - `Reflect`, `eval`, `Function` or a name of the global object, anywhere
 *     and also as text (`globalThis['Reflect']`);
 *   - `Object` other than as the unshadowed global calling a method that
 *     hands back no member value (`Object.keys(o)`, `Object.freeze(o)`), or
 *     as a type: `Object.values(c)`, `const O = Object` and `x.Object` count.
 */
function readsByRuntimeName(token: TSESTree.Token, sourceCode: SourceCode): boolean {
  if (closesRuntimeKey(token, sourceCode)) {
    return true;
  }
  if (token.type === 'String' || token.type === 'Template') {
    return [...RUNTIME_NAME_READERS, 'Object'].some((name) => token.value.includes(name));
  }
  if (token.type !== 'Identifier') {
    return false;
  }
  if (RUNTIME_NAME_READERS.has(token.value)) {
    return true;
  }
  if (token.value !== 'Object') {
    return false;
  }
  const name = sourceCode.getNodeByRangeIndex(token.range[0]);
  const use = name?.parent;
  if (name?.type !== AST_NODE_TYPES.Identifier || use === undefined) {
    return true;
  }
  if (use.type === AST_NODE_TYPES.TSTypeReference || use.type === AST_NODE_TYPES.TSQualifiedName) {
    return false;
  }
  const variable = variableOf(name, sourceCode);
  const method = use.type === AST_NODE_TYPES.MemberExpression && use.object === name ? fixedKey(use.property, use.computed) : null;
  return !(
    (variable === null || variable.defs.length === 0) &&
    method !== null &&
    OBJECT_NAME_SAFE_METHODS.has(method) &&
    use.parent?.type === AST_NODE_TYPES.CallExpression &&
    use.parent.callee === use
  );
}

/**
 * True when the file can reach a method called `name` other than by its
 * declaration: the name written again as an identifier, as a string that is
 * not the argument of a decorator (`@Post('dig')` is a path) or as a whole
 * template, a `this` that is not just read by a fixed member name
 * (`this[action]`, `const self = this`), or a member read by a runtime name
 * on any object (see {@link readsByRuntimeName}).
 */
function isNamedElsewhere(name: string, sourceCode: SourceCode): boolean {
  let identifiers = 0;
  return sourceCode.ast.tokens.some((token) => {
    if (token.type === 'Identifier' && token.value === name) {
      identifiers += 1;
      return identifiers > 1;
    }
    if (token.type === 'Template') {
      return token.value.slice(1, -1) === name;
    }
    if (token.type === 'String' && token.value.slice(1, -1) === name) {
      const literal = sourceCode.getNodeByRangeIndex(token.range[0]);
      const call = literal?.parent;
      return !(call?.type === AST_NODE_TYPES.CallExpression && call.parent.type === AST_NODE_TYPES.Decorator);
    }
    if (readsByRuntimeName(token, sourceCode)) {
      return true;
    }
    if (token.type === 'Keyword' && token.value === 'this') {
      // `this[action]` or `const self = this` can reach any method.
      const self = sourceCode.getNodeByRangeIndex(token.range[0]);
      const member = self?.parent;
      return !(
        self?.type === AST_NODE_TYPES.ThisExpression &&
        member?.type === AST_NODE_TYPES.MemberExpression &&
        member.object === self &&
        fixedKey(member.property, member.computed) !== null
      );
    }
    return false;
  });
}

/**
 * True when the file uses a controller class only by declaring it (exported
 * or not) and by listing it in the `controllers: [...]` of a `@Module({...})`
 * decorator from `@nestjs/common`. Any other use
 * (`new`, `extends`, a type, `.prototype`, an alias) may lead to a call of
 * its methods that the framework does not make.
 */
function isOnlyDeclared(controller: TSESTree.Node, sourceCode: SourceCode): boolean {
  if (controller.type !== AST_NODE_TYPES.ClassDeclaration || controller.id === null) {
    return false;
  }
  const variables = sourceCode.getDeclaredVariables(controller);
  return (
    variables.length > 0 &&
    variables.every((variable) =>
      variable.references.every((reference) => {
        const list = reference.identifier.parent;
        const entry = list?.parent;
        const options = entry?.parent;
        const module = options?.parent;
        return (
          list?.type === AST_NODE_TYPES.ArrayExpression &&
          entry?.type === AST_NODE_TYPES.Property &&
          entry.value === list &&
          fixedKey(entry.key, entry.computed) === 'controllers' &&
          options?.type === AST_NODE_TYPES.ObjectExpression &&
          module?.type === AST_NODE_TYPES.CallExpression &&
          module.arguments[0] === options &&
          module.parent.type === AST_NODE_TYPES.Decorator &&
          importedName(module.callee, NEST_COMMON, sourceCode) === 'Module'
        );
      }),
    )
  );
}

/**
 * The DTO class behind a handler parameter that a validation pipe checks
 * before the handler runs (see the header), else null.
 */
function validatedClass(variable: TSESLint.Scope.Variable, sourceCode: SourceCode): TSESTree.ClassDeclaration | null {
  const def = variable.defs[0];
  if (variable.defs.length !== 1 || def?.type !== 'Parameter' || def.name.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const param = def.name;
  const fn = def.node;
  const method = fn.parent;
  if (
    fn.type !== AST_NODE_TYPES.FunctionExpression ||
    !fn.params.includes(param) ||
    method.type !== AST_NODE_TYPES.MethodDefinition ||
    method.kind !== 'method' ||
    method.static ||
    method.computed ||
    method.key.type !== AST_NODE_TYPES.Identifier
  ) {
    return null;
  }
  const controller = method.parent.parent;
  const name = method.key.name;
  // Only the framework may call the handler: a call from other code skips the pipe.
  if (isNamedElsewhere(name, sourceCode) || !isOnlyDeclared(controller, sourceCode)) {
    return null;
  }
  // Every decorator is one the rule can name: another one may register the
  // method somewhere that calls it without the pipes (an event, a schedule).
  const onClass = controller.decorators.map((decorator) => decoratorCall(decorator, NEST_COMMON, sourceCode)?.name);
  const onMethod = method.decorators.map((decorator) => decoratorCall(decorator, NEST_COMMON, sourceCode)?.name);
  const isController =
    onClass.filter((used) => used === 'Controller').length === 1 &&
    onClass.every((used) => used !== undefined && CONTROLLER_DECORATORS.has(used));
  const isRoute =
    onMethod.filter((used) => used !== undefined && ROUTE_DECORATORS.has(used)).length === 1 &&
    onMethod.every((used) => used !== undefined && (ROUTE_DECORATORS.has(used) || METHOD_METADATA_DECORATORS.has(used)));
  // `arguments[0]` is the parameter under another name.
  const namesArguments = sourceCode
    .getTokens(fn)
    .some((token) => token.type === 'Identifier' && token.value === 'arguments');
  if (!isController || !isRoute || namesArguments) {
    return null;
  }
  // Without `transform` the pipe hands the handler the request's own object,
  // so a parameter that holds the request, or the same part of it, is
  // another name for it. One named value of the request is not.
  const alone = fn.params.every((other) => {
    if (other === param) {
      return true;
    }
    const [only] = other.type === AST_NODE_TYPES.Identifier ? other.decorators : [];
    const taken = only === undefined ? null : decoratorCall(only, NEST_COMMON, sourceCode);
    const [key] = taken?.call.arguments ?? [];
    return (
      other.type === AST_NODE_TYPES.Identifier &&
      other.decorators.length === 1 &&
      taken !== null &&
      NAMED_VALUE_DECORATORS.has(taken.name) &&
      key?.type === AST_NODE_TYPES.Literal &&
      typeof key.value === 'string' &&
      key.value !== ''
    );
  });
  if (!alone) {
    return null;
  }
  const [source] = param.decorators;
  const from = source === undefined ? null : decoratorCall(source, NEST_COMMON, sourceCode);
  if (
    param.decorators.length !== 1 ||
    from === null ||
    !SOURCE_DECORATORS.has(from.name) ||
    !from.call.arguments.every((argument) => isValidationPipe(argument, sourceCode))
  ) {
    return null;
  }
  const methodPipes = usedPipes(method.decorators, sourceCode);
  const classPipes = usedPipes(controller.decorators, sourceCode);
  if (methodPipes === null || classPipes === null || from.call.arguments.length + methodPipes + classPipes === 0) {
    return null;
  }
  // Every use reads a field by a fixed name, or is destructured by a `const`.
  const untouched = variable.references.every((reference) => {
    const use = reference.identifier.parent;
    if (reference.isWrite() || use === undefined) {
      return false;
    }
    if (use.type === AST_NODE_TYPES.VariableDeclarator) {
      return use.init === reference.identifier && use.id.type === AST_NODE_TYPES.ObjectPattern && use.parent.kind === 'const';
    }
    if (use.type !== AST_NODE_TYPES.MemberExpression || use.object !== reference.identifier || use.optional) {
      return false;
    }
    const holder = use.parent;
    const written =
      (holder.type === AST_NODE_TYPES.AssignmentExpression && holder.left === use) ||
      (holder.type === AST_NODE_TYPES.UpdateExpression && holder.argument === use) ||
      (holder.type === AST_NODE_TYPES.UnaryExpression && holder.operator === 'delete') ||
      (holder.type === AST_NODE_TYPES.CallExpression && holder.callee === use) ||
      holder.type === AST_NODE_TYPES.ArrayPattern ||
      holder.type === AST_NODE_TYPES.RestElement ||
      holder.type === AST_NODE_TYPES.AssignmentPattern ||
      (holder.type === AST_NODE_TYPES.Property && holder.parent.type === AST_NODE_TYPES.ObjectPattern) ||
      ((holder.type === AST_NODE_TYPES.ForInStatement || holder.type === AST_NODE_TYPES.ForOfStatement) &&
        holder.left === use);
    return fixedKey(use.property, use.computed) !== null && !written;
  });
  const dto = untouched ? parameterClass(param, sourceCode) : null;
  // The class must exist when the controller is declared: the pipe reads it
  // from the parameter type recorded then.
  return dto !== null && dto.range[1] <= controller.range[0] ? dto : null;
}

/** The parameter and field an expression reads: `dto.field`, or `field` from `const { field } = dto`. */
function fieldRead(
  node: TSESTree.Node,
  sourceCode: SourceCode,
): { readonly object: TSESTree.Identifier; readonly field: string } | null {
  const inner = peelTypeWrappers(node);
  if (inner.type === AST_NODE_TYPES.MemberExpression) {
    const field = fixedKey(inner.property, inner.computed);
    return field !== null && !inner.optional && inner.object.type === AST_NODE_TYPES.Identifier
      ? { object: inner.object, field }
      : null;
  }
  if (inner.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = variableOf(inner, sourceCode);
  const def = variable?.defs[0];
  if (
    variable === null ||
    variable.defs.length !== 1 ||
    def?.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    def.node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    def.node.init?.type !== AST_NODE_TYPES.Identifier
  ) {
    return null;
  }
  const entry = def.node.id.properties.find(
    (property) => property.type === AST_NODE_TYPES.Property && property.value === def.name,
  );
  const field = entry?.type === AST_NODE_TYPES.Property ? fixedKey(entry.key, entry.computed) : null;
  return field === null ? null : { object: def.node.init, field };
}

/**
 * The texts a value can hold when it is a request DTO field that
 * `class-validator` restricts to a list of string literals and a NestJS
 * `ValidationPipe` checks before the handler runs (see the header), read
 * through exact moves. Null for anything else.
 */
export function fieldLiteralTexts(node: TSESTree.Node, sourceCode: SourceCode): string[] | null {
  for (const step of flowSteps(node, node, sourceCode)) {
    const read = fieldRead(step.node, sourceCode);
    const variable = read === null ? null : variableOf(read.object, sourceCode);
    const dto = variable === null ? null : validatedClass(variable, sourceCode);
    const texts = dto === null || read === null ? null : fieldTexts(dto, read.field, sourceCode);
    if (texts !== null) {
      return texts;
    }
  }
  return null;
}
