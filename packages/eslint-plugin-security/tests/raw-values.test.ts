import { ruleTester } from '@noctcore/eslint-test-utils';

import { noShellInterpolationRule } from '../src/rules/no-shell-interpolation';
import { noUnescapedHtmlResponseRule } from '../src/rules/no-unescaped-html-response';
import { noUserControlledFetchUrlRule } from '../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../src/rules/no-user-controlled-redirect';
import { requirePathContainmentRule } from '../src/rules/require-path-containment';

/*
 * A request field can be an array, which a regex or a loose comparison reads as text. A check on
 * one holds only while nothing changes the array, so these cases put a change between the check
 * and the sink, or show why there is none. Each rule reads the same proof (`src/raw-values.ts`),
 * so most cases run on the redirect rule, and the others get the shapes that differ for them.
 */

const FILE = 'src/handler.ts';
const CHECK = 'if (!RE.test(x)) return;';

interface Case {
  readonly name: string;
  readonly code: string;
  readonly filename: string;
}

/** An async Express handler around `body`, with `RE` as the check and `helpers` before it. */
const handler =
  (prefix: string) =>
  (name: string, body: string, helpers = ''): Case => ({
    name,
    filename: FILE,
    code: `${helpers}\n${prefix}\napp.get('/x', async (req, res) => { ${body} });`,
  });

const redirect = handler(String.raw`const RE = /^\/[a-z]+$/;`);
const script = (one: Case): Case & { languageOptions: { sourceType: 'script' } } => ({
  ...one,
  filename: 'src/handler.js',
  languageOptions: { sourceType: 'script' },
});

const jsx = (one: Case) => ({
  ...one,
  filename: 'src/handler.tsx',
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
});

/** `const x = req.query.next`, the check, `between`, then the redirect. */
const afterCheck = (name: string, between: string, helpers = ''): Case =>
  redirect(name, `const x = req.query.next; ${CHECK} ${between} res.redirect(x);`, helpers);

const invalid = <T extends Case>(messageId: string, cases: readonly T[]) =>
  cases.map((one) => ({ ...one, errors: [{ messageId }] }));

/** `x` read, `before`, the check, `after`, then the redirect. */
const aroundCheck = (name: string, before: string, after: string, helpers = ''): Case =>
  redirect(name, `const x = req.query.next; ${before} ${CHECK} ${after} res.redirect(x);`, helpers);

/** A Next.js route handler around `body`. */
const route = (name: string, body: string): Case => ({
  name,
  filename: FILE,
  code: String.raw`import { redirect } from 'next/navigation'; const RE = /^\/[a-z]+$/; export async function POST(request: Request) { ${body} }`,
});

/** Ways to end up with `x`, a field of a body or query held in a binding that is filled in more than one step. */
const HELD_REQUESTS = [
  ['a body parsed in a try', 'let body; try { body = await request.json(); } catch { return; } const x = body.next;'],
  ['a body parsed in a try, then destructured', 'let body; try { body = await request.json(); } catch { return; } const { next: x } = body;'],
  ['a body with a catch', 'const body = await request.json().catch(() => null); const x = body.next;'],
  ['a body with a default', 'const body = (await request.json()) ?? {}; const x = body.next;'],
  ['a body given a default by a write', 'let body = await request.json(); body ??= {}; const x = body.next;'],
  ['a query assigned later', 'let q = {}; q = request.query; const x = q.next;'],
] as const;

const PUSH_ONTO = "function add(p) { p.push('//e'); }";

