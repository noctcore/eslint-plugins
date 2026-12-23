import { enclosingFunction, forEachDescendant, type FunctionNode, isFunctionNode } from '@noctcore/eslint-utils';
import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

import { type Argument, argumentsOwner, cached, CountFacts, directCall, isAssigning, MERGE_FUNCTIONS, ownerOfThis, parametersOf } from './count-facts';
import { calledName, dottedName, GLOBAL_OBJECTS, isListIndex, type Key, memberKey } from './count-paths';
import { propertyKey, unwrap } from './expressions';
import { COPY_FUNCTIONS, ELEMENT_METHODS, LIST_METHODS } from './request-reads';
import { ARRAY_WRITERS } from './request-taint';
import { ELEMENT_CALLBACKS } from './value-flow';

/*
 * Which expressions of a file may hold the same object, for `./request-routes`.
 *
 * Every expression belongs to a cell, and two cells become one when a value
 * may move from one to the other: by an assignment, a pattern, a loop, a
 * return, a call of a function of the file. Direction and order do not count.
 * A cell knows the cells of its properties, what is written into the object,
 * the functions it may be and the calls made of it, so a write through any
 * name of an object is found from every other name, and a function finds the
 * calls that reach it under another name.
 *
 * What a function of another module returns is an object of its own, unless
 * the function is known to hand on its arguments.
 */

type Variable = TSESLint.Scope.Variable;
type CallNode = TSESTree.CallExpression | TSESTree.NewExpression;

/** A value written into an object. */
export interface ObjectWrite {
  readonly value: TSESTree.Node;
  /** The key expression, when the key is only known at run time. */
  readonly computed?: TSESTree.Node;
  /** The destructuring that picks the target out of the value: the target and the whole pattern. */
  readonly pattern?: { readonly name: TSESTree.Node; readonly top: TSESTree.Node };
  /** The target takes each element of the value. */
  readonly each?: boolean;
  /** A method stores it (`map.set(key, value)`), so it is no property the object's own count is read from. */
  readonly stored?: boolean;
  /** Any part of the value may be read back (`o.k += value`, a property descriptor). */
  readonly whole?: boolean;
}

/** The properties of an object. Copies share it with the object they are made from. */
interface Shape {
  joined: Shape | null;
  readonly fields: Map<string, Cell>;
  /** The one cell of every property, once a key is only known at run time. */
  any: Cell | null;
}

export interface Cell {
  joined: Cell | null;
  shape: Shape | null;
  /** Per key. Null holds the writes under a key only known at run time. */
  writes: Map<Key, ObjectWrite[]>;
  /** Values whose properties are copied into the object (`Object.assign(o, value)`). */
  merged: Argument[];
  functions: FunctionNode[];
  /** The object may be a class of the file. */
  isClass: boolean;
  calls: CallNode[];
  /** What the functions of the cell take and return. */
  signature: { readonly self: Cell; readonly params: Cell; readonly result: Cell } | null;
}

/** The property every element of a list, a `Map` or a `Set` sits under. A position is not told apart from another. */
const ITEM = '<item>';

/** Methods that put their arguments into the collection they are called on. */
const FILLING: ReadonlySet<string> = new Set([...ARRAY_WRITERS, 'set', 'add', 'append', 'with', 'concat', 'toSpliced']);
/** Functions that write the property they are named: `(object, key, value)`. */
const PROPERTY_SETTERS: ReadonlySet<string> = new Set(['Object.defineProperty', 'Reflect.set', 'Reflect.defineProperty']);
/** The same with a path, or with an object of descriptors, as the last argument. */
const PATH_SETTERS: ReadonlySet<string> = new Set(['_.set', 'lodash.set', 'Object.defineProperties', 'Object.create']);
const LIBRARIES: ReadonlySet<string> = new Set(['_', 'lodash', 'R']);
/** Methods whose result holds elements of the collection they are called on. */
const SHARING: ReadonlySet<string> = new Set([...LIST_METHODS, 'values', 'entries', 'keys']);
const PICKING: ReadonlySet<string> = new Set([...ELEMENT_METHODS, 'get', 'next', 'reduce', 'reduceRight']);
const SETTLING: ReadonlySet<string> = new Set(['then', 'catch', 'finally', 'tap']);
/** Functions of a library that call a callback with the elements of another argument. */
const WALKING = /^(?:each\w*|forEach\w*|map\w*|filter|find|from|reduce|tap|sortBy)$/u;
/** Containers of the language that keep the elements of their argument. */
const CONTAINER = /^(?:Set|Map|WeakMap|WeakSet|Array(?:\.\w+)?|Object\.(?:keys|values|entries|fromEntries)|Promise\.\w+)$/u;
/** Containers made of pairs of a key and a value. */
const PAIRS: ReadonlySet<string> = new Set(['Map', 'WeakMap', 'Object.entries', 'Object.fromEntries']);
/** Functions whose result is, or holds, an argument itself and not its elements. */
const WRAPS: ReadonlySet<string> = new Set(['Array', 'Array.of', 'Promise.resolve', 'Promise.race', 'Promise.any']);
/** Roots whose functions may return their argument, or a part of it. */
const HANDING_ROOTS: ReadonlySet<string> = new Set(['Object', 'Reflect', 'Promise', '_', 'lodash', 'R']);
const HANDING_CALLS = /^(?:Object|Proxy)$/u;

