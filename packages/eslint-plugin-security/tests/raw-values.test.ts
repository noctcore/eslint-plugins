import { ruleTester } from '@noctcore/eslint-test-utils';

import { noShellInterpolationRule } from '../src/rules/no-shell-interpolation';
import { noUnescapedHtmlResponseRule } from '../src/rules/no-unescaped-html-response';
import { noUserControlledFetchUrlRule } from '../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../src/rules/no-user-controlled-redirect';
import { requirePathContainmentRule } from '../src/rules/require-path-containment';

/*
 * A raw request value may be an array. Code that receives it after the check
 * can change it, so the check no longer says anything about the value the sink
 * reads (`src/raw-values.ts`).
 */

const LOCAL = String.raw`const LOCAL = /^\/[a-z]+$/; const NAME = /^[a-z]+$/; const HOSTS = ['a.example.com'];`;

/** A handler that binds `x`, checks it as a local path and runs `after` before the redirect. */
const redirect = (after: string, declared = 'const x = req.query.next;', check = 'if (!LOCAL.test(x)) return;') =>
  `${LOCAL} app.get('/', async (req, res) => { ${declared} ${check} ${after} res.redirect(x); });`;

const HOST = 'const host = new URL(x).hostname; if (!HOSTS.includes(host)) return;';
const INLINE_HOST = 'if (!HOSTS.includes(new URL(x).hostname)) return;';
/** Ways to bind `x` to a raw value that already has a name. */
const COPIES = [
  'const first = req.query.next; const x = first;',
  'const { next } = req.query; const x = next as string;',
  'const { next } = req.query; const x = next!;',
];

const error = { messageId: 'userControlledRedirect' } as const;
const reported = (code: string) => ({ code, errors: [error] });