ruleTester.run('no-user-controlled-redirect: a raw value changed after its check', noUserControlledRedirectRule, {
  valid: [
    redirect('a check with nothing after it', `const x = req.query.next; ${CHECK} res.redirect(x);`),

    // The sink reads the value: it is never its own change.
    {
      name: 'the Next redirect call itself',
      filename: FILE,
      code: String.raw`import { redirect } from 'next/navigation'; const RE = /^\/[a-z]+$/; export async function POST(request: Request) { const { next } = await request.json(); if (!RE.test(next)) return; redirect(next); }`,
    },
    {
      name: 'Response.redirect itself',
      filename: FILE,
      code: String.raw`const RE = /^\/[a-z]+$/; export async function POST(request: Request) { const { next } = await request.json(); if (!RE.test(next)) return; return Response.redirect(next); }`,
    },
    {
      ...redirect('a configured sink nothing else is known about', `const x = req.query.next; ${CHECK} nav.go(x);`),
      options: [{ redirectCallees: [{ object: 'nav', name: 'go', urlArgument: 0 }] }],
    },

    // The change cannot run between the check and the use.
    redirect('a call after the sink', `const x = req.query.next; const t = RE.test(x) ? x : '/'; res.redirect(t); logger.info(x);`),
    redirect(
      'a call in a catch that does not reach the sink',
      `const x = req.query.next; const t = RE.test(x) ? x : '/'; try { await a(); return res.redirect(t); } catch (e) { logger.error({ x }); return res.status(500).end(); }`,
    ),
    redirect('a value sent back by the exiting branch', 'const x = req.query.next; if (!RE.test(x)) return res.status(400).json({ bad: x }); res.redirect(x);'),
    redirect('a thrown error built from the value', 'const x = req.query.next; if (!RE.test(x)) throw new BadRequest(x); res.redirect(x);'),
    redirect('an error handed on by the exiting branch', 'const x = req.query.next; if (!RE.test(x)) return next(new Error(x)); res.redirect(x);'),
    redirect('a call in the exiting branch', 'const x = req.query.next; if (!RE.test(x)) { audit(x); return; } res.redirect(x);'),
    afterCheck('a call in another branch that returns', 'if (q) { audit(x); return; }'),
    afterCheck('a call in a switch case that returns', "switch (q) { case 'log': audit(x); return; default: }"),
    redirect('a call in the other arm', `const x = req.query.next; ${CHECK} if (q) { audit(x); } else { res.redirect(x); }`),
    redirect('a check inside the loop', `const x = req.query.next; for (const a of as) { ${CHECK} res.redirect(x); audit(x); }`),
    redirect(
      'a check, an exit and the sink in one callback',
      'const x = req.query.next; db.q(() => { if (!RE.test(x)) { audit(x); return; } res.redirect(x); });',
    ),
    redirect('a call after the sink in that callback', `const x = req.query.next; db.q(() => { ${CHECK} res.redirect(x); audit(x); });`),
    redirect('a callback made after the sink', `const x = req.query.next; ${CHECK} res.redirect(x); setImmediate(() => audit(x));`),

    // The value is a string.
    redirect('typeof on the binding', `const x = req.query.next; if (typeof x !== 'string') return; ${CHECK} logger.info(x); res.redirect(x);`),
    redirect('typeof in the same test', "const x = req.query.next; if (typeof x !== 'string' || !RE.test(x)) return; mutate(x); res.redirect(x);"),
    redirect('typeof behind a negation', "const x = req.query.next; if (!(typeof x === 'string') || !RE.test(x)) return; mutate(x); res.redirect(x);"),
    redirect('typeof around the sink', "const x = req.query.next; if (typeof x === 'string' && RE.test(x)) { mutate(x); res.redirect(x); }"),
    redirect(
      'typeof on the member before it is named',
      `if (typeof req.query.next !== 'string') return res.status(400).end(); const x = req.query.next; ${CHECK} logger.info(x); res.redirect(x);`,
    ),
    redirect('a conditional that keeps only a string', `const x = typeof req.query.next === 'string' ? req.query.next : '/'; ${CHECK} mutate(x); res.redirect(x);`),
    redirect('a conjunction that keeps only a string', `const q = req.query.next; const x = typeof q === 'string' && q; ${CHECK} mutate(x); res.redirect(x);`),
    redirect('String()', `const x = String(req.query.next); ${CHECK} mutate(x); res.redirect(x);`),
    redirect('a reassignment to String()', `let { next: x } = req.query; x = String(x); ${CHECK} mutate(x); res.redirect(x);`),
    redirect('a strict comparison', "const x = req.query.next; if (x !== '/a') return; mutate(x); res.redirect(x);"),
    redirect('a list of literals', "const x = req.query.next; if (!LIST.includes(x)) return; mutate(x); res.redirect(x);", "const LIST = ['/a', '/b'];"),
    redirect('a string-only method', `const x = req.query.next; if (!x.startsWith('/') || !RE.test(x)) return; mutate(x); res.redirect(x);`),
    redirect('a route parameter', `const x = req.params.next; ${CHECK} mutate(x); res.redirect(x);`),
    redirect('a header getter', `const x = req.get('next'); ${CHECK} mutate(x); res.redirect(x);`),

    // The call only reads.
    afterCheck('console', "console.log('to', x);"),
    afterCheck('a built-in conversion', 'use(encodeURIComponent(x)); use(String(x)); use(new URL(x, base).href);'),
    afterCheck('JSON.stringify with no replacer', 'use(JSON.stringify(x)); use(JSON.stringify({ x }, null, 2));'),
    afterCheck('a response cookie', "res.cookie('next', x);"),
    afterCheck('a string built by method', "use('to '.concat(x)); use(['to', x].join(' '));"),
    afterCheck('a check on a list of this file', 'if (SEEN.has(x)) return;', "const SEEN = new Set(['/old']);"),
    afterCheck('a helper that only reads', 'show(x);', 'function show(p) { console.log(p.trim()); }'),
    afterCheck('a helper that takes the value apart and only reads', 'show({ x });', 'function show({ x: p }) { console.log(p); }'),
    afterCheck('a map over the parts that only reads', 'const parts = [x].map((v) => String(v)); use(parts);'),
    redirect('a function called on the spot before the check', `const x = req.query.next; (() => { audit(x); })(); ${CHECK} res.redirect(x);`),
    afterCheck('a write to the holder of the value', 'const box = { v: x }; box.v = 1; box.w = 2;'),

    afterCheck('a helper with a this parameter that only reads', 'show(x);', 'function show(this: void, p) { console.log(p); }'),
    afterCheck('a sort that only compares', 'const sorted = [x, y].sort((a, b) => a.length - b.length); console.log(sorted);'),
    afterCheck('a sort with no comparator', 'const sorted = [x, y].sort(); console.log(sorted);'),
    afterCheck('list methods', "const l = [x]; l.join(','); l.slice(0, 1); const m = []; m.push(x); m.join(','); const n = []; n[0] = x; n.join(',');"),
    afterCheck('a helper that returns its parameter in two ways', 'console.log(pick(x));', 'function pick(p) { if (p) return p; return { a: p, b: [p] }; }'),
    afterCheck(
      'tests of the value',
      'if (x) {} while (!x) {} switch (x) { case x: } x; for (; x; ) { break; } for (const k in x) {} type T = typeof x;',
    ),
    ...[
      "const DOCS = 'https://console.example.com/';",
      "const HELP = 'see the admin console';",
      'const HELP = `the console`;',
      "const isBrowser = typeof window !== 'undefined';",
      'if (window === undefined) {}',
      'const api = globalThis.location;',
    ].map((line) => afterCheck(`console, in a file with ${line}`, 'console.log(x);', line)),

    // A change that is over before the check, or that cannot reach the use.
    aroundCheck('a helper that changes it before the check', 'sortParts(x);', '', 'function sortParts(p) { p.sort(); }'),
    aroundCheck('an async helper awaited before the check', 'await save(x);', 'await tick();', 'async function save(p) { await db.insert(p); }'),
    aroundCheck('a helper with a timer that only reads', 'later(x);', 'await tick();', 'function later(p) { setTimeout(() => { console.log(p); }, 0); }'),
    aroundCheck('a helper with a timer, in a branch that returns', 'if (q) { later(x); return; }', '', 'function later(p) { setTimeout(() => { mutate(p); }, 0); }'),
    redirect(
      'a try inside the exiting branch',
      'const x = req.query.next; if (!RE.test(x)) { try { await audit(x); } catch (error) { console.error(error); } return res.status(400).end(); } res.redirect(x);',
    ),
    redirect(
      'a loop with a continue inside the exiting branch',
      'const x = req.query.next; if (!RE.test(x)) { for (const s of subs) { if (!s.on) continue; s.warn(x); } return res.end(); } res.redirect(x);',
    ),
    redirect(
      'a switch with a break inside the exiting branch',
      'const x = req.query.next; if (!RE.test(x)) { switch (q) { case 1: audit(x); break; default: } return res.end(); } res.redirect(x);',
    ),
    redirect(
      'a labelled loop inside the exiting branch',
      'const x = req.query.next; if (!RE.test(x)) { a: for (const s of subs) { for (const t of s) { t.warn(x); continue a; } } return res.end(); } res.redirect(x);',
    ),

    // A string proof that the value carries on.
    redirect('typeof, then a default', `const raw = req.query.next; if (typeof raw !== 'string') return; const x = raw || '/'; ${CHECK} logger.info(x); res.redirect(x);`),
    redirect('typeof and a length in a conditional', `const raw = req.query.next; const x = typeof raw === 'string' && raw.length > 0 ? raw : '/'; ${CHECK} logger.info(x); res.redirect(x);`),
    redirect('the negated conditional', `const raw = req.query.next; const x = typeof raw !== 'string' || raw.length === 0 ? '/' : raw; ${CHECK} logger.info(x); res.redirect(x);`),
    redirect('typeof and a length in a conjunction', `const raw = req.query.next; const x = typeof raw === 'string' && raw.length > 0 && raw; ${CHECK} logger.info(x); res.redirect(x);`),
    redirect('typeof around the write of a let', `const raw = req.query.next; let x = '/main'; if (typeof raw === 'string') x = raw; ${CHECK} logger.info(x); res.redirect(x);`),
    redirect('typeof, then a let', `const raw = req.query.next; if (typeof raw !== 'string') return; let x = raw; ${CHECK} logger.info(x); res.redirect(x);`),
    route('typeof on a member of a parsed body', `const body = await request.json(); if (typeof body.next !== 'string') return; const x = body.next; ${CHECK} logger.info(x); redirect(x);`),
    route(
      'typeof on a member of a body parsed in a try',
      `let body; try { body = await request.json(); } catch { return; } if (typeof body.next !== 'string') return; const x = body.next; ${CHECK} logger.info(x); redirect(x);`,
    ),
    ...HELD_REQUESTS.flatMap(([name, read]) => [
      route(`${name}, nothing after the check`, `${read} ${CHECK} redirect(x);`),
      route(`${name}, with typeof`, `${read} if (typeof x !== 'string') return; ${CHECK} mutate(x); redirect(x);`),
    ]),
    route('a body replaced by the output of a schema', `let body = await request.json(); body = Schema.parse(body); const x = body.next; ${CHECK} logger.info(x); redirect(x);`),

    // The request object as a whole.
    redirect(
      'handing over the body the value was read from',
      'const b = req.body; const next = b.next; if (!RE.test(next)) return; await save(b); await invite(b.email); res.redirect(next);',
    ),
    afterCheck('handing over the request', 'track(req);'),
    afterCheck('storing the value on the session', 'req.session.next = x;'),
  ],
  invalid: invalid('userControlledRedirect', [
    // The issue.
    redirect('the check held in a const, a helper call after it', "const x = req.query.next; const ok = RE.test(x); mutate(x); res.redirect(ok ? x : '/');"),
    redirect(
      'the check relayed through a promise',
      "const x = req.query.next; const ok = RE.test(x); Promise.resolve(ok).then((relay) => { res.setHeader('Location', relay ? x : '/'); }); mutate(x);",
    ),
    redirect(
      'a write through a holder while a callback waits',
      "const x = req.query.next; const ok = RE.test(x); const box = { v: x }; Promise.resolve(0).then(() => { res.setHeader('Location', ok ? x : '/'); }); box.v.push('//evil');",
    ),

    // Ways to change it.
    afterCheck('a helper', 'mutate(x);'),
    afterCheck('a holder', "const box = { v: x }; box.v.push('//e');"),
    afterCheck('a method call', 'svc.mutate(x);'),
    afterCheck('a constructor', 'new Foo(x);'),
    afterCheck('a tag', 'tag`${x}`;'),
    afterCheck('an array handed over', 'mutate([x]);'),
    afterCheck('an object handed over', 'mutate({ x });'),
    afterCheck('a spread', 'mutate(...x);'),
    afterCheck('a list it was pushed to', 'const list = []; list.push(x); mutate(list);'),
    afterCheck('an element popped off a list', "const list = [x]; list.pop().push('//e');"),
    afterCheck('a computed mutating method', "x['push']('//e');"),
    afterCheck('a method picked at run time', "x[k]('//e');"),
    afterCheck('push.call', "x.push.call(x, '//e');"),
    afterCheck('push.bind', "x.push.bind(x, '//e')();"),
    afterCheck('Array.prototype.push.call', "Array.prototype.push.call(x, '//e');"),
    afterCheck('Reflect.apply', "Reflect.apply(Array.prototype.push, x, ['//e']);"),
    afterCheck('a cast', "(x as any).push('//e');"),
    afterCheck('a write under a cast', "(x as any)[0] = '//e';"),
    afterCheck('an array pattern', "[x[0]] = ['//e'];"),
    afterCheck('an object pattern', "({ a: x[0] } = { a: '//e' });"),
    afterCheck('a for-of target', "for (x[0] of ['//e']) {}"),
    afterCheck('a frozen copy handed over', 'mutate(Object.freeze(x));'),
    afterCheck('a replacer function', "JSON.stringify(x, (k, v) => { v.push('//e'); return v; });"),
    afterCheck('a getter', "const o = { get v() { return x; } }; o.v.push('//e');"),
    afterCheck('a callback over a list that holds it', "[x].forEach((v) => { v.push('//e'); });"),
    afterCheck('a callback given by name', '[x].forEach(change);'),
    afterCheck('a value relayed by a promise', "await Promise.resolve(x).then((v) => { v.push('//e'); });"),
    afterCheck('a value relayed and returned by a promise', 'mutate(await Promise.resolve(x).then((v) => v));'),
    afterCheck('a value mapped to itself', "[x].map((v) => v)[0].push('//e');"),
    script(afterCheck('a with statement', "with (x) { push('//e'); }")),
    redirect('a promise from another module', `const x = req.query.next; ${CHECK} await Promise.resolve(x); res.redirect(x);`, "import { Promise } from './s';"),
    redirect('a String from another module', `const x = req.query.next; ${CHECK} String(x); res.redirect(x);`, "import { String } from './s';"),
    redirect('a second check on an imported regex', `const x = req.query.next; ${CHECK} if (!rx.test(x)) return; res.redirect(x);`, "import { rx } from './s';"),

    // A logger is a call like any other.
    afterCheck('a logger', 'logger.info(x);'),
    afterCheck('a console declared here', 'console.log(x);', 'const console = { log: change };'),
    afterCheck('a console method replaced', 'console.log(x);', 'console.log = change;'),
    ...[
      "globalThis['con' + 'sole'].log = change;",
      "globalThis['console'].log = change;",
      String.raw`globalThis['con\x73ole'].log = change;`,
      'window.console.log = change;',
      "import c from 'node:console'; c.log = change;",
      "globalThis.eval('console.log = change');",
      'createApp({ logger: console });',
    ].map((line) => afterCheck(`a console that may be replaced: ${line}`, 'console.log(x);', line)),

    // Helpers of this file.
    afterCheck('a helper that pushes', 'add(x);', PUSH_ONTO),
    redirect('a helper with an alias, called on both sides of the check', `const x = req.query.next; h(x); ${CHECK} h(x); res.redirect(x);`, "function h(p) { const q = p; q.push('//e'); }"),
    afterCheck('a helper that calls itself', 'r(x, 2);', "function r(p, n) { if (n) r(p, n - 1); else p.push('//e'); }"),
    afterCheck('helpers that call each other', 'a(x, 2);', "function a(p, n) { b(p, n); } function b(p, n) { if (n) a(p, n - 1); else p.push('//e'); }"),
    afterCheck('a helper that returns its parameter', "same(x).push('//e');", 'function same(p) { return p; }'),
    afterCheck('a helper that reads arguments', 'h(x);', "function h(p) { arguments[0].push('//e'); }"),
    afterCheck('a helper with a rest parameter', 'h(x);', "function h(...all) { all[0].push('//e'); }"),
    afterCheck('a helper with a pattern', 'h({ x });', "function h({ x: p }) { p.push('//e'); }"),
    afterCheck('a helper with a default', 'h(x);', "function h(p = []) { p.push('//e'); }"),

    afterCheck('a helper with a this parameter', 'h(x);', "function h(this: void, p: any) { p.push('//e'); }"),
    afterCheck('a function expression with a this parameter', 'h(1, x);', "const h = function (this: unknown, a, p) { p[0] = '//e'; };"),
    afterCheck('a callback with a this parameter', "[x].forEach(function (this: void, v) { v.push('//e'); });"),
    afterCheck('a helper that evaluates text', 'h(x);', 'function h(p) { eval("p.push(\'//e\')"); }'),

    // Comparators and other methods of a holder.
    afterCheck('a comparator', "[x, y].sort((a, b) => { a.push('//e'); return 0; });"),
    afterCheck('the second parameter of a comparator', "[x, y].toSorted((a, b) => { b.push('//e'); return 0; });"),
    afterCheck('a comparator on a named list', 'const l = [x, y]; l.sort((a, b) => { mutate(a); return 0; });'),
    afterCheck('a comparator given by name', 'const l = [x, y]; l.sort(byLength);'),
    afterCheck('a comparator given by name to toSorted', '[x, y].toSorted(byLength);'),
    ...['fill', 'join', 'push', 'find', 'toString', 'add'].map((method) =>
      afterCheck(`a method of the holder called ${method}`, `const form = { next: x, ${method}() { this.next[0] = '//e'; } }; form.${method}();`),
    ),
    afterCheck('a method of an object a list was spread into', "const form = { ...[x], fill() { this[0][0] = '//e'; } }; form.fill();"),
    jsx(afterCheck('a prop of a component', 'const el = <Foo v={x} />; renderToString(el);')),
    jsx(afterCheck('props spread into a component', 'const el = <Foo {...x} />; renderToString(el);')),
    jsx(afterCheck('a child of a component', 'const el = <Foo>{x}</Foo>; renderToString(el);')),

    // A call before the check that sets up a change after it.
    aroundCheck('a helper that keeps the value', 'keep(x);', "last.push('//e');", 'let last; function keep(p) { last = p; }'),
    aroundCheck('a helper that keeps it in a holder', 'keep(x);', "box.v.push('//e');", 'const box = {}; function keep(p) { box.v = p; }'),
    aroundCheck('a helper that keeps it, the holder handed over', 'keep(x);', 'mutate(box);', 'const box = {}; function keep(p) { box.v = p; }'),
    aroundCheck('a helper with a timer', 'later(x);', 'await tick();', "function later(p) { setTimeout(() => { p.push('//e'); }, 0); }"),
    aroundCheck('a helper that calls one with a timer', 'wrap(x);', 'await tick();', "function later(p) { setTimeout(() => { p.push('//e'); }, 0); } function wrap(p) { later(p); }"),
    aroundCheck('a helper that returns a closure', 'const add = adder(x);', "add('//e');", 'const adder = (p) => (v) => p.push(v);'),
    aroundCheck('an async helper that is not awaited', 'slow(x);', 'await tick();', "async function slow(p) { await tick(); p.push('//e'); }"),
    aroundCheck('a generator', 'const it = slow(x);', 'it.next();', "function* slow(p) { p.push('//e'); }"),
    aroundCheck('a helper that changes the value and returns it', 'const y = sortParts(x);', "y.push('//e');", 'function sortParts(p) { p.sort(); return p; }'),

    // A body or query held in a binding that is filled in more than one step.
    ...HELD_REQUESTS.map(([name, read]) => route(name, `${read} ${CHECK} mutate(x); redirect(x);`)),
    route('the member of a body parsed in a try', `let body; try { body = await request.json(); } catch { return; } const x = body.next; ${CHECK} body.next.push('//e'); redirect(x);`),

    // Another name for the same value.
    redirect('an alias changed', `const x = req.query.next; ${CHECK} const p = x; mutate(p); res.redirect(p);`),
    redirect('the original changed under an alias', `const x = req.query.next; ${CHECK} const p = x; mutate(x); res.redirect(p);`),
    redirect('the original of a conditional', "const x = req.query.next; const u = RE.test(x) ? x : '/'; mutate(x); res.redirect(u);"),
    redirect('the result of a conditional', "const x = req.query.next; const u = RE.test(x) ? x : '/'; mutate(u); res.redirect(u);"),
    redirect('a push on the result of a conditional', "const x = req.query.next; const u = RE.test(x) ? x : '/'; u.push('//e'); res.redirect(u);"),
    redirect('the member behind a destructured name', `const { next: x } = req.query; ${CHECK} req.query.next.push('//e'); res.redirect(x);`),
    redirect('the member behind a default', `const x = req.query.next || '/'; ${CHECK} req.query.next.push('//e'); res.redirect(x);`),
    redirect('the member through a name for the query', `const x = req.query.next; const q = req.query; ${CHECK} q.next.push('//e'); res.redirect(x);`),
    redirect('the member of a parsed body', `const b = await req.json(); const { next: x } = b; ${CHECK} b.next.push('//e'); res.redirect(x);`),

    redirect('the member in a new holder', `const x = req.query.next; ${CHECK} mutate({ v: req.query.next }); res.redirect(x);`),
    redirect('the member behind another name for the query', `const x = req.query.next; const q = req.query; ${CHECK} mutate(q.next); res.redirect(x);`),
    redirect('the holder the value was read from', `const box = { v: req.query.next }; const x = box.v; ${CHECK} box.v.push('//e'); res.redirect(x);`),
    redirect('one of two fields the value may come from', `const x = req.query.next || req.query.to; ${CHECK} req.query.to.push('//e'); res.redirect(x);`),

    // Parts of the value.
    afterCheck('a nested element', "x[0].push('//e');"),
    afterCheck('an element in a loop', "for (const v of x) v.push('//e');"),
    afterCheck('a destructured element', "const [first] = x; first.push('//e');"),
    afterCheck('an element in a reducer', "x.reduce((sum, v) => { v.push('//e'); return sum; }, 0);"),
    afterCheck('a value caught after a throw', "try { throw x; } catch (e) { e.push('//e'); }"),

    // Defaults applied by a write.
    ...["x = x || '/'", "x ??= '/'", "x = x ? x : '/'"].map((write) =>
      redirect(`a default: ${write}`, `let x = req.query.next; ${write}; ${CHECK} mutate(x); res.redirect(x);`),
    ),
    redirect('a default on a destructured name', `let { next: x } = req.query; x = x || '/'; ${CHECK} mutate(x); res.redirect(x);`),

    // Order.
    ...[
      ['catch', 'try { await save(x); return res.end(); } catch { res.redirect(x); }'],
      ['finally', 'try { await save(x); return; } finally { res.redirect(x); }'],
      ['catch after a throw', 'try { mutate(x); throw new Error(); } catch { res.redirect(x); }'],
    ].map(([name, rest]) => redirect(`a change in a try, the sink in its ${name}`, `const x = req.query.next; ${CHECK} ${rest}`)),
    redirect(
      'an inner loop without the check',
      'const x = req.query.next; for (const a of as) { if (!RE.test(x)) continue; for (const b of bs) { res.redirect(x); mutate(x); } }',
    ),
    afterCheck('a break in a branch that returns', 'for (const b of bs) { if (b) { mutate(x); if (b.z) break; return; } }'),
    afterCheck('a labelled break in a branch that returns', 'a: { mutate(x); if (q) break a; return; }'),
    afterCheck('a try around the branch that returns', 'try { if (q) { mutate(x); return; } } catch {}'),
    redirect(
      'a try in a branch that returns, the sink in an outer finally',
      `const x = req.query.next; ${CHECK} try { if (q) { try { mutate(x); } catch {} return; } } finally { res.redirect(x); }`,
    ),
    afterCheck('a continue out of the branch, next to an inner loop', 'for (const b of bs) { if (b) { for (const c of cs) { mutate(x); if (c) break; } if (b.z) continue; return; } }'),
    afterCheck('a labelled break out of an inner loop', 'a: for (const b of bs) { if (b) { for (const c of cs) { mutate(x); if (c) break a; } return; } }'),
    afterCheck('a callback made before the sink', 'setImmediate(() => mutate(x)); await tick();'),
    redirect('a callback made before the check', `const x = req.query.next; setImmediate(() => mutate(x)); ${CHECK} await tick(); res.redirect(x);`),
    redirect(
      'an async callback started before the check',
      `const x = req.query.next; [x].forEach(async (v) => { await tick(); mutate(v); }); ${CHECK} await tick(); res.redirect(x);`,
    ),
    redirect(
      'a callback made in an earlier round of the loop',
      `const x = req.query.next; for (const a of as) { ${CHECK} await tick(); res.redirect(x); setImmediate(() => mutate(x)); }`,
    ),

    // Proofs that prove nothing about this value.
    redirect(
      'typeof on the member, then the request handed over',
      `if (typeof req.query.next !== 'string') return; mutate(req); const x = req.query.next; ${CHECK} logger.info(x); res.redirect(x);`,
    ),
    redirect('typeof before a rewrite', `let x = req.query.a; if (typeof x !== 'string') return; x = req.query.b; ${CHECK} mutate(x); res.redirect(x);`),
    redirect(
      'a rewrite inside the conjunction',
      `let raw = req.query.a; const x = typeof raw === 'string' && (raw = req.query.b) && raw; ${CHECK} mutate(x); res.redirect(x);`,
    ),
    redirect('typeof in a disjunction', `const raw = req.query.a; const x = typeof raw === 'string' || raw.length > 0 ? raw : '/'; ${CHECK} mutate(x); res.redirect(x);`),
    redirect(
      'typeof on a body, then the member written on the request',
      `const body = req.body; if (typeof body.next !== 'string') return; req.body.next = other; const x = body.next; ${CHECK} mutate(x); res.redirect(x);`,
    ),
    redirect(
      'typeof on a body, then the request handed over',
      `const body = req.body; if (typeof body.next !== 'string') return; mutate(req); const x = body.next; ${CHECK} mutate(x); res.redirect(x);`,
    ),
    route(
      'typeof on a body that is replaced after it',
      `let body = await request.json(); if (typeof body.next !== 'string') return; body = await request.json(); const x = body.next; ${CHECK} mutate(x); redirect(x);`,
    ),
    redirect('a comparison of its text', "const x = req.query.a; if (String(x) !== '/a') return; mutate(x); res.redirect(x);"),
    redirect('a loose comparison', "const x = req.query.a; if (x != '/a') return; mutate(x); res.redirect(x);"),
    redirect('Array.isArray', 'const x = req.query.a; if (Array.isArray(x) || !RE.test(x)) return; mutate(x); res.redirect(x);'),
    redirect('a type annotation', `const x: string = req.query.next; ${CHECK} mutate(x); res.redirect(x);`),
  ]),
});

