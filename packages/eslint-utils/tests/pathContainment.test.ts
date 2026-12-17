import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { Linter, type Rule } from 'eslint';
import { describe, expect, it } from 'vitest';

import {
  containmentGuard,
  isContainedBefore,
  isContainmentTestedResult,
  isExitGuard,
  type PathContainmentContext,
} from '../src/pathContainment';

const PATH_FUNCTIONS = new Set(['relative', 'isAbsolute', 'resolve', 'join', 'normalize']);

function containmentFor(sourceCode: Readonly<TSESLint.SourceCode>): PathContainmentContext {
  return {
    sourceCode,
    pathFunction: (callee) => {
      const name =
        callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
          ? callee.property.name
          : callee.type === 'Identifier'
            ? callee.name
            : null;
      return name !== null && PATH_FUNCTIONS.has(name) ? name : null;
    },
    isPathSep: (node) => sourceCode.getText(node) === 'path.sep' || sourceCode.getText(node) === 'sep',
    holdsResolved: (node) => node.type === 'Identifier' && node.name === 'full',
    fixedBase: (node) => !sourceCode.getText(node).includes('input'),
    isGuardCall: (node) =>
      node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'isInside',
  };
}

/** Reports each `sink(...)` call that no containment test of `full` guards. */
const rule: Rule.RuleModule = {
  create(context) {
    const sourceCode = context.sourceCode as unknown as Readonly<TSESLint.SourceCode>;
    const containment = containmentFor(sourceCode);
    return {
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'sink') {
          if (!isContainedBefore(node as unknown as TSESTree.Node, containment)) {
            context.report({ node, message: 'unguarded' });
          }
        }
      },
    };
  },
};

/** Reports each `if` that exits when `full` is outside. */
const exitRule: Rule.RuleModule = {
  create(context) {
    const sourceCode = context.sourceCode as unknown as Readonly<TSESLint.SourceCode>;
    const guard = containmentGuard(containmentFor(sourceCode));
    return {
      IfStatement(node) {
        if (isExitGuard(node as unknown as TSESTree.Node, guard, sourceCode)) {
          context.report({ node, message: 'exit guard' });
        }
      },
    };
  },
};

function lint(body: string, ruleModule: Rule.RuleModule): Linter.LintMessage[] {
  const linter = new Linter();
  const code = `function h(input) {\n  const full = path.resolve(BASE, input);\n${body}\n}`;
  const messages = linter.verify(code, {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    plugins: { test: { rules: { containment: ruleModule } } },
    rules: { 'test/containment': 'error' },
  });
  expect(messages.filter((message) => message.ruleId !== 'test/containment')).toEqual([]);
  return messages;
}

function contained(body: string): boolean {
  return lint(body, rule).length === 0;
}