function newCell(): Cell {
  return { joined: null, shape: null, writes: new Map(), merged: [], functions: [], isClass: false, calls: [], signature: null };
}

function find(cell: Cell): Cell {
  let root = cell;
  while (root.joined !== null) {
    root = root.joined;
  }
  for (let current = cell; current.joined !== null; ) {
    const next: Cell = current.joined;
    current.joined = root;
    current = next;
  }
  return root;
}

function shapeOf(cell: Cell): Shape {
  const root = find(cell);
  let shape = (root.shape ??= { joined: null, fields: new Map(), any: null });
  while (shape.joined !== null) {
    shape = shape.joined;
  }
  root.shape = shape;
  return shape;
}

/** Moves a list into another one, whichever way is shorter. */
function together<T>(first: T[], second: T[]): T[] {
  const [long, short] = first.length >= second.length ? [first, second] : [second, first];
  short.forEach((item) => long.push(item));
  return long;
}

export class ObjectCells {
  private readonly byNode = new Map<TSESTree.Node | Variable, Cell>();
  private readonly selves = new Map<TSESTree.Node, Cell>();
  private readonly parameters = new Map<FunctionNode, Cell>();
  private readonly globals = newCell();
  /** Everything the file throws, and every caught error. */
  private readonly thrown = newCell();
  private readonly queue: [Cell, Cell][] = [];
  private isJoining = false;

  constructor(private readonly facts: CountFacts) {
    const calls: CallNode[] = [];
    forEachDescendant(facts.sourceCode.ast, facts.sourceCode.visitorKeys, (node) => {
      this.enter(node);
      if (node.type === AST_NODE_TYPES.CallExpression || node.type === AST_NODE_TYPES.NewExpression) {
        calls.push(node);
      }
    });
    // Which callees are functions of the file is known once every name has its cell.
    calls.forEach((node) => this.outside(node));
  }

  /* ---- questions -------------------------------------------------------- */

  /** The cell of a value. A global nobody declares is a property of the global object. */
  cellOf(node: TSESTree.Node): Cell {
    return find(this.at(unwrap(node)));
  }

  /** The object whose writes may set a name nobody declares, or null for any other node. */
  globalHolder(node: TSESTree.Identifier): Cell | null {
    return this.isUndeclared(node) && node.name !== 'exports' && !GLOBAL_OBJECTS.has(node.name) ? find(this.globals) : null;
  }

  /** The cells of the property `key` of the objects in a cell. */
  below(cell: Cell, key: Key): readonly Cell[] {
    const shape = shapeOf(cell);
    if (shape.any !== null) {
      return [find(shape.any)];
    }
    if (key === null) {
      return [...shape.fields.values()].map(find);
    }
    const field = shape.fields.get(plainKey(key));
    return field === undefined ? [] : [find(field)];
  }

  /** What the file writes under a key, writes under an unknown key included. */
  writesTo(cell: Cell, key: Key): readonly ObjectWrite[] {
    const { writes } = find(cell);
    return key === null ? [...writes.values()].flat() : [...(writes.get(plainKey(key)) ?? []), ...(writes.get(null) ?? [])];
  }

  /** True when a value may be a function or a class of the file. */
  holdsFunction(node: TSESTree.Node): boolean {
    const { functions, isClass } = this.cellOf(node);
    return functions.length > 0 || isClass;
  }