ruleTester.run('no-user-controlled-redirect: a raw value handed on', noUserControlledRedirectRule, {
  valid: [
    redirect(''),
    // The hand-off comes before the check, or in the same test before it.
    redirect('', 'const x = req.query.next; mutate(x);'),
    redirect('', undefined, 'if (!x || !isSafe(x) || !LOCAL.test(x)) return;'),
    // The last check of a test comes after the hand-off.
    redirect('', undefined, String.raw`if (!LOCAL.test(x) || !isSafe(x) || !/^\/[a-z]+$/.test(x)) return;`),
    // A call that only reads.
    redirect('console.log(x); const n = String(x) + encodeURIComponent(x) + JSON.stringify({ x });'),
    redirect('if (NAME.test(x) || NAME.exec(x) || HOSTS.includes(x)) count();'),
    // A string cannot change.
    redirect('logger.info(x);', undefined, `if (typeof x !== 'string' || !LOCAL.test(x)) return;`),
    redirect('logger.info(x);', `const x = req.query.next; if (typeof x !== 'string') return;`),
    redirect('logger.info(x);', undefined, `if (!['/a', '/b'].includes(x)) return;`),
    redirect('logger.info(x);', undefined, `if (x !== '/a' && x !== '/b') return;`),
    redirect('logger.info(x);', undefined, `if ((x as string) !== '/a') return;`),
    redirect('logger.info(x);', undefined, `if (['/a', '/b'].indexOf(x) == -1) return;`),
    redirect('logger.info(x);', undefined, `if (typeof x != 'string' || !LOCAL.test(x)) return;`),
    redirect('logger.info(x);', undefined, `if (!x.startsWith('/') || !LOCAL.test(x)) return;`),
    // Not a raw value.
    redirect('logger.info(x);', 'const x = String(req.query.next);'),
    redirect('logger.info(x);', 'const x = `${req.query.next}`;'),
    redirect('logger.info(x);', `const x = req.query.next || '/';`),
    redirect('logger.info(x);', `const { next: x = '/' } = req.query;`),
    redirect('logger.info(x);', 'const x = req.params.next;'),
    redirect('logger.info(x);', 'const x = req.headers.referer;'),
    redirect('logger.info(x);', 'let x = req.query.next;'),
    // A function of this file is not followed.
    `function helper(v) { v.push('//evil'); } ${redirect('helper(x);')}`,
    // The branch of the call never reaches the redirect.
    redirect('if (blocked) { logger.info(x); return; }'),
    redirect('switch (mode) { case 1: logger.info(x); return; default: }'),
    redirect('try { run(); } catch (e) { logger.info(x); return; }'),
    `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; if (!LOCAL.test(x)) { logger.info(x); } else { res.redirect(x); } });`,
    // The call after the redirect, and the redirect itself.
    `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; if (!LOCAL.test(x)) return; res.redirect(x); logger.info(x); });`,
    `import { redirect } from 'next/navigation'; ${LOCAL} export async function POST(request) { const { next } = await request.json(); if (LOCAL.test(next)) redirect(next); redirect('/'); }`,
    // A write to another entry of the holder, or of the entry itself, leaves the value alone.
    redirect(`box.other.push('//evil'); box.v = '//evil';`, 'const x = req.query.next; const box = { v: x, other: [] };'),
    // A callee named like a member every object has, before the check.
    redirect('', undefined, 'if (!hasOwnProperty.call(ROUTES, x) || !LOCAL.test(x)) return;'),
    // Nested deeper in what the call receives.
    redirect('db.find({ where: { x } });'),
    // A call in a function that holds neither the check nor the redirect is not followed.
    redirect('await db.$transaction(async (tx) => { await tx.log.create({ x }); });'),
    redirect('sinks.forEach((sink) => sink.write(x));'),
    // A copy under another name, checked as text or by its host.
    ...COPIES.flatMap((copy) => [redirect('logger.info(x);', copy), redirect('logger.info(x);', copy, INLINE_HOST)]),
  ],
  invalid: [
    // The three shapes of the issue.
    reported(
      `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; const ok = LOCAL.test(x); mutate(x); res.redirect(ok ? x : '/'); });`,
    ),
    reported(
      `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; const ok = LOCAL.test(x); Promise.resolve(ok).then((relay) => { res.setHeader('Location', relay ? x : '/'); }); mutate(x); });`,
    ),
    reported(
      `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; const ok = LOCAL.test(x); const box = { v: x }; Promise.resolve(0).then(() => { res.setHeader('Location', ok ? x : '/'); }); box.v.push('//evil'); });`,
    ),
    reported(
      `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; const ok = LOCAL.test(x); const box = { v: x }; Promise.resolve(ok).then((relay) => { res.setHeader('Location', relay ? x : '/'); }); box.v.push('//evil'); });`,
    ),
    // In the callback itself, before the use.
    reported(
      `${LOCAL} app.get('/', (req, res) => { const x = req.query.next; const ok = LOCAL.test(x); Promise.resolve(ok).then((relay) => { mutate(x); res.setHeader('Location', relay ? x : '/'); }); });`,
    ),
    // Any call the rule cannot read, an ordinary logger or query included.
    ...[
      'mutate(x);',
      'logger.info(x);',
      'await db.find({ x });',
      'track([x]);',
      'track(...x);',
      'new Tracker(x);',
      'track(x as string);',
      'if (verbose) { logger.info(x); }',
      'Array.from(x);',
      'await globalThis.fetch(x);',
      'globalThis.String(x);',
      'btoa(x);',
    ].map((after) => reported(redirect(after))),
    // A callee named like a member every object has.
    ...['if (!hasOwnProperty.call(ROUTES, x)) return;', 'toString.call(x);', 'constructor.call(x);'].map((after) =>
      reported(redirect(after)),
    ),
    ...[
      'if (!hasOwnProperty.call(ROUTES, x)) return;',
      `if (typeof x !== 'string' || !hasOwnProperty.call(ROUTES, x)) return;`,
    ].map((check) => reported(redirect('', undefined, check))),
    reported(`const { hasOwnProperty } = Object.prototype; ${redirect('', undefined, 'if (!hasOwnProperty.call(ROUTES, x)) return;')}`),
    reported(redirect('', undefined, 'if (!LOCAL.test(x) || !isSafe(x)) return;')),
    reported(redirect('', undefined, 'if (!LOCAL.test(x)) return; if (!isSafe(x)) return;')),
    // Through a holder.
    ...['mutate(box);', 'mutate(box.v);', 'mutate(...[box]);', `box.v[0] = '//evil';`, `Object.assign(box.v, ['//evil']);`].map(
      (after) => reported(redirect(after, 'const x = req.query.next; const box = { v: x };')),
    ),
    reported(redirect(`box[0].push('//evil');`, 'const x = req.query.next; const box = [x];')),
    // Each way to take a value as it is from a request.
    ...[
      'const { next: x } = req.query;',
      'const { query: { next: x } } = req;',
      'const q = req.query; const x = q.next;',
      'const { body } = req; const { next: x } = body;',
      `const x = req.cookies['next'];`,
      'const x = req.query?.next as string;',
      'const x = req.body.user.next!;',
      'const x = (await req.json()).next;',
    ].map((declared) => reported(redirect('mutate(x);', declared))),
    reported(
      `${LOCAL} app.get('/', (r, answer) => { const x = r.query.next; if (!LOCAL.test(x)) return; mutate(x); answer.setHeader('Location', x); });`,
    ),
    // An array passes a loose comparison: `['/a'] == '/a'` is true.
    ...[
      `if (x != '/a' && x != '/b') return;`,
      `if ((x as string) != '/a') return;`,
      `if (x != '/a' || !LOCAL.test(x)) return;`,
    ].map((check) => reported(redirect('mutate(x);', undefined, check))),
    // An earlier redirect, and a branch whose last statement is not itself a return.
    reported(redirect('if (early) { res.redirect(x); }')),
    reported(redirect('if (save) { try { store({ x }); return; } catch { return; } }')),
    // A method of this file is not a function called by its name.
    reported(`const helpers = { audit(v) { console.log(v); } }; ${redirect('helpers.audit(x);')}`),
    // A function with overloads has more than one definition.
    reported(`function audit(v: string): void; function audit(v: unknown): void { console.log(v); } ${redirect('audit(x);')}`),
    // The type test has to sit in the condition.
    reported(redirect('mutate(x);', `const x = req.query.next; const isStr = typeof x === 'string';`, 'if (!isStr || !LOCAL.test(x)) return;')),
    // These prove nothing about the type of the bare value.
    reported(redirect('mutate(x);', undefined, 'if (!x) return; if (!LOCAL.test(x)) return;')),
    reported(redirect('mutate(x);', undefined, `if (typeof x === 'undefined' || !LOCAL.test(x)) return;`)),
    reported(redirect('mutate(x);', undefined, `if (!['/a', '/b'].includes(String(x))) return;`)),
  ],
});