describe('isContainedBefore', () => {
  it.each([
    [
      'an if that exits when outside',
      "if (!full.startsWith(BASE + path.sep)) throw new Error('outside');\nsink(full);",
    ],
    ['an if around the sink', 'if (full.startsWith(BASE + path.sep)) sink(full);'],
    ['a ternary around the sink', 'return full.startsWith(`${BASE}/`) ? sink(full) : null;'],
    ['an && before the sink', 'return full.startsWith(BASE + sep) && sink(full);'],
    ['an || before the sink', 'return !full.startsWith(BASE + sep) || sink(full);'],
    ['a const boolean', 'const ok = full.startsWith(BASE + path.sep);\nif (!ok) return;\nsink(full);'],
    ['a literal base with a separator', "if (!full.startsWith('/srv/data/')) return;\nsink(full);"],
    [
      'relative refused when it climbs or is absolute',
      "const rel = path.relative(BASE, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);",
    ],
    [
      'relative refused as .. and ../ and absolute',
      "const rel = path.relative(BASE, full);\nif (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return;\nsink(full);",
    ],
    ['a guard call as the test', 'if (!isInside(BASE, full)) return;\nsink(full);'],
    [
      'one inline relative call spaced differently',
      "if (path.relative(BASE,full) === '..' || path.relative(BASE, full).startsWith('..' + sep) || path.isAbsolute(path.relative(BASE, full))) return;\nsink(full);",
    ],
    [
      'one inline relative call refused three ways',
      "if (path.relative(BASE, full) === '..' || path.relative(BASE, full).startsWith('..' + sep) || path.isAbsolute(path.relative(BASE, full))) return;\nsink(full);",
    ],
    ['a guard call as a statement', 'isInside(BASE, full);\nsink(full);'],
  ])('accepts %s', (_name, body) => {
    expect(contained(body)).toBe(true);
  });

  it.each([
    ['no test', 'sink(full);'],
    ['an ignored test', 'full.startsWith(BASE + path.sep);\nsink(full);'],
    ['a test that guards another statement', "if (full.startsWith(BASE + path.sep)) log('inside');\nsink(full);"],
    ['a test after the sink', "sink(full);\nif (!full.startsWith(BASE + path.sep)) throw new Error('outside');"],
    [
      'a test in a nested function',
      "const check = () => { if (!full.startsWith(BASE + path.sep)) throw new Error('outside'); };\nsink(full);",
    ],
    ['a base with no separator', "if (!full.startsWith(BASE)) throw new Error('outside');\nsink(full);"],
    ['a literal base with no separator', "if (!full.startsWith('/srv/data')) return;\nsink(full);"],
    ['a separator alone', 'if (!full.startsWith(path.sep)) return;\nsink(full);'],
    ['the root directory', "if (!full.startsWith('/')) return;\nsink(full);"],
    ['a base the input picks', 'if (!full.startsWith(input + path.sep)) return;\nsink(full);'],
    ['an untested relative', 'path.relative(BASE, full);\nsink(full);'],
    [
      'relative with no absolute check',
      "const rel = path.relative(BASE, full);\nif (rel.startsWith('..')) return;\nsink(full);",
    ],
    [
      'relative refused only as ..',
      "const rel = path.relative(BASE, full);\nif (rel === '..' || path.isAbsolute(rel)) return;\nsink(full);",
    ],
    [
      'relative to the root',
      "const rel = path.relative('/', full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);",
    ],
    [
      'relative to the working directory',
      "const rel = path.relative(process.cwd(), full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);",
    ],
    ['an if that does not exit', "if (!full.startsWith(BASE + path.sep)) log('outside');\nsink(full);"],
    [
      'refusals of two different inline relative calls',
      "if (path.relative(BASE + '/sub', full) === '..' || path.relative(BASE, full).startsWith('..' + sep) || path.isAbsolute(path.relative(BASE, full))) return;\nsink(full);",
    ],
    [
      'a base binding written inside the test',
      "let b = BASE + '/sub';\nif (path.relative(b, full) === '..' || (b = BASE) === '' || path.relative(b, full).startsWith('..' + sep) || path.isAbsolute(path.relative(b, full))) return;\nsink(full);",
    ],
    [
      'a member read as the base',
      "if (path.relative(o.b, full) === '..' || path.relative(o.b, full).startsWith('..' + sep) || path.isAbsolute(path.relative(o.b, full))) return;\nsink(full);",
    ],
    [
      'string bases that differ only in spacing',
      "if (path.relative('/srv/s ub', full) === '..' || path.relative('/srv/sub', full).startsWith('..' + sep) || path.isAbsolute(path.relative('/srv/sub', full))) return;\nsink(full);",
    ],
    [
      'refusals of inline relative calls that may differ on each run',
      "if (path.relative(next(), full).startsWith('..') || path.isAbsolute(path.relative(next(), full))) return;\nsink(full);",
    ],
  ])('rejects %s', (_name, body) => {
    expect(contained(body)).toBe(false);
  });
});

describe('isExitGuard', () => {
  it.each([
    ['a throw when outside', "if (!full.startsWith(BASE + path.sep)) throw new Error('outside');"],
    ['a return through a const boolean', 'const ok = full.startsWith(BASE + path.sep);\nif (!ok) return;'],
    ['a relative refusal', "const rel = path.relative(BASE, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;"],
  ])('accepts %s', (_name, body) => {
    expect(lint(body, exitRule)).toHaveLength(1);
  });

  it.each([
    ['an if that does not exit', "if (!full.startsWith(BASE + path.sep)) log('outside');"],
    ['an if with an else', "if (!full.startsWith(BASE + path.sep)) return;\nelse log('inside');"],
    ['an exit when inside', 'if (full.startsWith(BASE + path.sep)) return;'],
    ['a base with no separator', 'if (!full.startsWith(BASE)) return;'],
  ])('rejects %s', (_name, body) => {
    expect(lint(body, exitRule)).toHaveLength(0);
  });
});

/** Reports each `realpath(...)` call whose result no containment test reads. */
const resultRule: Rule.RuleModule = {
  create(context) {
    const sourceCode = context.sourceCode as unknown as Readonly<TSESLint.SourceCode>;
    const { holdsResolved: _unused, ...containment } = containmentFor(sourceCode);
    return {
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'realpath') {
          if (!isContainmentTestedResult(node as unknown as TSESTree.CallExpression, containment)) {
            context.report({ node, message: 'untested' });
          }
        }
      },
    };
  },
};