  /* ---- joining ---------------------------------------------------------- */

  private join(first: Cell, second: Cell): void {
    this.queue.push([first, second]);
    if (this.isJoining) {
      return;
    }
    this.isJoining = true;
    for (let pair = this.queue.pop(); pair !== undefined; pair = this.queue.pop()) {
      this.merge(find(pair[0]), find(pair[1]));
    }
    this.isJoining = false;
  }

  private merge(a: Cell, b: Cell): void {
    if (a === b) {
      return;
    }
    const [cell, other] = a.writes.size >= b.writes.size ? [a, b] : [b, a];
    other.joined = cell;
    if (cell.shape === null || other.shape === null) {
      cell.shape ??= other.shape;
    } else {
      this.shareShapes(cell.shape, other.shape);
    }
    for (const [key, writes] of other.writes) {
      cell.writes.set(key, together(cell.writes.get(key) ?? [], writes));
    }
    cell.isClass ||= other.isClass;
    cell.merged = together(cell.merged, other.merged);
    // Before the lists come together: only the calls and functions that did not know each other are linked.
    const unlinked = cell.functions.length === 0 ? cell.calls : other.functions.length === 0 ? other.calls : [];
    const isLinked = cell.functions.length + other.functions.length > 0;
    cell.functions = together(cell.functions, other.functions);
    const pending = isLinked ? [...unlinked] : [];
    cell.calls = together(cell.calls, other.calls);
    if (cell.signature !== null && other.signature !== null) {
      this.join(cell.signature.self, other.signature.self);
      this.join(cell.signature.params, other.signature.params);
      this.join(cell.signature.result, other.signature.result);
    }
    cell.signature ??= other.signature;
    pending.forEach((call) => this.link(cell, call));
  }

  private shareShapes(first: Shape, second: Shape): void {
    let a = first;
    let b = second;
    while (a.joined !== null) {
      a = a.joined;
    }
    while (b.joined !== null) {
      b = b.joined;
    }
    if (a === b) {
      return;
    }
    const [shape, other] = a.fields.size >= b.fields.size ? [a, b] : [b, a];
    other.joined = shape;
    if (shape.any === null && other.any === null) {
      for (const [key, field] of other.fields) {
        const known = shape.fields.get(key);
        if (known === undefined) {
          shape.fields.set(key, field);
        } else {
          this.join(known, field);
        }
      }
      return;
    }
    const any = shape.any ?? (other.any as Cell);
    shape.any = any;
    [...shape.fields.values(), ...other.fields.values(), ...(other.any === null ? [] : [other.any])].forEach((field) => this.join(any, field));
    shape.fields.clear();
  }

  /** The copy has the properties of the object, but is another object. */
  private share(copy: Cell, object: Cell): void {
    this.shareShapes(shapeOf(copy), shapeOf(object));
  }

  private field(cell: Cell, key: Key): Cell {
    const shape = shapeOf(cell);
    if (shape.any !== null) {
      return shape.any;
    }
    if (key === '__proto__') {
      return cell;
    }
    if (key !== null) {
      return cached(shape.fields, plainKey(key), newCell);
    }
    const any = newCell();
    shape.any = any;
    const fields = [...shape.fields.values()];
    shape.fields.clear();
    fields.forEach((field) => this.join(any, field));
    return any;
  }

  private element(cell: Cell): Cell {
    return this.field(cell, ITEM);
  }

  /** Any property: from here on the object has one cell for all of them. */
  private anyOf(cell: Cell): Cell {
    return this.field(cell, null);
  }

  private signature(cell: Cell): NonNullable<Cell['signature']> {
    return (find(cell).signature ??= { self: newCell(), params: newCell(), result: newCell() });
  }

  /** Joins what a call gives and gets with what the functions of its callee take and return. */
  private link(cell: Cell, call: CallNode): void {
    const { self, params, result } = this.signature(cell);
    const direct = directCall(call);
    this.give(params, direct.args);
    this.join(result, this.at(call));
    if (direct.self !== null) {
      this.join(self, this.at(direct.self));
    }
  }

  private give(params: Cell, args: readonly Argument[]): void {
    const spread = args.findIndex((argument) => argument.spread);
    args.forEach(({ value, spread: isSpread }, index) => {
      const cell = this.at(unwrap(value));
      const place = this.field(params, spread !== -1 && index >= spread ? null : `p${String(index)}`);
      this.join(place, isSpread ? this.element(cell) : cell);
    });
  }

