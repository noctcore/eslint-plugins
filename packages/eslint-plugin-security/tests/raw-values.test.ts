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

/** `const x = req.query.next`, the check, `between`, then the redirect. */
const afterCheck = (name: string, between: string, helpers = ''): Case =>
  redirect(name, `const x = req.query.next; ${CHECK} ${between} res.redirect(x);`, helpers);

const invalid = <T extends Case>(messageId: string, cases: readonly T[]) =>
  cases.map((one) => ({ ...one, errors: [{ messageId }] }));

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
    afterCheck('a console reached through the global object', 'console.log(x);', "globalThis['con' + 'sole'].log = change;"),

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
    pathCase('a strict comparison on the member', "if (req.query.n !== 'a') return; req.query.n.push('../..'); fs.readFileSync(path.join('/srv', req.query.n));"),
  ],
  invalid: invalid('unguardedPathJoin', [
    pathCase('a helper', `const x = req.query.n; ${NAME_CHECK} mutate(x); fs.readFileSync(path.join('/srv', x));`),
    pathCase('a try with the sink in its catch', `const x = req.query.n; ${NAME_CHECK} try { await save(x); return; } catch { fs.readFileSync(path.join('/srv', x)); }`),
    pathCase('a push on a loosely compared member', "if (req.query.n != 'a') return; req.query.n.push('../..'); fs.readFileSync(path.join('/srv', req.query.n));"),
    pathCase('a write into a loosely compared member', "if (req.query.n != 'a') return; req.query.n[0] = '../..'; fs.readFileSync(path.join('/srv', req.query.n));"),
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

/** A Nest handler that checks `n` and hands it to a helper; `param` is how `n` is declared. */
const nest = (name: string, imports: string, param: string): Case => ({
  name,
  filename: FILE,
  code: `import { exec } from 'node:child_process'; ${imports} class C { @Get() f(${param}) { if (!/^[a-z]+$/.test(n)) return; mutate(n); exec(\`ls \${n}\`); } }`,
});

const shellCase = handler("const { exec } = require('node:child_process');");

ruleTester.run('no-shell-interpolation: a raw value changed after its check', noShellInterpolationRule, {
  valid: [
    shellCase('a call in the callback of the sink', `const x = req.body.id; ${NAME_CHECK} exec(\`ls \${x}\`, (err) => { if (err) logger.error({ x }); res.end(); });`),
    nest('a Nest query field through a pipe', "import { Get, Query, ParsePage } from '@nestjs/common';", "@Query('n', ParsePage) n: string"),
    nest('a decorator of another package', "import { Get } from '@nestjs/common'; import { Query } from './decorators';", "@Query('n') n: string"),
    nest('a Nest route parameter', "import { Get, Param } from '@nestjs/common';", "@Param('n') n: string"),
  ],
  invalid: invalid('shellInterpolation', [
    shellCase('a helper', `const x = req.body.id; ${NAME_CHECK} mutate(x); exec(\`ls \${x}\`);`),
    shellCase('a holder', `const x = req.body.id; ${NAME_CHECK} const b = { v: x }; b.v.push(';id'); exec(\`ls \${x}\`);`),
    nest('a Nest query field', "import { Get, Query } from '@nestjs/common';", "@Query('n') n: string"),
    nest('a Nest body field under another import name', "import { Get, Body as Field } from '@nestjs/common';", "@Field('n') n: string"),
    shellCase('a logger', `const x = req.body.id; ${NAME_CHECK} logger.info(x); exec(\`ls \${x}\`);`),
  ]),
});
