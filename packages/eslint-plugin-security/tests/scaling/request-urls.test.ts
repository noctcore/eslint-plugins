import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import * as parser from '@typescript-eslint/parser';
import { Linter, type SourceCode } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledFetchUrlRule } from '../../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../../src/rules/no-user-controlled-redirect';

/*
 * A URL is judged against the calls of its function and the names the whole file writes. Both are read
 * once however many sinks, calls and names share them. Each sample lints a parsed file, so it times the
 * rule and not the parser.
 */
describe('the URL rules: many functions between requests and URLs', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [
    { files: ['**/*.ts'], languageOptions: { parser } },
    {
      files: ['**/*.js', '**/*.ts'],
      plugins: { s: { rules: { url: noUserControlledFetchUrlRule, redirect: noUserControlledRedirectRule } } },
      rules: { 's/url': 'error', 's/redirect': 'error' },
    },
  ];
  const numbers = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
  const shapes: Record<string, (count: number) => { code: string; reports: number; ts?: boolean }> = {
    'a chain of helpers that hand a parameter on': (count) => ({
      code: `${numbers(count).map((n) => `function f${n}(u) { f${n + 1}(u); }`).join('\n')}
        function f${count}(u) { fetch(u); } app.get('/', (req, res) => f0(req.query.u));`,
      reports: 0,
    }),
    'many calls of one helper': (count) => ({
      code: `function send(u, v) { fetch(u); } ${numbers(count).map((n) => `send(build(${n}), ${n});`).join('\n')}`,
      reports: 0,
    }),
    'a long chain of method calls': (count) => ({
      code: `fetch(builder${'.with(1)'.repeat(count)});`,
      reports: 0,
    }),
    'a long chain of methods that return the instance': (count) => ({
      code: `class B { add(u) { this.u = u; return this; } send() { fetch(this.u); } } new B()${'.add(build(1))'.repeat(count)}.send();`,
      reports: 0,
    }),
    'many functions called as exports': (count) => ({
      code: numbers(count).map((n) => `exports.f${n} = (u) => { fetch(u); }; exports.f${n}(build(${n}));`).join('\n'),
      reports: 0,
    }),
    'one export written and called many times': (count) => ({
      code: `${numbers(count).map((n) => `exports.f = (u) => { fetch(u + ${n}); }; exports.f(build(${n}));`).join('\n')}`,
      reports: 0,
    }),
    'many host writes to one URL': (count) => ({
      code: `const u = new URL(BASE); ${numbers(count).map((n) => `u.host = build(${n});`).join('\n')} fetch(u.href); fetch(u);`,
      reports: 0,
    }),
    'many host fields of a URL written from each other': (count) => ({
      code: `const u0 = new URL(BASE); ${numbers(count).map((n) => `const u${n + 1} = new URL(BASE); u${n + 1}.host = u${n}.host; fetch(u${n + 1}.href);`).join('\n')}`,
      reports: 0,
    }),
    'many handlers that take the request apart': (count) => ({
      code: numbers(count).map((n) => `app.get('/${n}', ({ hostname, log }, res) => { log(hostname); fetch(build(${n})); });`).join('\n'),
      reports: 0,
    }),
    'many writes and reads of one field': (count) => ({
      code: `class C { ${numbers(count).map((n) => `m${n}(x) { this.u = build(x); fetch(this.u); }`).join('\n')} }`,
      reports: 0,
    }),
    'many fields, each written and read': (count) => ({
      code: `class C { ${numbers(count).map((n) => `m${n}(x) { this.o${n}.u = build(x); fetch(this.o${n}.u); }`).join('\n')} }`,
      reports: 0,
    }),
    'many classes with the same method names': (count) => ({
      code: numbers(count).map((n) => `class A${n} { run(u) { fetch(u); } go(x) { this.run(build(x)); } }`).join('\n'),
      reports: 0,
    }),
    'many instances of one class': (count) => ({
      code: `class S { constructor(b) { this.b = b; } run(u) { fetch(u); fetch(this.b); } }
        ${numbers(count).map((n) => `const s${n} = new S(build(${n})); s${n}.run(build(${n}));`).join('\n')}`,
      reports: 0,
    }),
    'many methods that return each other': (count) => ({
      code: `class C { m0(x) { return build(x); } ${numbers(count).map((n) => `m${n + 1}(x) { return this.m${n}(x); }`).join('\n')} run() { ${numbers(count).map((n) => `fetch(this.m${n}(1));`).join('\n')} } }`,
      reports: 0,
    }),
    'many merges into one object': (count) => ({
      code: `class C { run() { ${numbers(count).map((n) => `Object.assign(this, build(${n})); fetch(this.f${n});`).join('\n')} } }`,
      reports: 0,
    }),
    'a function that calls itself for many parts of its parameter': (count) => ({
      code: `function visit(x) { fetch(x.u); ${numbers(count).map((n) => `visit(x.a${n});`).join('\n')} }`,
      reports: 0,
    }),
    'many statuses and Location writes on one response': (count) => ({
      code: `function h(req, res) { ${numbers(count).map((n) => `res.status(201); res.set('Location', u${n});`).join('\n')} res.status(302); }`,
      reports: 0,
    }),
    'many created responses': (count) => ({
      code: `function h(req, res) { ${numbers(count).map(() => `res.status(201); res.set('Location', req.query.u);`).join('\n')} }`,
      reports: count,
    }),
    'many calls that pass request data to one helper': (count) => ({
      code: `function send(u) { fetch(u); } function h(req, res) { ${numbers(count).map((n) => `send(req.query.u${n});`).join('\n')} }`,
      reports: 1,
    }),
    'many requests a service worker sends on': (count) => ({
      code: `self.addEventListener('fetch', (event) => { ${numbers(count).map(() => 'fetch(event.request.clone());').join('\n')} });`,
      reports: 0,
    }),
    'many writes and sinks of one variable': (count) => ({
      code: `async function h(req, res) { let u; ${numbers(count).map((n) => `u = build(${n}); await fetch(u); res.redirect(u);`).join('\n')} }`,
      reports: 0,
    }),
    'many classes with the same method, each called on its own instance': (count) => ({
      code: numbers(count).map((n) => `class A${n} { run(u) { fetch(u); } } const s${n} = make(); s${n}.run(build(${n}));`).join('\n'),
      reports: 0,
    }),
    'many classes that each hold their own service under one name': (count) => ({
      code: numbers(count).map((n) => `class S${n} { load(u: string) { fetch(u); } } class C${n} { constructor(private service: S${n}) {} find(@Param('id') id: string) { this.service.load(\`https://a.example/${n}/\${id}\`); } }`).join('\n'),
      reports: 0,
      ts: true,
    }),
    'many functions of one name, each called in its own scope': (count) => ({
      code: numbers(count).map((n) => `function mount${n}(app) { function send(u) { fetch(u); } app.get('/${n}', (req, res) => send('/a/' + req.query.u)); }`).join('\n'),
      reports: 0,
    }),
    'one address with many choices': (count) => ({
      code: `function h(req, res) { fetch(\`https://a.example${'${req.query.p ? "/" + req.query.p : ""}'.repeat(count)}\`); }`,
      // Past 500 pieces the default takes the whole URL.
      reports: count > 100 ? 1 : 0,
    }),
    'many choices between configured addresses': (count) => ({
      code: `import { A, B } from './config'; ${numbers(count).map((n) => `function h${n}(x) { let u = x ? A : B; if (x) u = x.u; fetch(u); }`).join('\n')}`,
      reports: 0,
    }),
    'four names that are written from each other': (count) => ({
      code: `function h(x) { let a = x, b = x, c = x, d = x; ${'a = b + c + d; b = a + c + d; c = a + b + d; d = a + b + c;'.repeat(count)} fetch(a); }`,
      reports: 0,
    }),
    'many sinks of names that are written from each other': (count) => ({
      code: `function h(x, res) { let a = x, b = x, c = x; ${'a = b + c; b = a + c; c = a + b;'.repeat(20)} ${numbers(count).map(() => 'fetch(a); res.redirect(b);').join('\n')} }`,
      reports: 0,
    }),
    'one template with many values': (count) => ({
      code: `function h(req, res) { const a = req.query.a; fetch(\`${'${a}:'.repeat(count)}\`); fetch(\`https://a.example/${'${a} '.repeat(count)}\`); }`,
      reports: 1,
    }),
    'names with several values, each appended to the one before': (count) => ({
      code: numbers(count).map((n) => `app.get('/${n}', (req, res) => { let e = '.' + req.query.t; ${['de', 'cd', 'bc', 'ab'].map(([to, from]) => `let ${to} = f(); ${`${to} = f(); `.repeat(9)}${to} += ${from};`).join(' ')} fetch(a); });`).join('\n'),
      reports: count,
    }),
    'names that are written from each other': (count) => ({
      code: `function h(x) { let a = x, b = x; ${'a = b + a; b = a + b;'.repeat(count)} fetch(a); }`,
      reports: 0,
    }),
  };

  for (const [name, shape] of Object.entries(shapes)) {
    it(`stays near-linear in ${name}`, () => {
      const parsed = (count: number): { source: SourceCode; reports: number } => {
        const { code, reports, ts } = shape(count);
        expect(linter.verify(code, config as never, ts ? 'a.ts' : 'a.js')).toHaveLength(reports);
        return { source: linter.getSourceCode(), reports };
      };
      expectLinearScaling(parsed(100), parsed(800), ({ source, reports }) => {
        expect(linter.verify(source, config as never)).toHaveLength(reports);
      });
    }, 60_000);
  }
});