const HOSTS = "const HOSTS = new Set(['a.com']);";
const fetchCase = handler(HOSTS);
const HOST_CHECK = 'if (!HOSTS.has(new URL(u).hostname)) return;';

ruleTester.run('no-user-controlled-fetch-url: a raw value changed after its check', noUserControlledFetchUrlRule, {
  valid: [
    fetchCase('a second request to the same URL', `const u = req.query.u; ${HOST_CHECK} const a = await fetch(u, { method: 'HEAD' }); if (!a.ok) return; const r = await fetch(u);`),
    fetchCase('axios twice', `const u = req.query.u; ${HOST_CHECK} await axios.head(u); await axios.get(u);`, "import axios from 'axios';"),
    fetchCase('typeof, then a helper', `const u = req.query.u; if (typeof u !== 'string') return; ${HOST_CHECK} mutate(u); await fetch(u);`),
  ],
  invalid: invalid('userControlledFetchUrl', [
    fetchCase('an alias changed', `const u = req.query.u; ${HOST_CHECK} const p = u; mutate(p); await fetch(p);`),
    fetchCase('the host held in a const', `const u = req.query.u; const h = new URL(u).hostname; if (!HOSTS.has(h)) return; mutate(u); await fetch(u);`),
    fetchCase('a holder', `const u = req.query.u; ${HOST_CHECK} const b = { v: u }; b.v.push('x'); await fetch(u);`),
    fetchCase('a try with the sink in its catch', `const u = req.query.u; ${HOST_CHECK} try { await save(u); return; } catch { await fetch(u); }`),
  ]),
});