const fetched = (check: string, after: string, declared = 'const x = req.query.url;') =>
  `${LOCAL} app.get('/', async (req, res) => { ${declared} ${check} ${after} await fetch(x); });`;

ruleTester.run('no-user-controlled-fetch-url: a raw value handed on', noUserControlledFetchUrlRule, {
  valid: [
    fetched(HOST, ''),
    fetched(INLINE_HOST, 'console.log(x);'),
    // The global `fetch` turns its argument into text: HEAD then GET, a retry.
    fetched(HOST, `await fetch(x, { method: 'HEAD' });`),
    fetched(INLINE_HOST, 'const first = await fetch(x); if (first.ok) return;'),
    fetched(`if (typeof x !== 'string') return; ${HOST}`, 'logger.info(x);'),
    // A copy under another name.
    ...COPIES.flatMap((copy) => [fetched(HOST, 'logger.info(x);', copy), fetched(INLINE_HOST, 'logger.info(x);', copy)]),
  ],
  invalid: [
    fetched(HOST, 'mutate(x);'),
    fetched(INLINE_HOST, 'mutate(x);'),
    fetched(INLINE_HOST, 'await got(x);'),
    fetched('if (!hasOwnProperty.call(HOSTS, x)) return;', ''),
    // An imported `fetch` is another client.
    `import fetch from 'node-fetch'; ${fetched(INLINE_HOST, `await fetch(x, { method: 'HEAD' });`)}`,
  ].map((code) => ({ code, errors: [{ messageId: 'userControlledFetchUrl' }] })),
});

const ran = (after: string, check = 'if (!NAME.test(x)) return;') =>
  `import { exec } from 'node:child_process'; ${LOCAL} app.get('/', (req, res) => { const x = req.query.dir; ${check} ${after} });`;

ruleTester.run('no-shell-interpolation: a raw value handed on', noShellInterpolationRule, {
  valid: [ran('console.log(x); exec(`ls ${x}`);'), ran('const cmd = `ls ${x}`; logger.info(x); exec(cmd);')],
  invalid: [
    ran('mutate(x); exec(`ls ${x}`);'),
    ran('exec(`ls ${x}`);', 'if (!hasOwnProperty.call(DIRS, x)) return;'),
    ran('mutate(x); exec(`ls ${x}`);', `if (x != 'a' && x != 'b') return;`),
  ].map((code) => ({ code, errors: [{ messageId: 'shellInterpolation' }] })),
});

const read = (after: string) =>
  `import fs from 'node:fs'; import path from 'node:path'; ${LOCAL} app.get('/', (req, res) => { const x = req.query.name; if (!NAME.test(x)) return; ${after} fs.readFileSync(path.join('/srv', x)); });`;

ruleTester.run('require-path-containment: a raw value handed on', requirePathContainmentRule, {
  valid: [
    read(''),
    read(`const other = path.join('/tmp', x);`),
    read(`const other = path.posix.join('/tmp', x) + path.win32.basename(x);`),
    `import p2 from 'node:path/posix'; ${read(`const other = p2.join('/tmp', x);`)}`,
    `import { join } from 'node:path'; ${read(`const other = join('/tmp', x);`)}`,
    `const { join } = require('path'); ${read(`const other = join('/tmp', x);`)}`,
  ],
  invalid: [
    read('mutate(x);'),
    read('if (!hasOwnProperty.call(FILES, x)) return;'),
    // A function of `node:path` counts as a reader only on the import, or on a `const` bound to `require`.
    read(`const { join } = path; const other = join('/tmp', x);`),
    read(`const other = require('path').join('/tmp', x);`),
    `var p2 = require('path'); ${read(`const other = p2.join('/tmp', x);`)}`,
  ].map((code) => ({
    code,
    errors: [{ messageId: 'unguardedPathJoin' }],
  })),
});

const sent = (after: string) =>
  `${LOCAL} app.get('/', (req, res) => { const x = req.query.name; if (!NAME.test(x)) return; ${after} res.send(\`<p>\${x}</p>\`); });`;

ruleTester.run('no-unescaped-html-response: a raw value handed on', noUnescapedHtmlResponseRule, {
  valid: [sent(''), sent('console.log(x);')],
  invalid: ['mutate(x);', 'if (!hasOwnProperty.call(NAMES, x)) return;'].map((after) => ({
    code: sent(after),
    errors: [{ messageId: 'unescapedHtmlResponse' }],
  })),
});
