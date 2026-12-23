import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';

import { propertyKey, unwrap } from './expressions';

/*
 * Paths into a value, for `./request-count`: the keys still to be read from
 * the value at hand (`['items', '0', 'length']`).
 */

/** Any number of keys, in the middle of a path that grew too long to keep. */
export const ANY_KEYS = '<any keys>';
/** The name an entry of a form, of search parameters or of headers goes by, or the index of a list element. */
export const ENTRY_NAME = '<entry name>';
/** The request object itself, handed to a function that reads its body. */
export const WHOLE_REQUEST = '<request>';

/** A property key, one of the names above, or null when the key is only known at run time. */
export type Key = string | null;
export type Path = readonly Key[];

const LIST_INDEX = /^\d+$/u;

/** True for a position in a list. */
export function isListIndex(key: string): boolean {
  return LIST_INDEX.test(key);
}

/** True for a key that may be any property. */
export function isOpen(key: Key): boolean {
  return key === null || key === ANY_KEYS;
}

/** The key a member reads: a name, or a string, number or plain template literal. */
export function memberKey(node: TSESTree.MemberExpression): Key {
  if (!node.computed) {
    return node.property.type === AST_NODE_TYPES.Identifier ? node.property.name : null;
  }
  if (node.property.type === AST_NODE_TYPES.TemplateLiteral && node.property.expressions.length === 0) {
    return node.property.quasis[0]?.value.cooked ?? null;
  }
  return node.property.type === AST_NODE_TYPES.Literal ? String(node.property.value) : null;
}

/** The path left inside an element of a list, or null when the path reads the list's own properties. */
export function insideElement(want: Path): Path | null {
  const head = want[0];
  if (head === undefined) {
    return [];
  }
  if (head === ANY_KEYS) {
    return want;
  }
  return head === null || LIST_INDEX.test(head) ? want.slice(1) : null;
}

/** The path to an element's part from the list that holds it. A path that is empty means all text in the value. */
export function fromList(want: Path): Path {
  return want.length === 0 ? want : [null, ...want];
}

/** The same path with the element left open: any element of the list may be the one read. */
export function anyElement(want: Path): Path | null {
  const inside = insideElement(want);
  return inside === null ? null : fromList(inside);
}

/**
 * The path left once a value is written at `to`: `['length']` for `o.a = x`
 * read as `o.a.length`. Null when the write lands somewhere else, `short` when
 * the path ends before the write, so the value is a part of what is read.
 */
export function pastWrite(want: Path, to: Path, isListItem = false): Path | 'short' | null {
  for (let index = 0; index < to.length; index += 1) {
    const wanted = want[index];
    if (wanted === undefined) {
      return 'short';
    }
    if (wanted === ANY_KEYS) {
      return want.slice(index);
    }
    const written = to[index] as Key;
    const last = isListItem && index === to.length - 1;
    if ((wanted !== null && written !== null && wanted !== written) || (last && insideElement([wanted]) === null)) {
      return null;
    }
  }
  return want.slice(to.length);
}

/**
 * The path in a destructured value that ends up at `want` in the target
 * `name` of the pattern `top`: `['a', '0', 'length']` for `length` of `x` in
 * `{ a: [x] }`. Null when it reads the length of a rest array.
 */
export function throughPattern(name: TSESTree.Node, top: TSESTree.Node, want: Path): Path | null {
  let path = want;
  let current = name;
  while (current !== top && current.parent != null) {
    const parent: TSESTree.Node = current.parent;
    if (parent.type === AST_NODE_TYPES.Property && parent.value === current) {
      path = [propertyKey(parent), ...path];
    } else if (parent.type === AST_NODE_TYPES.ArrayPattern) {
      if (current.type === AST_NODE_TYPES.RestElement) {
        const rest = anyElement(path);
        if (rest === null) {
          return null;
        }
        path = rest;
      } else {
        path = [String(parent.elements.indexOf(current as TSESTree.DestructuringPattern)), ...path];
      }
    }
    current = parent;
  }
  return path;
}

/** The object a global is read from under its own name: `globalThis.JSON`, `window.atob`. */
export const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'window', 'self', 'global']);

/** The dotted name a call goes by, up to one step: `JSON.parse`, `merge`. The root is `''` for a value without a name. */
export function calledName(callee: TSESTree.Node): { readonly root: string | null; readonly method: string } | null {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return { root: null, method: callee.name };
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const method = memberKey(callee);
  if (method === null) {
    return null;
  }
  const object = unwrap(callee.object);
  if (object.type === AST_NODE_TYPES.Identifier) {
    return { root: GLOBAL_OBJECTS.has(object.name) ? null : object.name, method };
  }
  const holder = object.type === AST_NODE_TYPES.MemberExpression ? unwrap(object.object) : null;
  const isGlobal = holder?.type === AST_NODE_TYPES.Identifier && GLOBAL_OBJECTS.has(holder.name);
  return { root: isGlobal ? memberKey(object as TSESTree.MemberExpression) : '', method };
}

/** `JSON.parse`, `merge`. Only the method for a callee whose object has no name. */
export function dottedName(callee: TSESTree.Node): string {
  const called = calledName(callee);
  return called === null ? '' : called.root === null || called.root === '' ? called.method : `${called.root}.${called.method}`;
}