  /* ---- reading the file --------------------------------------------------- */

  private isUndeclared(node: TSESTree.Identifier): boolean {
    const variable = this.facts.variable(node);
    return (variable === null || variable.defs.length === 0) && node.name !== 'arguments';
  }

  private at(node: TSESTree.Node): Cell {
    if (node.type === AST_NODE_TYPES.Identifier) {
      const variable = this.facts.variable(node);
      if (variable !== null && variable.defs.length > 0) {
        return cached(this.byNode, variable, newCell);
      }
      if (node.name === 'arguments') {
        const owner = argumentsOwner(node);
        const list = owner === null ? cached(this.byNode, node, newCell) : cached(this.parameters, owner, newCell);
        this.anyOf(list);
        return list;
      }
      if (node.name === 'exports') {
        return this.field(this.field(this.globals, 'module'), 'exports');
      }
      return GLOBAL_OBJECTS.has(node.name) ? this.globals : this.field(this.globals, node.name);
    }
    if (node.type === AST_NODE_TYPES.ThisExpression || node.type === AST_NODE_TYPES.Super) {
      return this.self(node);
    }
    return cached(this.byNode, node, newCell);
  }

  /** What `this` is: the class, the object literal, or what a plain function builds. */
  private self(node: TSESTree.Node): Cell {
    const owner = ownerOfThis(node);
    if (owner !== null) {
      return this.at(owner);
    }
    return cached(this.selves, argumentsOwner(node) ?? this.facts.sourceCode.ast, newCell);
  }

  private value(node: TSESTree.Node): Cell {
    return this.at(unwrap(node));
  }

  private write(object: Cell, key: Key, write: ObjectWrite): void {
    const { writes } = find(object);
    cached(writes, key === null ? null : plainKey(key), () => []).push(write);
  }

  private enter(node: TSESTree.Node): void {
    if (isFunctionNode(node)) {
      this.functionNode(node);
      return;
    }
    switch (node.type) {
      case AST_NODE_TYPES.VariableDeclarator:
        if (node.init !== null) {
          this.assign(node.id, this.value(node.init), null);
        }
        return;
      case AST_NODE_TYPES.AssignmentExpression:
        this.assignment(node);
        return;
      case AST_NODE_TYPES.ForOfStatement:
      case AST_NODE_TYPES.ForInStatement: {
        const left = node.left.type === AST_NODE_TYPES.VariableDeclaration ? node.left.declarations[0]?.id : node.left;
        const isOf = node.type === AST_NODE_TYPES.ForOfStatement;
        if (left !== undefined) {
          const given = isOf ? this.element(this.value(node.right)) : newCell();
          this.assign(left, given, { value: node.right, top: left, ...(isOf ? { each: true } : { whole: true }) });
        }
        return;
      }
      case AST_NODE_TYPES.MemberExpression:
        this.join(this.at(node), this.field(this.value(node.object), nameOf(node)));
        return;
      case AST_NODE_TYPES.ObjectExpression:
        this.objectLiteral(node);
        return;
      case AST_NODE_TYPES.ArrayExpression:
        for (const element of node.elements) {
          if (element?.type === AST_NODE_TYPES.SpreadElement) {
            this.share(this.at(node), this.value(element.argument));
          } else if (element !== null) {
            this.join(this.element(this.at(node)), this.value(element));
          }
        }
        return;
      case AST_NODE_TYPES.ClassDeclaration:
      case AST_NODE_TYPES.ClassExpression:
        this.classNode(node);
        return;
      case AST_NODE_TYPES.CallExpression:
      case AST_NODE_TYPES.NewExpression: {
        const callee = find(this.at(directCall(node).callee));
        callee.calls.push(node);
        if (callee.functions.length > 0) {
          this.link(callee, node);
        }
        return;
      }
      case AST_NODE_TYPES.TaggedTemplateExpression: {
        const { params, result } = this.signature(this.value(node.tag));
        node.quasi.expressions.forEach((expression, index) => this.join(this.field(params, `p${String(index + 1)}`), this.value(expression)));
        this.join(result, this.at(node));
        return;
      }
      case AST_NODE_TYPES.ReturnStatement: {
        const fn = enclosingFunction(node);
        if (fn !== null && node.argument !== null) {
          this.join(this.signature(this.at(fn)).result, this.value(node.argument));
        }
        return;
      }
      case AST_NODE_TYPES.YieldExpression: {
        const fn = enclosingFunction(node);
        if (fn !== null && node.argument !== null) {
          const { result } = this.signature(this.at(fn));
          this.join(node.delegate ? result : this.element(result), this.value(node.argument));
          this.join(this.at(node), this.value(node.argument));
        }
        return;
      }
      case AST_NODE_TYPES.ThrowStatement:
        this.join(this.thrown, this.value(node.argument));
        return;
      case AST_NODE_TYPES.CatchClause:
        if (node.param !== null) {
          this.assign(node.param, this.thrown, null);
        }
        return;
      case AST_NODE_TYPES.TSModuleDeclaration:
        this.namespace(node);
        return;
      case AST_NODE_TYPES.LogicalExpression:
        this.join(this.at(node), this.value(node.left));
        this.join(this.at(node), this.value(node.right));
        return;
      case AST_NODE_TYPES.ConditionalExpression:
        this.join(this.at(node), this.value(node.consequent));
        this.join(this.at(node), this.value(node.alternate));
        return;
      case AST_NODE_TYPES.SequenceExpression:
        this.join(this.at(node), this.value(node.expressions.at(-1) as TSESTree.Node));
        return;
      default:
    }
  }