function untested(code: string): number {
  const linter = new Linter();
  const messages = linter.verify(code, [
    {
      languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
      plugins: { t: { rules: { result: resultRule } } },
      rules: { 't/result': 'error' },
    },
  ]);
  expect(messages.filter((message) => message.fatal === true)).toEqual([]);
  return messages.length;
}

describe('isContainmentTestedResult', () => {
  it('accepts a result kept in a const and refused by an exit guard after the call', () => {
    expect(untested(`function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) return; use(p); }`)).toBe(0);
    expect(untested(`async function f(p) { const real = await realpath(p); if (!real.startsWith(base + sep)) throw new Error('x'); }`)).toBe(0);
    expect(
      untested(
        `function f(p) { const real = realpath(p); const rel = path.relative(base, real); if (rel.startsWith('..') || path.isAbsolute(rel)) return; use(real); }`,
      ),
    ).toBe(0);
  });

  it('accepts a result whose later read runs only when the test passed', () => {
    expect(untested(`function f(p) { const real = realpath(p); if (real.startsWith(base + sep)) use(real); }`)).toBe(0);
    expect(untested(`function f(p) { const real = realpath(p); return real.startsWith(base + sep) ? use(real) : null; }`)).toBe(0);
    expect(untested(`function f(p) { const real = realpath(p); isInside(base, real) && use(real); }`)).toBe(0);
  });

  it('rejects a result that is never tested, or tested against nothing', () => {
    expect(untested(`function f(p) { const real = realpath(p); use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); real.startsWith(base + sep); use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); if (!real.startsWith(base)) return; use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); if (!real.startsWith('/')) return; use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); if (!real.startsWith(input + sep)) return; use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); if (!other.startsWith(base + sep)) return; use(real); }`)).toBe(1);
  });

  it('rejects a result that is not kept in a const of its own', () => {
    expect(untested(`function f(p) { if (!realpath(p).startsWith(base + sep)) return; use(p); }`)).toBe(1);
    expect(untested(`function f(p) { let real = realpath(p); if (!real.startsWith(base + sep)) return; use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const { real } = realpath(p); if (!real.startsWith(base + sep)) return; }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p) + tail; if (!real.startsWith(base + sep)) return; }`)).toBe(1);
    expect(untested(`function f(p) { use(realpath(p)); }`)).toBe(1);
  });

  it('rejects an exit guard that does not decide all that follows', () => {
    expect(untested(`function f(p) { const real = realpath(p); if (flag) { if (!real.startsWith(base + sep)) return; } use(real); }`)).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); use(real); if (!real.startsWith(base + sep)) return; }`)).toBe(1);
    expect(untested(`function f(p) { if (flag) { const real = realpath(p); if (!real.startsWith(base + sep)) return; } }`)).toBe(0);
    // A use in a hoisted function called before the guard, and a use inside the guard beyond its test.
    expect(
      untested(`function f(p) { const real = realpath(p); go(); if (!real.startsWith(base + sep)) return; function go() { use(real); } }`),
    ).toBe(1);
    expect(untested(`function f(p) { const real = realpath(p); if (use(real) || !real.startsWith(base + sep)) return; }`)).toBe(1);
    // After `||`, the use runs only for a path inside the base.
    expect(untested(`function f(p) { const real = realpath(p); if (!real.startsWith(base + sep) || use(real)) return; }`)).toBe(0);
    expect(
      untested(`function f(p) { const real = realpath(p); if (path.relative(base, real).startsWith('..') || path.isAbsolute(path.relative(base, real))) return; use(real); }`),
    ).toBe(0);
  });

  it('lets the branch that exits use the result only in the message of the error it throws', () => {
    expect(untested("function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) { throw new Error('outside: ' + real); } }")).toBe(0);
    expect(untested('function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) { throw new RangeError(`${real} escapes`); } }')).toBe(0);
    expect(untested('function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) { remove(real); return; } }')).toBe(1);
    expect(untested('function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) { console.error(real); return; } }')).toBe(1);
    expect(untested('function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) { throw wrap(real); } }')).toBe(1);
    expect(untested('function f(p) { const real = realpath(p); if (!real.startsWith(base + sep)) { log(new Error(real)); return; } }')).toBe(1);
  });

  it('rejects a test in another function or before the call', () => {
    expect(
      untested(`function f(p) { const real = realpath(p); const check = () => { if (!real.startsWith(base + sep)) return; }; use(real); }`),
    ).toBe(1);
    expect(
      untested(`function g(real) { if (!real.startsWith(base + sep)) return; } function f(p) { const real = realpath(p); use(real); }`),
    ).toBe(1);
  });
});

/** The three refusals of an inline `path.relative(base, full)`, then the sink. */
function refusals(base: string): string {
  return `if (path.relative(${base}, full) === '..' || path.relative(${base}, full).startsWith('..' + sep) || path.isAbsolute(path.relative(${base}, full))) return;\nsink(full);`;
}

describe('inline relative refusals', () => {
  it.each([
    ['a bare name', refusals('BASE')],
    ['a bare const object (relative throws on anything but a string)', `const o = { toString() { return BASE; } };\n${refusals('o')}`],
    ['a template of string consts', `const sub = 'sub';\n${refusals('`${sub}/x`')}`],
    ['a string const plus text', `const root = '/srv';\n${refusals("root + '/sub'")}`],
    ['a const built by a path function', `const root = path.join('/srv', 'data');\n${refusals('`${root}/sub`')}`],
    ['a const that is a template', `const root = \`\${BASE}/sub\`;\n${refusals('root')}`],
    ['a let never written', `let sub = 'sub';\n${refusals('`/srv/${sub}`')}`],
    [
      'a stored relative whose let base is only written later',
      `let b = '/srv/data';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);\nb = '/srv/other';`,
    ],
    [
      'a startsWith whose let base is only written later',
      `let b = '/srv/data';\nif (!full.startsWith(b + sep)) return;\nsink(full);\nb = '/srv/other';`,
    ],
    ['__dirname in a template', refusals('`${__dirname}/sub`')],
    ['an object read only as a boolean', `const o = {};\n${refusals("(o ? '/srv/a' : '/srv/a')")}`],
    ['a destructured literal', `const [b] = ['/srv/data'];\n${refusals('b')}`],
    ['a const beside eval', `const b = '/srv/data';\neval(code);\n${refusals('b')}`],
    [
      'a for-of of fixed directories',
      `for (const root of ['/srv/data', '/srv/other']) {\nif (path.relative(root, full) === '..' || path.relative(root, full).startsWith('..' + sep) || path.isAbsolute(path.relative(root, full))) continue;\nsink(full);\n}`,
    ],
    ['a write after the sink in the same function', `let b = '/srv/data';\n${refusals('b')}\nb = 'x';`],
    ['a compound write after the sink', `let b = '/srv/data';\n${refusals('b')}\nb += '/x';`],
    ['a later write in a loop that does not hold the test', `let b = '/srv/data';\n${refusals('b')}\nfor (const x of xs) { b = x; }`],
  ])('pairs %s', (_name, body) => {
    expect(contained(body)).toBe(true);
  });

  it.each([
    ['an object converted by a template', `const o = { toString() { return BASE; } };\n${refusals('`${o}`')}`],
    ['an object converted by +', `const o = { toString() { return ''; } };\n${refusals("'/srv' + o")}`],
    ['an object converted by a unary minus', `const o = { valueOf() { return 1; } };\n${refusals('`${-o}`')}`],
    ['an object held in an array', `const o = { toString() { return BASE; } };\n${refusals('[o]')}`],
    ['an instance in a template', `const o = new Base();\n${refusals('`${o}`')}`],
    ['a call result in a template', `const sub = pick();\n${refusals('`/srv/${sub}`')}`],
    ['a regex literal in a template', `const re = /x/;\n${refusals('`${re}`')}`],
    ['an undeclared name in a template', refusals('`${ROOT}/sub`')],
    ['a write before the test', `let b = '/srv/data';\nb = other();\n${refusals('b')}`],
    ['a broad initializer with a write after the sink', `let b = '/';\n${refusals('b')}\nb = 'x';`],
    [
      'a broad initializer read through a stored relative with a write after',
      `let b = '/';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);\nb = 'x';`,
    ],
    ['a write in a closure declared after the sink', `let b = '/srv/data';\n${refusals('b')}\nfunction set() { b = BASE; }`],
    ['a later write in a loop that holds the test', `let b = '/srv/data';\nfor (const x of xs) {\n${refusals('b')}\nb = '/';\n}`],
    ['a binding declared twice', `var b = '/srv/data/sub';\nvar b = '/srv/data';\n${refusals('b')}`],
    [
      'an earlier write to the root, with the relative result stored',
      `let b = '/srv/data';\nb = '/';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an earlier write of a call, with the relative result stored',
      `let b = '/srv/data';\nb = other();\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an earlier write of another directory, with the relative result stored',
      `let b = '/srv/data';\nb = '/srv/other';\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'a closure write before a stored relative',
      `let b = '/srv/data';\nfunction set() { b = '/'; }\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an alias of a binding written earlier',
      `let a = '/srv/data';\na = '/';\nconst b = a;\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an array destructure of a binding written earlier',
      `let a = '/srv/data';\na = '/';\nconst [b] = [a];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an object destructure of a binding written earlier',
      `let a = '/srv/data';\na = '/';\nconst { b } = { b: a };\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an array destructure before startsWith',
      `let a = '/srv/data';\na = '/';\nconst [b] = [a];\nif (!full.startsWith(b + sep)) return;\nsink(full);`,
    ],
    [
      'eval with no assignment before a stored relative',
      `let b = '/srv/data';\neval(code);\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'eval with no assignment before startsWith',
      `let b = '/srv/data';\neval(code);\nif (!full.startsWith(b + '/')) return;\nsink(full);`,
    ],
    [
      'a write in the other branch before a stored relative',
      `let b = '/srv/data';\nif (flag) { b = '/'; } else { b = '/srv/data'; }\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`,
    ],
    [
      'an earlier write to the root before startsWith',
      `let b = '/srv/data';\nb = '/';\nif (!full.startsWith(b + sep)) return;\nsink(full);`,
    ],
    [
      'a for-of of a binding written earlier',
      `let a = '/srv/data';\na = '/';\nfor (const b of [a]) {\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) continue;\nsink(full);\n}`,
    ],
    [
      'a for-of of a binding written earlier before startsWith',
      `let a = '/srv/data';\na = '/';\nfor (const b of [a]) {\nif (!full.startsWith(b + sep)) continue;\nsink(full);\n}`,
    ],
    [
      'a for-of that includes a broad base',
      `for (const root of ['/srv/data', '/']) {\nif (path.relative(root, full) === '..' || path.relative(root, full).startsWith('..' + sep) || path.isAbsolute(path.relative(root, full))) continue;\nsink(full);\n}`,
    ],
  ])('does not pair %s', (_name, body) => {
    expect(contained(body)).toBe(false);
  });
});