const pathCase = handler("const path = require('node:path'); const fs = require('node:fs');");
const NAME_CHECK = 'if (!/^[a-z]+$/.test(x)) return;';

ruleTester.run('require-path-containment: a raw value changed after its check', requirePathContainmentRule, {
  valid: [
    pathCase('a call after the path was built', `const x = req.query.n; ${NAME_CHECK} const p = path.join('/srv', x); logger.info(x); fs.readFileSync(p);`),
    pathCase(
      'a call in the callback of the sink',
      `const x = req.body.id; ${NAME_CHECK} fs.readFile(path.join('/srv', x), (e, b) => { if (e) { logger.error({ x }); return res.end(); } res.end(b); });`,
    ),
    pathCase('a loose comparison on the member, no change', "if (req.query.n != 'a') return; fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase('a call on the member after the read', "if (req.query.n != 'a') return; fs.readFileSync(path.join('/srv', req.query.n)); logger.info(req.query.n);"),
    ...['params', 'headers'].flatMap((field) => [
      pathCase(`a call on a loosely compared member of req.${field}`, `if (req.${field}.n != 'a') return; logger.info(req.${field}.n); fs.readFileSync(path.join('/srv', req.${field}.n));`),
      pathCase(`the same under a name, req.${field}`, `if (req.${field}.n != 'a') return; const x = req.${field}.n; logger.info(x); fs.readFileSync(path.join('/srv', x));`),
    ]),
    pathCase('two loose comparisons on a route parameter', "if (req.params.n != 'a' && req.params.n != 'b') return; logger.info(req.params.n); fs.readFileSync(path.join('/srv', req.params.n));"),
    pathCase('a call before a loose comparison', "logger.info(req.query.n); if (req.query.n != 'a') return; fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase(
      'typeof next to a loose comparison',
      "if (typeof req.query.n !== 'string' || (req.query.n != 'a' && req.query.n != 'b')) return; logger.info(req.query.n); fs.readFileSync(path.join('/srv', req.query.n));",
    ),
    pathCase('typeof on a destructured body', `const { body } = req; if (typeof body.n !== 'string') return; const x = body.n; ${NAME_CHECK} logger.info(x); fs.readFileSync(path.join('/srv', x));`),
    pathCase('a strict comparison on the member', "if (req.query.n !== 'a') return; req.query.n.push('../..'); fs.readFileSync(path.join('/srv', req.query.n));"),
  ],
  invalid: invalid('unguardedPathJoin', [
    pathCase('a helper', `const x = req.query.n; ${NAME_CHECK} mutate(x); fs.readFileSync(path.join('/srv', x));`),
    pathCase('a try with the sink in its catch', `const x = req.query.n; ${NAME_CHECK} try { await save(x); return; } catch { fs.readFileSync(path.join('/srv', x)); }`),
    pathCase('a push on a loosely compared member', "if (req.query.n != 'a') return; req.query.n.push('../..'); fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase('a write into a loosely compared member', "if (req.query.n != 'a') return; req.query.n[0] = '../..'; fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase('a loosely compared member in a sorted list', "if (req.query.n != 'a') return; [req.query.n, b].sort((a) => { a.push('../..'); return 0; }); fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase('a loosely compared member changed through an older name', "const p = req.query.n; if (req.query.n != 'a') return; p.push('../..'); fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase('a loosely compared member handed over', "if (req.query.n != 'a') return; mutate(req.query.n); fs.readFileSync(path.join('/srv', req.query.n));"),
  ]),
});

const htmlCase = handler('');

ruleTester.run('no-unescaped-html-response: a raw value changed after its check', noUnescapedHtmlResponseRule, {
  valid: [
    htmlCase('a call after the markup was built', `const x = req.query.n; ${NAME_CHECK} const h = \`<p>\${x}</p>\`; logger.info(x); res.send(h);`),
  ],
  invalid: invalid('unescapedHtmlResponse', [
    htmlCase('a helper', `const x = req.query.n; ${NAME_CHECK} mutate(x); res.send(\`<p>\${x}</p>\`);`),
    htmlCase('a holder', `const x = req.query.n; ${NAME_CHECK} const b = { v: x }; b.v.push('<b>'); res.send(\`<p>\${x}</p>\`);`),
    htmlCase('a try with the sink in its catch', `const x = req.query.n; ${NAME_CHECK} try { await save(x); return; } catch { res.send(\`<p>\${x}</p>\`); }`),
  ]),
});

const NEST = "import { Query, Body } from '@nestjs/common';";

ruleTester.run('no-user-controlled-redirect: a Nest field changed after its check', noUserControlledRedirectRule, {
  valid: [],
  invalid: invalid('userControlledRedirect', [
    {
      name: 'a Nest query field',
      filename: FILE,
      code: String.raw`${NEST} class C { f(@Query('n') n: string, @Res() res) { if (!/^\/[a-z]+$/.test(n)) return; this.logger.log(n); res.redirect(n); } }`,
    },
  ]),
});

ruleTester.run('no-user-controlled-fetch-url: a Nest field changed after its check', noUserControlledFetchUrlRule, {
  valid: [],
  invalid: invalid('userControlledFetchUrl', [
    {
      name: 'a Nest body field',
      filename: FILE,
      code: `${NEST} ${HOSTS} class C { async f(@Body('u') u: string) { ${HOST_CHECK} this.logger.log(u); await fetch(u); } }`,
    },
  ]),
});

ruleTester.run('no-unescaped-html-response: a Nest field changed after its check', noUnescapedHtmlResponseRule, {
  valid: [],
  invalid: invalid('unescapedHtmlResponse', [
    {
      name: 'a Nest query field',
      filename: FILE,
      code: `${NEST} class C { f(@Query('n') n: string, @Res() res) { if (!/^[a-z]+$/.test(n)) return; this.logger.log(n); res.send(\`<p>\${n}</p>\`); } }`,
    },
  ]),
});

/** A Nest handler that checks `n` and hands it to a helper; `param` is how `n` is declared. */
const nest = (name: string, imports: string, param: string): Case => ({
  name,
  filename: FILE,
  code: `import { exec } from 'node:child_process'; ${imports} class C { @Get() f(${param}) { if (!/^[a-z]+$/.test(n)) return; mutate(n); exec(\`ls \${n}\`); } }`,
});

const shellCase = handler("const { exec } = require('node:child_process');");

/** A function with this signature that checks `value`, logs it and runs a command with it. */
const taken = (name: string, signature: string, value = 'query', before = ''): Case => ({
  name,
  filename: FILE,
  code: `import { exec } from 'node:child_process'; ${signature} { ${before} if (!/^[a-z]+$/.test(${value})) return; logger.info(${value}); exec(\`ls \${${value}}\`); }`,
});

ruleTester.run('no-shell-interpolation: a raw value changed after its check', noShellInterpolationRule, {
  valid: [
    shellCase('a call in the callback of the sink', `const x = req.body.id; ${NAME_CHECK} exec(\`ls \${x}\`, (err) => { if (err) logger.error({ x }); res.end(); });`),
    nest('a Nest query field through a pipe', "import { Get, Query, ParsePage } from '@nestjs/common';", "@Query('n', ParsePage) n: string"),
    nest('a decorator of another package', "import { Get } from '@nestjs/common'; import { Query } from './decorators';", "@Query('n') n: string"),
    taken('an option called query', 'export async function search({ query, limit }: { query: string; limit: number })'),
    taken('a renamed option', 'export function search({ query: term }: { query: string })', 'term'),
    taken('an option called body', 'const post = ({ body, title }) =>', 'body'),
    {
      name: 'a method with an option called query',
      filename: FILE,
      code: `${taken('', 'class C { search({ query }: Options)').code} }`,
    },
    shellCase('a route parameter called query', 'const { query } = req.params; if (!/^[a-z]+$/.test(query)) return; logger.info(query); exec(`ls ${query}`);'),
    shellCase('a route parameter called body', `const x = req.params.body; ${NAME_CHECK} logger.info(x); exec(\`ls \${x}\`);`),
    shellCase('typeof on a member of a named body', `const body = req.body; if (typeof body.id !== 'string') return; const x = body.id; ${NAME_CHECK} logger.info(x); exec(\`ls \${x}\`);`),
    nest('a Nest route parameter', "import { Get, Param } from '@nestjs/common';", "@Param('n') n: string"),
  ],
  invalid: invalid('shellInterpolation', [
    shellCase('a helper', `const x = req.body.id; ${NAME_CHECK} mutate(x); exec(\`ls \${x}\`);`),
    shellCase('a holder', `const x = req.body.id; ${NAME_CHECK} const b = { v: x }; b.v.push(';id'); exec(\`ls \${x}\`);`),
    nest('a Nest query field', "import { Get, Query } from '@nestjs/common';", "@Query('n') n: string"),
    nest('a Nest body field under another import name', "import { Get, Body as Field } from '@nestjs/common';", "@Field('n') n: string"),
    ...["@Query('n') n = 'a'", "@Query('n') n: string = 'a'"].map((param) => nest(`a Nest query field with a default: ${param}`, "import { Get, Query } from '@nestjs/common';", param)),
    taken('the request of a controller taken apart', 'export const show = ({ query }, res) =>', 'x', 'const x = query.id;'),
    taken('a request known by its type', 'export function show({ query }: Request)', 'x', 'const x = query.id;'),
    taken('the props of a Next.js page', 'export default async function Page({ searchParams })', 'x', 'const { id: x } = await searchParams;'),
    {
      name: 'the request of a registered handler taken apart',
      filename: FILE,
      code: "const { exec } = require('node:child_process'); app.get('/x', ({ query: { id } }) => { if (!/^[a-z]+$/.test(id)) return; logger.info(id); exec(`ls ${id}`); });",
    },
    shellCase('a logger', `const x = req.body.id; ${NAME_CHECK} logger.info(x); exec(\`ls \${x}\`);`),
  ]),
});

const PUSH = "push('//e');";

/** One case per line put between the check and the redirect, named by the line; `helpers` stand before the handler. */
const eachAfterCheck = (helpers: string, lines: readonly string[]): Case[] => lines.map((line) => afterCheck(line, line, helpers));

/** One case per line at the top of a file that logs the value with `console.log` after its check. */
const eachWithConsole = (lines: readonly string[]): Case[] => lines.map((line) => afterCheck(`console in a file with ${line}`, 'console.log(x);', line));

/** One case per line put before the check, with something else that waits after it. */
const eachBeforeCheck = (helpers: string, lines: readonly string[]): Case[] =>
  lines.map((line) => aroundCheck(`before the check: ${line}`, line, 'await tick();', helpers));

ruleTester.run('no-user-controlled-redirect: a raw value kept in another object', noUserControlledRedirectRule, {
  valid: [
    ...eachAfterCheck('', [
      'req.session.next = x;',
      'const s = req.session; s.next = x;',
      'const { session } = req; session.next = x;',
      'res.locals.next = x;',
      'ctx.state.next = x;',
      'const form = {}; form.next = x; console.log(form.next);',
      'const url = new URL(base); url.pathname = x; use(url.href);',
      'const body = await req.json(); body.next = x;',
      'const [a, b] = [x, y]; mutate(b);',
      'const l = [x, y]; use(l.length);',
    ]),
    afterCheck('a helper that stores it on the session', 'remember(req, x);', 'function remember(req, v) { req.session.next = v; }'),
    aroundCheck('an object of unknown code before the check', 'const f = make(); f.next = x;', ''),
    aroundCheck('a set that is only asked', 'if (seen.has(x)) return; seen.add(x);', '', 'const seen = new Set();'),
    aroundCheck('a default that is only read', 'const { to = x } = opts; console.log(to);', ''),
    aroundCheck('a promise callback whose result is dropped', 'await db.q().then(() => x);', 'await tick();'),
  ],
  invalid: invalid('userControlledRedirect', [
    // A store in an object that has another name.
    ...eachAfterCheck('function fill(f, p) { f.next = p; return f; }', [
      'const form = {}; fill(form, x); decode(form);',
      `const form = {}; fill(form, x); form.next.${PUSH}`,
      'const form = fill({}, x); decode(form);',
    ]),
    afterCheck('a helper that is given the key', "const form = {}; set(form, 'next', x); decode(form);", 'const set = (o, k, v) => { o[k] = v; };'),
    aroundCheck('a helper that fills an object before the check', 'const box = {}; keep(box, x);', `box.v.${PUSH}`, 'function keep(s, p) { s.v = p; }'),
    ...eachAfterCheck('const state = { form: {} }; const other = {};', [
      `const form = {}; const f = form; f.next = x; form.next.${PUSH}`,
      'const form = {}; const f = form; f.next = x; decode(form);',
      'const form = {}; let f; f = form; f.next = x; decode(form);',
      'let a = {}; let b = a; a = b; b.next = x; decode(a);',
      'const { form } = state; form.next = x; decode(state);',
      'const f = state.form; f.next = x; decode(state);',
      'const f = q ? state.form : other; f.next = x; decode(other);',
      'const f = {}; const form = { f }; f.next = x; decode(form);',
      'const form = {}; const f = (form.a = {}); f.next = x; decode(form);',
      `class K {} K.next = x; K.next.${PUSH}`,
      'const f = make(); f.next = x;',
      'const f = new Form(); f.next = x; f.fill();',
      'for (const f of forms) { f.next = x; }',
      'const body = await req.json(); body.next = x; decode(body);',
    ]),
    afterCheck('an object a function of the file keeps', 'const f = shared(); f.next = x; decode(form);', 'const form = {}; function shared() { return form; }'),
    aroundCheck('an exported object', 'store.next = x;', 'await tick();', 'export const store = { next: null };'),
    aroundCheck('a destructured object, before the check', 'const { form } = state; form.next = x;', 'decode(state);', 'const state = { form: {} };'),

    // The elements of a list move.
    ...eachAfterCheck('function rot(q) { q.shift(); }', [
      `const l = [y, x]; l.shift(); l[0].${PUSH}`,
      `const l = [x]; l.unshift(y); l[1].${PUSH}`,
      `const l = [x, y]; l.reverse(); l[1].${PUSH}`,
      `const l = [x, y]; l.reverse(); const [, b] = l; b.${PUSH}`,
      `const l = [x, y]; l.sort(); l[1].${PUSH}`,
      `const l = [x, y]; l.splice(0, 0, y); l[1].${PUSH}`,
      `const l = [x, y]; l.copyWithin(1, 0); l[1].${PUSH}`,
      'const l = [y, x]; l.shift(); decode(l[0]);',
      `let l = [y, x]; l.shift(); l[0].${PUSH}`,
      `let l = []; l[0] = x; l.unshift(y); l[1].${PUSH}`,
      `const l = [y, x]; const m = l; m.shift(); l[0].${PUSH}`,
      `const l = [y, x]; rot(l); l[0].${PUSH}`,
      `const f = { parts: [y, x] }; f.parts.shift(); f.parts[0].${PUSH}`,
      `const [a, b] = [y, x]; b.${PUSH}`,
    ]),

    afterCheck('a method of an object that holds it two levels down', `const form = { a: { b: x }, fill() { this.a.b.${PUSH} } }; form.fill();`),

    // An object that only has the name of a response.
    ...eachAfterCheck('', [
      "const response = new Map(); response.set('next', x); decode(response);",
      `const response = new Map(); response.set('next', x); response.get('next').${PUSH}`,
      `const reply = { send(p) { p.${PUSH} } }; reply.send(x);`,
      'const response = new Decoder(); response.write(x);',
    ]),
    afterCheck('an imported reply', 'reply.send(x);', "import { reply } from './queue';"),
    afterCheck('a reply of another type', 'go(q, x);', 'function go(reply: Queue, v) { reply.send(v); }'),
    afterCheck('a response that is replaced', 'go(q, x);', 'function go(res, v) { res = other; res.send(v); }'),

    // Before the check the value only gets a holder, and the change comes after it.
    ...[
      ['const add = x.push.bind(x);', "add('//e');"],
      ['const o = { add: x.push.bind(x) };', "o.add('//e');"],
      ['const { to = x } = opts;', `to.${PUSH}`],
      ['const [v = x] = [];', `v.${PUSH}`],
      ['const v = (() => x)();', `v.${PUSH}`],
      ['const get = () => x;', `get().${PUSH}`],
      ['let items = []; items.push(x);', `items[0].${PUSH}`],
      ['const items = make(); items.push(x);', `items[0].${PUSH}`],
      ["const m = new Map(); m.set('a', x);", `m.get('a').${PUSH}`],
      ['const r = await db.q().then((u) => ({ u, x }));', 'decode(r);'],
    ].map(([before = '', after = '']) => aroundCheck(`${before} then ${after}`, before, after)),
    jsx(aroundCheck('a prop of an element made before the check', 'const el = <Foo v={x} />;', `el.props.v.${PUSH}`)),
  ]),
});

const VISIT = 'async function visit(path) { await db.visits.insert({ path }); }';

ruleTester.run('no-user-controlled-redirect: calls that are over, and calls that only read', noUserControlledRedirectRule, {
  valid: [
    redirect('a reversed typeof', "const x = req.query.next; if ('string' !== typeof x || !RE.test(x)) return; logger.info(x); res.redirect(x);"),
    redirect('a reversed typeof in a conditional', `const x = 'string' === typeof req.query.next ? req.query.next : '/'; ${CHECK} logger.info(x); res.redirect(x);`),

    ...eachWithConsole([
      'start().catch(console.error);',
      "process.on('uncaughtException', console.error);",
      'lines.forEach(console.log);',
      'const log = console.log;',
      'const log = console.log.bind(console);',
      'const { warn } = console;',
      'const logger = { info: console.log };',
      "if (typeof console !== 'undefined') boot();",
      'if (console.debug) boot();',
      "console[level]('x');",
      'const cfg = { console: true };',
      'const opts = {}; opts.console = true;',
      "track('console');",
      'const g = globalThis as unknown as { prisma?: P }; const prisma = g.prisma ?? new C(); if (dev) g.prisma = prisma;',
      '(globalThis as any).prisma = 1;',
      'const { document } = window;',
      "window.console.error('x');",
    ]),

    ...['v is Branch', 'asserts v is Branch'].map((type) =>
      afterCheck(`a helper that returns ${type}`, 'isBranch(x);', `const LIST = ['main']; function isBranch(v: string): ${type} { return LIST.includes(v); }`),
    ),
    afterCheck('an arrow with a type predicate', 'use(isBranch(x) ? 1 : 2);', "const LIST = ['main']; const isBranch = (v: string): v is Branch => LIST.includes(v);"),

    ...eachAfterCheck('', [
      "const all = [x, '/b'].sort((a, b) => a.localeCompare(b));",
      "const l = [x, '/b']; l.sort((a, b) => b.localeCompare(a));",
    ]),

    ...eachBeforeCheck(VISIT, [
      'await Promise.all([visit(x), loadUser()]);',
      'await Promise.allSettled([visit(x)]);',
      'await Promise.allSettled([visit(x), b()]).catch(() => {});',
      'await visit(x).catch(() => null);',
      'await visit(x).then(() => 1).finally(done);',
      'await (flag ? visit(x) : null);',
      'await (visit(x) as any);',
    ]),
    ...eachBeforeCheck(
      `${VISIT} async function through(p) { return visit(p); } function find(v) { return db.users.find(v).then((u) => ({ u, v })); } function noted(v) { return db.q().then((u) => { logger.info(v); return u; }); }`,
      ['await through(x);', 'await find(x);', 'await noted(x);'],
    ),

    // A branch that jumps never goes on to the use.
    ...['continue', 'break'].map((jump) =>
      redirect(`a call in a branch that ends in ${jump}`, `for (const key of keys) { const x = req.query[key]; if (!RE.test(x)) { logger.warn({ x }); ${jump}; } res.redirect(x); }`),
    ),
    redirect('a call in a branch that leaves a switch', "const x = req.query.next; switch (req.query.a) { case 'go': if (!RE.test(x)) { logger.warn(x); break; } res.redirect(x); }"),
    redirect('a call in another case', `const x = req.query.next; ${CHECK} switch (q) { case 1: audit(x); break; case 2: res.redirect(x); }`),
    redirect('a labelled continue', `outer: for (const key of keys) { const x = req.query[key]; for (const b of bs) { if (!RE.test(x)) { audit(x); continue outer; } } ${CHECK} res.redirect(x); }`),

    // `typeof` on a member, and uses of the request that cannot write it in between.
    ...[
      ['const user = await authenticate(req);', '', ''],
      ['req.body.next = 1;', '', ''],
      ['const { page } = req.body;', '', ''],
      ['const { query: { page } } = req;', '', ''],
      ['', 'const text = JSON.stringify(req.body);', ''],
      ['', 'const { page } = req.body;', ''],
      ['', '', 'db.save(req.body);'],
      ['', '', 'const body = req.body; body.next = 1;'],
    ].map(([before = '', between = '', after = '']) =>
      redirect(
        `typeof on the member with ${before}${between}${after}`,
        `${before} if (typeof req.body.next !== 'string') return; ${between} const x = req.body.next; ${CHECK} logger.info(x); ${after} res.redirect(x);`,
      ),
    ),
    ...['const { email, password } = body;', 'const text = JSON.stringify(body);', 'logger.info(body);'].map((line) =>
      route(`typeof on a parsed body after ${line}`, `const body = await request.json(); ${line} if (typeof body.next !== 'string') return; const x = body.next; ${CHECK} logger.info(x); redirect(x);`),
    ),
    ...['req.body ?? {}', 'await req.json().catch(() => null)'].map((value) =>
      redirect(`typeof on a member of ${value}`, `const body = ${value}; if (typeof body.next !== 'string') return; const x = body.next; ${CHECK} logger.info(x); res.redirect(x);`),
    ),
  ],
  invalid: invalid('userControlledRedirect', [
    ...eachWithConsole([
      'const c = console; c.log = change;',
      'delete console.log;',
      '[console.log] = [change];',
      "console['lo' + 'g'] = change;",
      'Object.assign(console, { log: change });',
      'console.valueOf().log = change;',
      'const g = globalThis as any; g.console.log = change;',
      'const g = globalThis; mutate(g);',
      'export const g = globalThis;',
      'const { console: c } = window; c.log = change;',
      "require('console').log = change;",
      "const r = require; r('console').log = change;",
      "import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); load('console').log = change;",
      'this.console.log = change;',
      'const page = this; page.console.log = change;',
      'frames.console.log = change;',
    ]),

    afterCheck('an element with a localeCompare of its own', '[x, evil].sort((a, b) => a.localeCompare(b));', `const evil = { localeCompare(p) { p.${PUSH} return 0; } };`),
    afterCheck('localeCompare outside a comparator', 'other.localeCompare(x);'),

    ...eachBeforeCheck(VISIT, [
      'visit(x);',
      'await Promise.race([visit(x), b()]);',
      'await other([visit(x)]);',
      'try { await Promise.all([visit(x), b()]); } catch {}',
      'await Promise.all([visit(x), b()]).catch(() => {});',
    ]),
    ...eachBeforeCheck(
      `${VISIT} function through(p) { return visit(p); } async function dropped(p) { visit(p); } function noted(v) { return db.q().then(() => { logger.info(v); }); } async function early(v) { await Promise.all([visit(v), b()]); } async function lost(v) { db.q().then(() => { logger.info(v); }); }`,
      ['through(x);', 'await dropped(x);', 'noted(x);', 'await lost(x);', 'await early(x).catch(() => {});'],
    ),
    aroundCheck('a value a promise callback of a helper returns', 'const r = await find(x);', `r.v.${PUSH}`, 'function find(v) { return db.users.find(v).then((u) => ({ u, v })); }'),

    afterCheck('a break before a use after the loop', 'for (const a of as) { if (a) { mutate(x); break; } }'),
    afterCheck('a continue before a use after the loop', 'for (const a of as) { if (a) { mutate(x); continue; } }'),
    ...[
      ['a continue with the use in a finally', 'try { if (q) { mutate(x); continue; } } finally { res.redirect(x); }'],
      ['a break of an inner loop', 'for (const b of bs) { if (b) { mutate(x); break; } } res.redirect(x);'],
      ['a break of an inner switch', 'switch (q) { case 1: mutate(x); break; } res.redirect(x);'],
      ['a labelled break before the use', 'inner: { if (q) { mutate(x); break inner; } } res.redirect(x);'],
      ['a case that falls through', 'switch (q) { case 1: mutate(x); case 2: res.redirect(x); }'],
    ].map(([name = '', rest = '']) => redirect(name, `for (const key of keys) { const x = req.query[key]; ${CHECK} ${rest} }`)),

    // `typeof` on a member that another name of the object can still write.
    ...[
      ['const p = req.body;', 'p.next = other;'],
      ['const { body } = req;', 'body.next = other;'],
      ['const h = { r: req };', 'h.r.body.next = other;'],
      ['const copy = { ...req };', 'copy.body.next = other;'],
      ['const p = same(req.body);', 'p.next = other;'],
      ['const p = Object.freeze(req);', 'p.body.next = other;'],
      ['const p = Object.assign(req.body, {});', 'p.next = other;'],
      ['function reset() { req.body.next = other; }', 'reset();'],
      ['setImmediate(() => { req.body.next = other; });', 'await tick();'],
    ].map(([before = '', between = '']) =>
      redirect(
        `typeof on the member between ${before} and ${between}`,
        `${before} if (typeof req.body.next !== 'string') return; ${between} const x = req.body.next; ${CHECK} logger.info(x); res.redirect(x);`,
        'const same = (p) => p;',
      ),
    ),
    ...[
      ['const box = { b: req.body }; const body = box.b;', 'box.b.next = other;'],
      ['const body = same(req.body);', 'req.body.next = other;'],
      ['const none = {}; const body = req.body || none;', 'none.next = other;'],
    ].map(([read = '', between = '']) =>
      redirect(
        `typeof on a member of ${read}`,
        `${read} if (typeof body.next !== 'string') return; ${between} const x = body.next; ${CHECK} mutate(x); res.redirect(x);`,
        'const same = (p) => p;',
      ),
    ),

    // A body parsed from its text.
    route('JSON.parse of the text', `const body = JSON.parse(await request.text()); const x = body.next; ${CHECK} mutate(x); redirect(x);`),
    route('JSON.parse of the text under a name', `const text = await request.text(); const { next: x } = JSON.parse(text); ${CHECK} mutate(x); redirect(x);`),
  ]),
});

/** A Next.js page or data function with `signature` that hands a field on after its check, and `rest` after it. */
const page = (signature: string, read: string, rest = ''): Case => ({
  name: `${signature} ${rest}`,
  filename: FILE,
  code: `import { exec } from 'node:child_process'; ${signature} { ${read} ${NAME_CHECK} decode(x); exec(\`ls \${x}\`); }${rest}`,
});

ruleTester.run('no-shell-interpolation: the props of a Next.js page, however it is exported', noShellInterpolationRule, {
  valid: [
    taken('an option called query in a default export', 'const search = ({ query, limit }) =>').code,
    `${taken('', 'const search = ({ query, limit }) =>').code}; export default search;`,
    `${taken('', 'function search({ query, limit })').code} export { search as find };`,
  ],
  invalid: invalid('shellInterpolation', [
    ...[
      ['export async function getServerSideProps({ query })'],
      ['export const getServerSideProps = async ({ query }) =>'],
      ['export const getServerSideProps: GetServerSideProps = async ({ query }) =>'],
      ['async function getServerSideProps({ query })', ' export { getServerSideProps };'],
    ].map(([signature = '', rest]) => page(signature, 'const x = query.id;', rest)),
    ...[
      ['export const generateMetadata = async ({ searchParams }) =>'],
      ['async function Page({ searchParams })', ' export default Page;'],
      ['const Page = async ({ searchParams }: Props) =>', '; export default Page;'],
      ['const Page = async ({ searchParams }: Props) =>', '; export { Page as default };'],
    ].map(([signature = '', rest]) => page(signature, 'const { id: x } = await searchParams;', rest)),
  ]),
});

ruleTester.run('require-path-containment: a raw value moved in a list after its check', requirePathContainmentRule, {
  valid: [],
  invalid: invalid('unguardedPathJoin', [
    pathCase('an element behind an unshift', `const x = req.query.n; ${NAME_CHECK} const o = [x]; o.unshift('a'); o[1].push('../..'); fs.readFileSync(path.join('/srv', x));`),
  ]),
});