  private functionNode(fn: FunctionNode): void {
    const cell = this.at(fn);
    const { self, params, result } = this.signature(cell);
    const own = cached(this.parameters, fn, newCell);
    this.join(params, own);
    parametersOf(fn).forEach((param, index) => {
      if (param.type === AST_NODE_TYPES.RestElement) {
        this.anyOf(own);
        this.assign(param.argument, own, null);
      } else {
        this.assign(param, this.field(own, `p${String(index)}`), null);
      }
    });
    if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
      this.join(result, this.value(fn.body));
    }
    // What `new` builds from a plain function has the methods of its prototype.
    this.join(this.field(cell, 'prototype'), cached(this.selves, fn, newCell));
    this.join(self, cached(this.selves, fn, newCell));
    const root = find(cell);
    root.functions.push(fn);
    if (root.functions.length === 1) {
      [...root.calls].forEach((call) => this.link(root, call));
    }
    this.named(fn);
  }

  /** Joins a function or class with its name. A class has two: the one around it and the one inside it. */
  private named(node: FunctionNode | TSESTree.ClassDeclaration | TSESTree.ClassExpression): void {
    for (const variable of this.facts.sourceCode.getDeclaredVariables(node)) {
      if (variable.defs.some((def) => (def.type === 'FunctionName' || def.type === 'ClassName') && def.node === node)) {
        this.join(this.at(node), cached(this.byNode, variable, newCell));
      }
    }
  }

  private classNode(node: TSESTree.ClassDeclaration | TSESTree.ClassExpression): void {
    const cell = this.at(node);
    cell.isClass = true;
    this.named(node);
    if (node.superClass !== null) {
      this.join(cell, this.value(node.superClass));
    }
    this.join(this.field(cell, 'prototype'), cell);
    for (const member of node.body.body) {
      if ((member.type === AST_NODE_TYPES.MethodDefinition || member.type === AST_NODE_TYPES.PropertyDefinition) && member.value !== null) {
        this.member(cell, keyOf(member.key, member.computed), member.value, member.type === AST_NODE_TYPES.MethodDefinition ? member.kind : 'init');
        this.iterator(cell, member);
      }
    }
  }

  /** `namespace Api { export function items() {} }` makes `Api.items`. */
  private namespace(node: TSESTree.TSModuleDeclaration): void {
    if (node.id.type !== AST_NODE_TYPES.Identifier || node.body?.type !== AST_NODE_TYPES.TSModuleBlock) {
      return;
    }
    for (const statement of node.body.body) {
      if (statement.type === AST_NODE_TYPES.ExportNamedDeclaration && statement.declaration !== null) {
        for (const variable of this.facts.sourceCode.getDeclaredVariables(statement.declaration)) {
          this.join(this.field(this.at(node.id), variable.name), cached(this.byNode, variable, newCell));
        }
      }
    }
  }

  private objectLiteral(node: TSESTree.ObjectExpression): void {
    const cell = this.at(node);
    for (const property of node.properties) {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        this.share(cell, this.value(property.argument));
      } else {
        this.member(cell, propertyKey(property), property.value, property.kind);
        this.iterator(cell, property);
      }
    }
  }

  /** A loop over the object takes what its `[Symbol.iterator]()` yields. */
  private iterator(object: Cell, member: TSESTree.Property | TSESTree.MethodDefinition | TSESTree.PropertyDefinition): void {
    const { key, value } = member;
    const isIterator = member.computed && key.type === AST_NODE_TYPES.MemberExpression && /^(?:asyncI|i)terator$/u.test(memberKey(key) ?? '');
    if (isIterator && value !== null) {
      this.join(this.element(object), this.element(this.signature(this.value(value)).result));
    }
  }

  private member(object: Cell, key: Key, value: TSESTree.Node, kind: string): void {
    const field = this.field(object, key);
    if (kind === 'get') {
      this.join(field, this.signature(this.value(value)).result);
    } else if (kind === 'set') {
      this.join(field, this.field(this.signature(this.value(value)).params, 'p0'));
    } else {
      this.join(field, this.value(value));
    }
  }

  private assignment(node: TSESTree.AssignmentExpression): void {
    if (isAssigning(node.operator)) {
      this.join(this.at(node), this.value(node.right));
      this.assign(node.left, this.value(node.right), { value: node.right, top: node.left });
      if (node.operator !== '=') {
        this.join(this.at(node), this.value(node.left));
      }
    } else if (node.operator === '+=') {
      this.assign(node.left, newCell(), { value: node.right, top: node.left, whole: true });
    }
  }

  /** Gives a name, a member or a pattern the value in a cell. `from` is null where names are declared. */
  private assign(
    target: TSESTree.Node,
    cell: Cell,
    from: { readonly value: TSESTree.Node; readonly top: TSESTree.Node; readonly each?: boolean; readonly whole?: boolean } | null,
  ): void {
    const inner = unwrap(target);
    const written = (): ObjectWrite => {
      const { value, top, each, whole } = from as NonNullable<typeof from>;
      return { value, ...(top === target ? {} : { pattern: { name: target, top } }), ...(each === true ? { each } : {}), ...(whole === true ? { whole } : {}) };
    };
    switch (inner.type) {
      case AST_NODE_TYPES.Identifier:
        this.join(this.at(inner), cell);
        if (from !== null && this.isUndeclared(inner)) {
          this.write(this.globals, inner.name, written());
        }
        return;
      case AST_NODE_TYPES.MemberExpression: {
        const object = this.value(inner.object);
        const key = nameOf(inner);
        this.join(this.field(object, key), cell);
        const made = from === null ? null : unwrap(from.value);
        if (made?.type === AST_NODE_TYPES.FunctionExpression) {
          // `Reader.prototype.items = function () { this... }`.
          this.join(cached(this.selves, made, newCell), object);
        }
        if (from !== null) {
          this.write(object, key, { ...written(), ...(key === null ? { computed: inner.property } : {}) });
          if (key === '__proto__') {
            find(object).merged.push({ value: from.value, spread: false });
          }
        }
        return;
      }
      case AST_NODE_TYPES.TSParameterProperty:
        this.assign(inner.parameter, cell, from);
        return;
      case AST_NODE_TYPES.AssignmentPattern:
        this.assign(inner.left, cell, from);
        this.assign(inner.left, this.value(inner.right), from === null ? null : { value: inner.right, top: inner.left });
        return;
      case AST_NODE_TYPES.ObjectPattern:
        for (const property of inner.properties) {
          if (property.type === AST_NODE_TYPES.RestElement) {
            const rest = newCell();
            this.share(rest, cell);
            this.assign(property.argument, rest, from);
          } else {
            this.assign(property.value, this.field(cell, propertyKey(property)), from);
          }
        }
        return;
      case AST_NODE_TYPES.ArrayPattern:
        for (const element of inner.elements) {
          if (element?.type === AST_NODE_TYPES.RestElement) {
            const rest = newCell();
            this.share(rest, cell);
            this.assign(element.argument, rest, from);
          } else if (element !== null) {
            this.assign(element, this.element(cell), from);
          }
        }
        return;
      default:
    }
  }

  /* ---- calls into other modules ------------------------------------------- */

  /** Joins what a call shares with its arguments and its receiver where the callee is no function of the file. */
  private outside(node: CallNode): void {
    const { callee, args, self } = directCall(node);
    const called = calledName(callee);
    const method = called?.method ?? '';
    const result = this.at(node);
    const values = args.map(({ value }) => this.value(value));
    const holder = callee.type === AST_NODE_TYPES.MemberExpression ? this.value(self ?? callee.object) : null;
    if (node.type === AST_NODE_TYPES.NewExpression) {
      this.construct(node, this.at(callee));
    }
    if (holder !== null) {
      this.onReceiver(node, holder, method, args);
    }
    if (method === 'bind' && callee.type === AST_NODE_TYPES.MemberExpression) {
      const bound = this.value(callee.object);
      this.join(result, bound);
      // The arguments of the later calls move up.
      this.anyOf(this.signature(bound).params);
      this.give(this.signature(bound).params, args.slice(1));
      if (args[0] !== undefined) {
        this.join(this.signature(bound).self, this.value(args[0].value));
      }
    }
    const dotted = dottedName(callee);
    if (MERGE_FUNCTIONS.has(method)) {
      this.merging(node, args);
    } else if (COPY_FUNCTIONS.has(method)) {
      values.forEach((value) => this.join(result, value));
    } else if (PROPERTY_SETTERS.has(dotted)) {
      const [target, key, value] = args;
      if (target !== undefined && key !== undefined && value !== undefined) {
        const inner = unwrap(key.value);
        const isFixed = inner.type === AST_NODE_TYPES.Literal;
        const name = isFixed ? String(inner.value) : null;
        this.write(this.value(target.value), name, { value: value.value, whole: true, ...(isFixed ? {} : { computed: inner }) });
      }
    } else if (dotted === 'Promise' && args[0] !== undefined) {
      this.settle(result, this.value(args[0].value));
    } else if (CONTAINER.test(dotted)) {
      this.contain(dotted, result, values);
    } else if (HANDING_CALLS.test(dotted) || (called?.root != null && HANDING_ROOTS.has(called.root))) {
      values.filter((value) => find(value).functions.length === 0).forEach((value) => this.join(result, value));
      if (LIBRARIES.has(called?.root ?? '')) {
        // `_.first(list)`, `_.find(list, test)`: an element, or the list.
        this.join(result, this.element(result));
      }
    }
    if (PATH_SETTERS.has(dotted) && args.length > 1) {
      this.write(values[0] as Cell, null, { value: (args.at(-1) as Argument).value, whole: true });
    }
    args.forEach(({ value }, index) => {
      const cell = find(values[index] as Cell);
      if (cell.functions.length === 0) {
        return;
      }
      if (holder === null || !(ELEMENT_CALLBACKS.has(method) || PICKING.has(method) || SHARING.has(method))) {
        // `memoize(fn)`, `wrap(fn)`: most likely `fn` with something around it, or what it returns.
        this.join(result, this.signature(cell).result);
        if (isFunctionNode(unwrap(value)) || node.type === AST_NODE_TYPES.CallExpression) {
          this.join(result, cell);
        }
      }
      if (WALKING.test(method)) {
        const { params } = this.signature(cell);
        this.join(this.element(result), this.signature(cell).result);
        values.forEach((other, position) => {
          if (position !== index) {
            this.join(this.field(params, 'p0'), this.element(other));
            this.join(this.field(params, 'p1'), this.anyOf(other));
          }
        });
      }
    });
  }

  /** `new callee(...)`: a class of the file has the methods of its prototype, and its constructor takes the arguments. */
  private construct(node: TSESTree.NewExpression, callee: Cell): void {
    this.below(callee, 'prototype').forEach((prototype) => this.join(this.at(node), prototype));
    for (const maker of this.below(callee, 'constructor')) {
      if (maker.functions.length > 0 && maker !== find(callee)) {
        maker.calls.push(node);
        this.link(maker, node);
      }
    }
  }

  /** `new Promise((resolve) => resolve(value))` gives the value. */
  private settle(result: Cell, executor: Cell): void {
    const resolve = this.field(this.signature(executor).params, 'p0');
    for (const call of [...find(resolve).calls]) {
      const [first] = directCall(call).args;
      if (first !== undefined) {
        this.join(result, this.value(first.value));
      }
    }
  }

  private contain(name: string, result: Cell, values: readonly Cell[]): void {
    if (name === 'Object.keys') {
      return;
    }
    for (const value of values) {
      this.join(this.element(result), name.startsWith('Object.') ? this.anyOf(value) : this.element(value));
      if (PAIRS.has(name)) {
        // A pair is not told apart from its key and its value.
        this.join(this.element(result), this.element(this.element(result)));
        if (name === 'Object.fromEntries') {
          this.join(this.anyOf(result), this.element(result));
        }
      } else if (name === 'Promise.allSettled') {
        this.join(this.field(this.element(result), 'value'), this.element(value));
      } else if (WRAPS.has(name)) {
        this.join(this.element(result), value);
        this.join(result, value);
      }
    }
  }

  private onReceiver(node: CallNode, holder: Cell, method: string, args: readonly Argument[]): void {
    const result = this.at(node);
    if (FILLING.has(method)) {
      // `map.set(key, value)`, and `record.set({ name })`: under any key.
      const key = method === 'set' ? null : ITEM;
      for (const { value, spread } of args) {
        const cell = this.value(value);
        this.join(this.field(holder, key), spread ? this.element(cell) : cell);
        this.write(holder, key, { value, stored: true, ...(spread ? { each: true } : {}) });
      }
    }
    if (method === 'set' || method === 'add' || method === 'sort' || method === 'reverse' || method === 'fill' || SETTLING.has(method)) {
      this.join(result, holder);
    }
    if (SHARING.has(method)) {
      this.share(result, holder);
      if (method === 'entries' || method === 'flat' || method === 'concat') {
        this.join(this.element(result), this.element(this.element(result)));
      }
    } else if (PICKING.has(method)) {
      this.join(result, this.element(holder));
      if (method === 'next') {
        this.join(this.field(result, 'value'), this.element(holder));
      }
    }
    const first = args[0];
    const callback = first === undefined ? null : find(this.value(first.value));
    if (callback === null || callback.functions.length === 0) {
      return;
    }
    const { params, result: returned } = this.signature(callback);
    if (SETTLING.has(method)) {
      this.join(this.field(params, 'p0'), holder);
      this.join(result, returned);
    } else if (ELEMENT_CALLBACKS.has(method)) {
      this.join(this.field(params, 'p0'), this.element(holder));
      this.join(this.field(params, 'p2'), holder);
      if (method === 'map' || method === 'flatMap') {
        this.join(this.element(result), returned);
      }
    } else if (method === 'reduce' || method === 'reduceRight') {
      this.join(this.field(params, 'p0'), returned);
      this.join(this.field(params, 'p1'), this.element(holder));
      this.join(result, returned);
      if (args[1] !== undefined) {
        this.join(returned, this.value(args[1].value));
      }
    } else if (method === 'sort' || method === 'toSorted') {
      this.join(this.field(params, 'p0'), this.element(holder));
      this.join(this.field(params, 'p1'), this.element(holder));
    }
  }

  /** `Object.assign(target, source)`: the target takes the properties of the sources, and is returned. */
  private merging(node: CallNode, args: readonly Argument[]): void {
    // `extend(true, target, source)`: a leading boolean asks for a deep merge.
    const index = args.findIndex(({ value }) => value.type !== AST_NODE_TYPES.Literal);
    const target = args[index];
    if (target === undefined) {
      return;
    }
    const cell = target.spread ? this.element(this.value(target.value)) : this.value(target.value);
    this.join(this.at(node), cell);
    for (const source of args.slice(index + 1)) {
      const value = this.value(source.value);
      this.share(cell, source.spread ? this.element(value) : value);
      find(cell).merged.push(source);
    }
  }
}

/** A key, with `#name` for a private one. */
export function keyOf(node: TSESTree.Node, computed: boolean): Key {
  if (node.type === AST_NODE_TYPES.PrivateIdentifier) {
    return `#${node.name}`;
  }
  if (node.type === AST_NODE_TYPES.Literal) {
    return String(node.value);
  }
  return !computed && node.type === AST_NODE_TYPES.Identifier ? node.name : null;
}

export function nameOf(node: TSESTree.MemberExpression): Key {
  return memberKey(node) ?? keyOf(node.property, node.computed);
}

/** The key a property is kept under: one for every position of a list. */
export function plainKey(key: string): string {
  return isListIndex(key) ? ITEM : key;
}