describe('global names in inline relative refusals', () => {
  /** Lints a whole file: `before` at the top level, then the handler. */
  function containedIn(before: string, base: string, sourceType: 'module' | 'script' = 'module'): boolean {
    const linter = new Linter();
    const code = `${before}\nfunction h(input) {\n  const full = path.resolve(BASE, input);\n${refusals(base)}\n}`;
    const messages = linter.verify(code, {
      languageOptions: { ecmaVersion: 'latest', sourceType },
      plugins: { test: { rules: { containment: rule } } },
      rules: { 'test/containment': 'error' },
    });
    expect(messages.filter((message) => message.ruleId !== 'test/containment')).toEqual([]);
    return messages.length === 0;
  }

  it('pairs a global nothing writes', () => {
    expect(containedIn('', 'GB')).toBe(true);
    expect(containedIn('function f() { globalThis.OTHER = 1; return globalThis.GB; }', 'GB')).toBe(true);
    expect(containedIn('class A { m() { this.GB = 1; } }', 'GB')).toBe(true);
    expect(containedIn("var GB = '/srv/data';", 'GB', 'script')).toBe(true);
  });

  it.each([
    ['an assignment on globalThis', 'function f() { globalThis.GB = 1; }'],
    ['an assignment on window', 'function f() { window.GB = 1; }'],
    ['an update on global', 'function f() { global.GB++; }'],
    ['a delete on self', 'function f() { delete self.GB; }'],
    ['a destructuring into the global object', 'function f(o) { ({ a: globalThis.GB } = o); }'],
    ['a string key', "function f() { globalThis['GB'] = 1; }"],
    ['a key that is not fixed', 'function f(k) { globalThis[k] = 1; }'],
    ['the global object handed on', 'function f() { Object.assign(globalThis, { GB: 1 }); }'],
    ['the global object under another name', 'const g = globalThis; function f() { g.GB = 1; }'],
    ['the global object reached through itself', 'function f() { globalThis.window.GB = 1; }'],
    ['this in a plain function', 'function f() { this.GB = 1; }'],
    ['a direct write', 'function f() { GB = 1; }'],
  ])('does not pair a global written by %s', (_name, before) => {
    expect(containedIn(before, 'GB')).toBe(false);
  });

  it.each([
    ['one side of ||', 'function f(w, v) { (w || globalThis).GB = v; }'],
    ['a branch of ?:', 'function f(c, o, v) { (c ? globalThis : o).GB = v; }'],
    ['a const that may hold it', 'const g = cond ? globalThis : other; function f(v) { g.GB = v; }'],
    ['a default value', 'function f(v, g = globalThis) { g.GB = v; }'],
    ['an element of an array', 'function f(v) { [globalThis][0].GB = v; }'],
    ['reached through an indirect eval', 'function f(v) { (0, eval)("this").GB = v; }'],
    ['reached through Function', 'function f(v) { Function("return this")().GB = v; }'],
  ])('does not pair a global when the global object is %s', (_name, before) => {
    expect(containedIn(before, 'GB')).toBe(false);
  });

  it('pairs a global when the global object is only read', () => {
    expect(containedIn("const ok = typeof window !== 'undefined' && window.name === 'x';", 'GB')).toBe(true);
    expect(containedIn('const g = globalThis; const v = g.OTHER; g.fetch(v);', 'GB')).toBe(true);
    expect(containedIn('function E() { EventEmitter.call(this); const self = this; self.on(1); }', 'GB')).toBe(true);
  });

  it('reads a var at the top of a script as a property of the global object', () => {
    expect(containedIn("var GB = '/srv/data/sub'; function f() { globalThis.GB = '/srv/data'; }", 'GB', 'script')).toBe(false);
    // In a module the same `var` is a local binding.
    expect(containedIn("var GB = '/srv/data/sub'; function f() { globalThis.GB = '/srv/data'; }", 'GB', 'module')).toBe(true);
  });
});

