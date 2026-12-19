import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import * as tsParser from '@typescript-eslint/parser';
import { ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { Linter, type Rule } from 'eslint';
import { describe, expect, it } from 'vitest';

import { findVariable, getInnermostScope, indexedChildAt, LINEAR_CHILD_LIMIT, variableOf } from '../src/scope';

type Scope = TSESLint.Scope.Scope;
type SourceCode = Readonly<TSESLint.SourceCode>;

/** Run `visit` over a parsed source, from inside a rule, so it sees ESLint's own scope manager. */
type LanguageOptions = Linter.Config['languageOptions'];

function analyze(
  code: string,
  languageOptions: LanguageOptions,
  visit: (sourceCode: SourceCode, nodes: TSESTree.Node[]) => void,
): void {
  const nodes: TSESTree.Node[] = [];
  const rule: Rule.RuleModule = {
    create(context) {
      const sourceCode = context.sourceCode as unknown as SourceCode;
      return {
        '*'(node: Rule.Node) {
          nodes.push(node as unknown as TSESTree.Node);
        },
        'Program:exit'() {
          visit(sourceCode, nodes);
        },
      };
    },
  };
  const linter = new Linter({ configType: 'flat' });
  const config: Linter.Config = {
    files: ['**/*.ts'],
    languageOptions,
    plugins: { scope: { rules: { probe: rule } } },
    rules: { 'scope/probe': 'error' },
  };
  const messages = linter.verify(code, [config], 'probe.ts');
  const fatal = messages.find((message) => message.fatal === true);
  if (fatal !== undefined) throw new Error(`fixture does not parse: ${fatal.message} (line ${String(fatal.line)})`);
}

const JS = `
var a = function named() { return function () {}; };
class C extends (class {}) { x = () => 1; static { let y; } #p = function () {}; m(a = () => 1) { for (let i = 0;;) { switch (i) { case 1: { let z; } } } } }
try {} catch (e) { (() => e)(); } finally {}
try { undeclared(); } catch { let e = 1; }
label: for (const k of [() => 1, () => 2]) {}
for (let i = 0, j = () => i; i < 1; i++) { const i2 = i; }
for (const key in { a }) { let a = key; }
with (obj) { (function () { return a + missing; }); }
const o = { get x() { return 1; }, set x(v) {}, [(() => 'k')()]: () => {} };
function f(p = function () {}, { q = () => 1 } = {}) { arguments; return p(q); }
(async function* g() { yield () => 1; })();
function shadow(a) { { let a = 2; { const a = 3; return a; } } }
let late = () => later; let later = 1;
console.log(process, window, globalThis);
`;

const TS = `
function over(a: string): void;
function over(a: number): void;
function over(a: any) {}
@dec(() => 1) class D<T extends (() => void)> { @prop(() => 2) f = (x: T) => x; constructor(private p = () => 3) {} }
@dec class E2<dec> { @dec m<dec>(@dec arg: dec) {} }
enum E { A = (() => 1)(), B }
declare module 'm' { export function z(): void; }
namespace N { export const q = () => 1; }
type Cond<T> = T extends (infer U)[] ? U : T extends () => infer R ? R : never;
type Mapped<T> = { [K in keyof T]: (v: T[K]) => void };
interface I<T> { m<U>(x: U): T; }
const g = <T,>(x: T) => <U,>(y: U) => x;
abstract class A2 { abstract m(): void; }
function withThis(this: Window, cb: (a: number) => void = () => {}) {}
let fnType: <T>(x: T) => T = (x) => x;
const X = 1; function typeShadow() { type X = string; return X; }
type T0 = 1; function valueShadow() { const T0 = 2; let t: T0; return t; }
class Typed { field: number = 1; method() { return this.field; } other: string = 'a'; }
`;

/** Repeated module-level shapes, so the parent scope has enough children for the indexed path. */
function manyTs(count: number): string {
  return Array.from(
    { length: count },
    (_, i) =>
      `const t${i}: (x: number) => number = (x) => x + t${i};\n` +
      `@dec(() => ${i}) class K${i}<P${i}> { f = () => K${i}; m(p: P${i}) { return p; } }\n` +
      `type Q${i}<T> = T extends string ? (T extends 'a' ? 1 : 2) : T extends number ? 3 : 4;`,
  ).join('\n');
}

/** One type alias whose conditional types nest deep enough to give one scope many children. */
function deepConditional(depth: number): string {
  let body = 'never';
  for (let i = depth; i > 0; i -= 1) body = `T extends ${String(i)} ? (T extends '${String(i)}' ? (x: T) => T : U) : ${body}`;
  return `type Deep<T, U> = ${body};`;
}

function manyJs(count: number): string {
  return Array.from(
    { length: count },
    (_, i) =>
      `function h${i}(a) { for (let k of a) { try { use(k); } catch (e) { let a = e; } } return v${i}; }\n` +
      `const v${i} = (x) => x + h${i}(v${i});`,
  ).join('\n');
}

const GLOBALS = { dec: 'readonly', prop: 'readonly', obj: 'readonly', use: 'readonly', console: 'readonly' } as const;
const withoutWith = (code: string): string => code.replace(/with \(obj\).*\n/, '');

const FIXTURES: Array<[label: string, code: string, languageOptions: LanguageOptions]> = [
  ['espree script', JS + manyJs(12), { sourceType: 'script', globals: GLOBALS }],
  ['espree module', withoutWith(JS) + manyJs(12), { sourceType: 'module', globals: GLOBALS }],
  ['espree commonjs', withoutWith(JS) + manyJs(12), { sourceType: 'commonjs', globals: GLOBALS }],
  [
    'ts module',
    withoutWith(JS) + TS + manyTs(12) + deepConditional(10),
    { parser: tsParser, sourceType: 'module', globals: GLOBALS, parserOptions: { experimentalDecorators: true } },
  ],
  [
    'ts script',
    JS.replace(/^class C .*\n/m, '') + TS.replace(/declare module 'm'.*\n/, '') + manyTs(12) + deepConditional(10),
    { parser: tsParser, sourceType: 'script', globals: GLOBALS },
  ],
];

/** Scopes whose children are out of source order or overlap, split by which path searches them. */
function unorderedScopes(scopes: readonly Scope[]): { linear: number; indexed: number } {
  let linear = 0;
  let indexed = 0;
  for (const scope of scopes) {
    const children = scope.childScopes;
    const unordered = children.some((child, i) => i > 0 && child.block.range[0] < children[i - 1]!.block.range[1]);
    if (!unordered) continue;
    if (children.length < LINEAR_CHILD_LIMIT) linear += 1;
    else indexed += 1;
  }
  return { linear, indexed };
}

describe('findVariable and getInnermostScope', () => {
  it.each(FIXTURES)('match ASTUtils for every node and every start scope (%s)', (_label, code, languageOptions) => {
    let comparisons = 0;
    const mismatches: string[] = [];
    let unordered = { linear: 0, indexed: 0 };
    analyze(code, languageOptions, (sourceCode, nodes) => {
      const scopes = sourceCode.scopeManager!.scopes as readonly Scope[];
      unordered = unorderedScopes(scopes);
      const compare = (what: string, node: TSESTree.Node, start: Scope, ours: unknown, theirs: unknown): void => {
        comparisons += 1;
        if (ours === theirs) return;
        const name = node.type === 'Identifier' ? ` ${node.name}` : '';
        mismatches.push(`${what}: ${node.type}${name} at ${String(node.range[0])} from ${start.type} [${String(start.block.range)}]`);
      };

      for (const node of nodes) {
        for (const start of scopes) {
          compare('getInnermostScope', node, start, getInnermostScope(start, node), ASTUtils.getInnermostScope(start, node));
          if (node.type !== 'Identifier') continue;
          compare('findVariable(node)', node, start, findVariable(start, node), ASTUtils.findVariable(start, node));
          compare('findVariable(name)', node, start, findVariable(start, node.name), ASTUtils.findVariable(start, node.name));
        }
        if (node.type === 'Identifier') {
          const own = sourceCode.getScope(node);
          compare('variableOf', node, own, variableOf(node, sourceCode), ASTUtils.findVariable(own, node));
        }
      }
    });

    expect(mismatches).toEqual([]);
    expect(comparisons).toBeGreaterThan(10_000);
    // The edge cases are really there: TS siblings out of order or overlapping, on the indexed path.
    if (languageOptions?.parser === tsParser) expect(unordered.indexed).toBeGreaterThan(0);
  });

  it.each(FIXTURES)('index picks the child a front-to-back scan picks (%s)', (_label, code, languageOptions) => {
    let comparisons = 0;
    const mismatches: string[] = [];
    analyze(code, languageOptions, (sourceCode, nodes) => {
      const scopes = sourceCode.scopeManager!.scopes as readonly Scope[];
      const nodeStarts = new Set(nodes.map((node) => node.range[0]));
      for (const scope of scopes) {
        const children = scope.childScopes;
        if (children.length === 0) continue;
        // Every node start, plus each child's edges and the positions either side of them.
        const locations = new Set(nodeStarts);
        for (const child of children) {
          const [start, end] = child.block.range;
          for (const at of [start - 1, start, start + 1, end - 1, end, end + 1]) locations.add(at);
        }
        for (const at of locations) {
          comparisons += 1;
          const scanned = children.find(({ block }) => block.range[0] <= at && at < block.range[1]) ?? null;
          if (indexedChildAt(scope, at) === scanned) continue;
          mismatches.push(`${scope.type} [${String(scope.block.range)}] at ${String(at)}`);
        }
      }
    });
    expect(mismatches).toEqual([]);
    expect(comparisons).toBeGreaterThan(10_000);
  });

  it('finds declared globals, shadowed names and unknown names like ASTUtils', () => {
    analyze(JS, { sourceType: 'script', globals: GLOBALS }, (sourceCode, nodes) => {
      const global = sourceCode.scopeManager!.globalScope as Scope;
      for (const name of ['obj', 'dec', 'missing', 'later', 'shadow', 'arguments']) {
        expect(findVariable(global, name)).toBe(ASTUtils.findVariable(global, name));
      }
      expect(findVariable(global, 'obj')).not.toBeNull();
      expect(findVariable(global, 'missing')).toBeNull();
      const shadowed = nodes.filter(
        (node): node is TSESTree.Identifier => node.type === 'Identifier' && node.name === 'a',
      );
      expect(shadowed.length).toBeGreaterThan(3);
      for (const node of shadowed) {
        expect(variableOf(node, sourceCode)).toBe(ASTUtils.findVariable(sourceCode.getScope(node), node));
      }
    });
  });
  it('scans like ASTUtils when a child block has no numeric range', () => {
    const child = (range: unknown): Scope => ({ block: { range }, childScopes: [] }) as unknown as Scope;
    const children = [child([0, 10]), ...Array.from({ length: LINEAR_CHILD_LIMIT }, () => child(undefined))];
    const root = { block: { range: [0, 100] }, childScopes: children } as unknown as Scope;
    const node = { range: [5, 6] } as TSESTree.Node;
    expect(ASTUtils.getInnermostScope(root, node)).toBe(children[0]);
    expect(getInnermostScope(root, node)).toBe(children[0]);
    const late = { range: [50, 51] } as TSESTree.Node;
    expect(() => ASTUtils.getInnermostScope(root, late)).toThrow(TypeError);
    expect(() => getInnermostScope(root, late)).toThrow(TypeError);
  });
});

describe('findVariable performance', () => {
  /** Every Identifier with the scope ESLint gives it, collected once so the timing covers only lookups. */
  function lookups(code: string, languageOptions: LanguageOptions): Array<[Scope, TSESTree.Identifier]> {
    const pairs: Array<[Scope, TSESTree.Identifier]> = [];
    analyze(code, languageOptions, (sourceCode, nodes) => {
      for (const node of nodes) if (node.type === 'Identifier') pairs.push([sourceCode.getScope(node), node]);
    });
    return pairs;
  }

  it.each([
    [
      'module-level names read from many functions',
      (i: number) => `const v${i} = load${i}();\nfunction f${i}() { return v${i}; }`,
      {},
    ],
    [
      'typed declarators, whose siblings are out of order',
      (i: number) => `const v${i}: (x: number) => number = (x) => x + v${i};`,
      { parser: tsParser },
    ],
  ] as const)(
    'scales linearly with the number of top-level scopes (%s)',
    (_label, line, languageOptions) => {
      const make = (count: number): string => Array.from({ length: count }, (_, i) => line(i)).join('\n');
      // Kept small so both files' scopes and nodes stay in cache. Each lookup does the same few
      // steps at any size, but once the file outgrows the CPU cache every step costs more, and a
      // CI runner's smaller cache made 1200 declarators read a ratio of 24 against 150. A
      // front-to-back scan per lookup still reads about 100 at these sizes.
      const small = lookups(make(50), languageOptions);
      const large = lookups(make(400), languageOptions);
      expectLinearScaling(small, large, (pairs) => {
        for (const [scope, node] of pairs) findVariable(scope, node);
      });
    },
    60_000,
  );
});