describe('isBroadBase through isContainedBefore', () => {
  it.each([
    ['path.join()', 'path.join()'],
    ['a template of process.cwd()', '`${process.cwd()}`'],
    ['process.cwd() plus a separator', "process.cwd() + '/'"],
    ['path.resolve of a dot', "path.resolve('.')"],
    ['path.normalize of a dot', "path.normalize('.')"],
    ['path.join of the working directory', 'path.join(process.cwd())'],
    ['a dot and a slash', "'./'"],
    ['a template of a separator', "`${'/'}`"],
  ])('refuses %s as a base', (_name, base) => {
    expect(
      contained(`const rel = path.relative(${base}, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`),
    ).toBe(false);
  });

  it.each([
    ['a directory under the working directory', "path.join(process.cwd(), 'public')"],
    ['a template with a directory', '`${process.cwd()}/public`'],
    ['a named base', 'BASE'],
  ])('accepts %s as a base', (_name, base) => {
    expect(
      contained(`const rel = path.relative(${base}, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`),
    ).toBe(true);
  });
});

describe('writes that only look later', () => {
  it.each([
    ['a later statement of a nested block', `let b = '/srv/data';\n{\n${refusals('b')}\nb = 'x';\n}`],
    ['a later statement that nests the write', `let b = '/srv/data';\n${refusals('b')}\nif (flag) { b = 'x'; }`],
  ])('pairs with %s', (_name, body) => {
    expect(contained(body)).toBe(true);
  });

  it.each([
    [
      'a later case test',
      `let b = '/srv/data';\nswitch (0) {\ndefault:\n${refusals('b')}\nbreak;\ncase (b = '/etc', 1):\n}`,
    ],
    ['a later statement of the same case', `let b = '/srv/data';\nswitch (0) {\ndefault:\n${refusals('b')}\nb = '/';\n}`],
    ['a write in finally', `let b = '/srv/data';\ntry {\n${refusals('b')}\n} finally { b = '/'; }`],
    ['a write in the other branch', `let b = '/srv/data';\nif (flag) {\n${refusals('b')}\n} else { b = '/'; }`],
    ['a write in the update of a loop', `let b = '/srv/data';\nfor (let i = 0; i < 2; i += 1, b = '/') {\n${refusals('b')}\n}`],
    ['eval in the function', `let b = '/srv/data';\neval(code);\n${refusals('b')}\nb = 'x';`],
    ['arguments in the function', `let b = '/srv/data';\narguments[0] = 1;\n${refusals('b')}\nb = 'x';`],
  ])('does not pair with %s', (_name, body) => {
    expect(contained(body)).toBe(false);
  });
});

describe('member writes, destructured literals and named loop arrays (#404)', () => {
  it('refuses a base whose member is written before the test', () => {
    expect(
      contained(`const o = { c: BASE };\no.c = '/';\nconst rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`),
    ).toBe(false);
  });

  it('accepts a base whose member is only written after the test', () => {
    expect(
      contained(`const o = { c: BASE };\nconst rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);\no.c = '/';`),
    ).toBe(true);
  });

  it.each([
    ['array destructured broad literal', `const [b] = ['/'];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['object destructured broad literal', `const { b } = { b: '/' };\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['named loop array with broad literal', `const ROOTS = [BASE, '/'];\nfor (const r of ROOTS) {\n  const rel = path.relative(r, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n  sink(full);\n}`],
  ])('refuses %s', (_name, body) => {
    expect(contained(body)).toBe(false);
  });

  it.each([
    ['array destructured non-broad base', `const [b] = [BASE];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['named loop array with non-broad bases', `const ROOTS = [BASE, '/srv/other'];\nfor (const r of ROOTS) {\n  const rel = path.relative(r, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n  sink(full);\n}`],
  ])('accepts %s', (_name, body) => {
    expect(contained(body)).toBe(true);
  });
});

describe('what a base holder may hold by the test (#404)', () => {
  const REL = "const rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);";
  const LOOP = "for (const r of ROOTS) {\n  const rel = path.relative(r, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n  sink(full);\n}";

  it.each([
    ['a write through an alias', `const o = { c: BASE };\nconst p = o;\np.c = '/';\n${REL}`],
    ['a write through an alias of an alias', `const o = { c: BASE };\nconst p = o;\nconst q = p;\nq.c = '/';\n${REL}`],
    ['Object.assign', `const o = { c: BASE };\nObject.assign(o, { c: '/' });\n${REL}`],
    ['Reflect.set', `const o = { c: BASE };\nReflect.set(o, 'c', '/');\n${REL}`],
    ['Object.defineProperty', `const o = { c: BASE };\nObject.defineProperty(o, 'c', { value: '/' });\n${REL}`],
    ['an unknown call', `const o = { c: BASE };\nmutate(o);\n${REL}`],
    ['a method call on the holder', `const o = { c: BASE, reset() { this.c = '/'; } };\no.reset();\n${REL}`],
    ['a write under a key that is not fixed', `const o = { c: BASE };\no[key] = '/';\n${REL}`],
    ['a write in a closure', `const o = { c: BASE };\nconst f = () => { o.c = '/'; };\n${REL}`],
    ['a write through || ', `const o = { c: BASE };\n(other || o).c = '/';\n${REL}`],
    ['a holder stored elsewhere', `const o = { c: BASE };\nregistry.o = o;\n${REL}`],
    ['a holder returned from a closure', `const o = { c: BASE };\nconst get = () => o;\n${REL}`],
    ['a deeper read under a written key', `const o = { c: { d: BASE } };\no.c = { d: '/' };\nconst rel = path.relative(o.c.d, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['a deeper read under a handed-on part', `const o = { c: { d: BASE } };\nmutate(o.c);\nconst rel = path.relative(o.c.d, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['a destructured alias of a written holder', `const o = { c: BASE };\no.c = '/';\nconst { c } = o;\nconst rel = path.relative(c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['a name that holds a written holder', `const o = { c: BASE };\nconst p = o;\no.c = '/';\nconst rel = path.relative(p.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`],
    ['a startsWith base under a written key', `const o = { c: BASE };\no.c = '/';\nif (!full.startsWith(o.c + path.sep)) return;\nsink(full);`],
  ])('refuses a member base after %s', (_name, body) => {
    expect(contained(body)).toBe(false);
  });

  it.each([
    ['push', "ROOTS.push('/');"],
    ['unshift', "ROOTS.unshift('/');"],
    ['splice', "ROOTS.splice(0, 1, '/');"],
    ['fill', "ROOTS.fill('/');"],
    ['an index write', "ROOTS[0] = '/';"],
    ['a length write', 'ROOTS.length = 0;'],
    ['an unknown call', 'addRoots(ROOTS);'],
    ['an alias push', "const more = ROOTS;\nmore.push('/');"],
  ])('refuses a named loop array changed by %s', (_name, change) => {
    expect(contained(`const ROOTS = [BASE];\n${change}\n${LOOP}`)).toBe(false);
  });

  it.each([
    ['a write to another key', `const o = { c: BASE, n: 0 };\no.n = 1;\n${REL}`],
    ['an update of another key in a closure', `const o = { c: BASE, hits: 0 };\nfunction inc() { o.hits++; }\n${REL}`],
    ['a write deeper under another key', `const o = { c: BASE, cache: {} };\no.cache.x = 1;\n${REL}`],
    ['a startsWith base and a write under another key', `const o = { c: BASE, cache: {} };\no.cache.x = 1;\nif (!full.startsWith(o.c + path.sep)) return;\nsink(full);`],
    ['a member read handed to a call', `const o = { c: BASE };\nlog(o.c);\n${REL}`],
    ['a reading method on the holder', `const o = { c: BASE };\nconst has = o.hasOwnProperty('c');\n${REL}`],
    ['JSON.stringify of the holder', `const o = { c: BASE };\nconsole.log(JSON.stringify(o));\n${REL}`],
    ['a test of the holder', `const o = { c: BASE };\nif (!o) return;\n${REL}`],
    ['a write that only runs after the test', `const o = { c: BASE };\n${REL}\nmutate(o);`],
    ['an alias written under another key', `const o = { c: BASE, n: 0 };\nconst p = o;\np.n = 1;\n${REL}`],
  ])('accepts a member base after %s', (_name, body) => {
    expect(contained(body)).toBe(true);
  });

  it.each([
    ['a write to a key that is not an element', "ROOTS.label = 'x';"],
    ['a reading method', "const all = ROOTS.join(',');"],
    ['a map', 'const upper = ROOTS.map((r) => r.toUpperCase());'],
    ['a spread copy that is pushed', "const copy = [...ROOTS];\ncopy.push('/');"],
  ])('accepts a named loop array after %s', (_name, change) => {
    expect(contained(`const ROOTS = [BASE, '/srv/x'];\n${change}\n${LOOP}`)).toBe(true);
  });

  it.each([
    ['an object literal entry', "const o = { c: '/' };\nconst rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a nested object literal entry', "const o = { a: { c: '' } };\nconst rel = path.relative(o.a.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['an array literal entry', "const a = [BASE, '/'];\nconst rel = path.relative(a[1], full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a default beside void 0', "const [b = '/'] = [void 0];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a default beside an unknown value', "const [b = '/'] = [maybe()];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a default beside a missing element', "const [, b = '/'] = [BASE];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['an object default beside an unknown object', "const { b = '/' } = opts();\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a destructuring of a destructured array', "const [a] = [['/']];\nconst [b] = a;\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a loop over an alias of an array', "const A = [BASE, '/'];\nconst ROOTS = A;\nfor (const r of ROOTS) {\n  const rel = path.relative(r, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n  sink(full);\n}"],
    ['a loop over a member array', "const cfg = { roots: [BASE, '/'] };\nfor (const r of cfg.roots) {\n  const rel = path.relative(r, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n  sink(full);\n}"],
  ])('refuses a broad base read through %s', (_name, body) => {
    expect(contained(body)).toBe(false);
  });

  it.each([
    ['a default beside a known value', "const [b = '/'] = [BASE + '/x'];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a default beside a settled name', "const SAFE = '/srv/app';\nconst [b = '/'] = [SAFE];\nconst rel = path.relative(b, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['an object literal entry that is not broad', "const o = { c: '/srv/app', d: '/' };\nconst rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"],
    ['a loop over an alias of an array that is not broad', "const A = [BASE, '/srv/x'];\nconst ROOTS = A;\nfor (const r of ROOTS) {\n  const rel = path.relative(r, full);\n  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;\n  sink(full);\n}"],
  ])('accepts a base read through %s', (_name, body) => {
    expect(contained(body)).toBe(true);
  });
});

describe('long alias chains of a base holder (#404 review)', () => {
  it('refuses, without overflowing the stack, a holder reached through thousands of aliases', () => {
    const aliases = Array.from({ length: 4000 }, (_, i) => `const a${i + 1} = a${i};`).join('\n');
    const body = `const a0 = { c: BASE };\n${aliases}\nconst rel = path.relative(a0.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);`;
    expect(contained(body)).toBe(false);
  });

  it('still accepts a short alias chain that writes nothing', () => {
    expect(
      contained("const o = { c: BASE };\nconst p = o;\nconst q = p;\nconst rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);"),
    ).toBe(true);
  });
});

describe('member changes with writes and escapes under one key (#438)', () => {
  const REL = "const rel = path.relative(o.c, full);\nif (rel.startsWith('..') || path.isAbsolute(rel)) return;\nsink(full);";

  it('finds a write that follows, in source, an escape longer than the read path', () => {
    expect(contained(`const o = { c: BASE };\nmutate(o.c.d);\no.c = '/';\n${REL}`)).toBe(false);
  });

  it('finds a write that follows several escapes of every length', () => {
    expect(contained(`const o = { c: BASE };\nmutate(o.c.d.e);\nmutate(o.c.d);\nmutate(o.c);\no.c = '/';\n${REL}`)).toBe(false);
  });

  it('accepts a read that only escapes below it', () => {
    expect(contained(`const o = { c: BASE };\nmutate(o.c.d);\nmutate(o.c.d.e);\n${REL}`)).toBe(true);
  });

  it('refuses a read whose parent object escapes, whatever follows in source', () => {
    expect(contained(`const o = { c: BASE };\nmutate(o.c.d);\nmutate(o);\n${REL}`)).toBe(false);
  });
});
