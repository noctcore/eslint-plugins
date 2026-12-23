import { ruleTester } from '@noctcore/eslint-test-utils';

import { authCookieFlagsRule } from '../src/rules/auth-cookie-flags';
import { noShellInterpolationRule } from '../src/rules/no-shell-interpolation';
import { noUnescapedHtmlResponseRule } from '../src/rules/no-unescaped-html-response';
import { noUserControlledFetchUrlRule } from '../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../src/rules/no-user-controlled-redirect';
import { requirePathContainmentRule } from '../src/rules/require-path-containment';
import { requireSanitizedHtmlRule } from '../src/rules/require-sanitized-html';

/*
 * An `async` callback may wait while other code runs, so its parameter counts
 * as the value it was handed only when that value is a primitive, which
 * nothing can change.
 */

const TS = 'handler.ts';

const HOSTS = `const HOSTS = ['a.example.com'];`;
const CHECK = 'if (!HOSTS.includes(new URL(u).hostname)) return;';
const RAW = 'const u = req.body.url;';
const TEXT = 'const u = String(req.body.url);';
const STRING = `const u = req.body.url; if (typeof u !== 'string') return;`;

/** A handler that binds `u`, checks its host and runs `body`. */
const fetched = (body: string, declared = TEXT, check = CHECK): string =>
  `${HOSTS} export async function h(req, evil, ctx) { ${declared} ${check} ${body} }`;
const relayed = 'await Promise.resolve(u).then(async (r) => { await 0; await fetch(r); });';
const pending = 'const p = Promise.resolve(u).then(async (r) => { await 0; return fetch(r); });';

/** Each way to bind a value that may be an array. */
const NOT_TEXT = [RAW, 'let u = req.body.url;', 'const { url: u } = req.body;', 'const u = evil.url;'];

/** Values that carry a name of an escaper, a check, a query or a length, and may still be an array of the request. */
const NAMED_LIKE_TEXT = [
  'clean(req.query.next).sanitize()',
  'clean(req.query.next).sanitize({ trim: true })',
  `req.sanitize('next').escape()`,
  'new Cleaner(req.query.next).escape()',
  'req.query.next.encodeUrl()',
  `req.sanitize('next')`,
  'req.cleaner.escapeHtml(String(req.query.next))',
  `escapeHtml('next')`,
  'purify.sanitize()',
  'purify.sanitize(req.query.next)',
  'purify.sanitize([String(req.query.next)])',
  'purify.sanitize(String(req.query.next), req.query.next)',
  'purify.encodeParts(String(req.query.next))',
  'req.query.length',
  'req.body.length',
  `req.test('next')`,
  `req.query.includes('next')`,
  `req.searchParams.get('next')`,
  'req.query.href',
].map((value) => `const escapeHtml = (name) => req.get(name); const x = ${value};`);

const URL_OBJECT = 'const o = new URL(req.body.url);';
const URL_CHECK = 'if (!HOSTS.includes(o.hostname)) return;';
const HREF = 'await Promise.resolve(o.href).then(async (r) => { await 0; return fetch(r); });';

/** Each way to hand on, write or rename the URL object `o`, so that it may change after its check. */
const URL_CHANGES = [
  'mutate(o);',
  'mutate(o!);',
  'mutate(o as any);',
  'mutate(evil ? o : null);',
  'mutate(evil && o);',
  'mutate({ o });',
  'mutate([o]);',
  '(o as any).host = evil;',
  'o!.host = evil;',
  'o.href += evil;',
  '({ host: o.host } = evil);',
  '({ host: (o as any).host } = evil);',
  '[o.host] = evil;',
  'for (o.host of evil) {}',
  'const same = o as any; same.host = evil;',
  'const current = () => o; mutate(current());',
  `o['host'] = evil;`,
  'o[evil] = evil;',
  `o.searchParams.set('a', evil);`,
  'mutate(o.searchParams);',
];

ruleTester.run('no-user-controlled-fetch-url: an async callback', noUserControlledFetchUrlRule, {
  valid: [
    ...[
      TEXT,
      STRING,
      'let u = String(req.body.url);',
      'const u = `${req.body.url}`;',
      `const u = '' + req.body.url;`,
      `const u = [req.body.url].join('');`,
      `const s = String(req.body.url); const u = evil ? s : 'https://a.example.com/';`,
      `const u = new URL(req.url, 'http://localhost').searchParams.get('u') ?? '';`,
      `const body = await req.json(); const u = String(body.url ?? '');`,
      `const form = await req.formData(); const u = String(form.get('u'));`,
      `const o = new URL(req.body.url); const u = o.href;`,
      `const src = req.body.url; if (typeof src !== 'string') return; const u = String(src);`,
      `const here = new URL(req.url, 'http://localhost'); const u = here.searchParams.get('u') || 'x';`,
    ].flatMap((declared) => [
      fetched(relayed, declared),
      fetched('await Promise.all([u].map(async (r) => { await 0; await fetch(r); }));', declared),
    ]),
    ...[
      'await Promise.resolve(u).then(async function (r) { await 0; return fetch(r); });',
      'await Promise.resolve(u as string).then(async (r) => { await 0; return fetch(r!); });',
      'await Promise.resolve(u).then(async (a) => Promise.resolve(a).then(async (b) => { await 0; return fetch(b); }));',
      // Nothing can change text, whoever receives it.
      'await Promise.resolve(u).then(async (r) => { const s = r; await mutate(s); return fetch(s); });',
      `${pending} mutate(u); await p;`,
    ].map((body) => fetched(body)),
    // Checked before the call, wherever the callback uses it.
    fetched('await Promise.resolve(u).then(async (r) => { setTimeout(() => fetch(r)); });'),
    // The parameter itself, checked inside the callback.
    fetched(`await Promise.resolve(u).then(async (r) => { await 0; if (!HOSTS.includes(new URL(r).hostname)) return; return fetch(r); });`, TEXT, ''),
    // The text of a checked URL object.
    fetched(HREF, URL_OBJECT, URL_CHECK),
    fetched(HREF, URL_OBJECT, `if (o.protocol !== 'https:' || !HOSTS.includes(o.hostname) || o.port.length > 0 || o.searchParams.get('x')) return;`),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    // The value may be an array, which other code can change while the callback waits.
    ...NOT_TEXT.flatMap((declared) =>
      [
        relayed,
        'await Promise.all([u].map(async (r) => { await 0; await fetch(r); }));',
        'await Promise.resolve(u).then(async (r) => { await mutate(r as any); return fetch(r); });',
        'await Promise.resolve(u).then(async (r) => { [r].forEach((s) => { mutate(s); }); return fetch(r); });',
        `${pending} mutate(u); await p;`,
        'const w = u; const p = Promise.resolve(w).then(async (r) => { await 0; return fetch(r); }); mutate(u); await p;',
      ].map((body) => fetched(body, declared)),
    ),
    // A fallback hands on the value of another name.
    ...[`src ?? 'https://a.example.com/'`, `src || 'x'`, `evil && src`, `evil ? src : 'x'`, `evil ? 'x' : src`].map((value) =>
      fetched(`${pending} mutate(src); await p;`, `const src = req.body.url; const u = ${value};`),
    ),
    // Only a `new URL(...)` is known to give text for these names.
    ...[`ctx.searchParams.get('next')`, `ctx.url.searchParams.get('next')`, 'ctx.url.href'].map((value) =>
      fetched(relayed, `const u = ${value};`),
    ),
    ...NAMED_LIKE_TEXT.map(
      (declared) => `import purify from 'dompurify'; ${fetched(`${pending} mutate(u); await p;`, `${declared} const u = x;`)}`,
    ),
    // A URL object, under any name.
    ...[
      'await Promise.resolve(o).then(async (r) => { await 0; return fetch(r); });',
      'await Promise.all([o].map(async (r) => { await 0; return fetch(r); }));',
      '[o].find(async (r) => { await 0; await fetch(r); });',
      'const same = o; await Promise.resolve(same).then(async (r) => { await 0; return fetch(r); });',
      'const p = Promise.resolve(o).then(async (r) => { await 0; return fetch(r); }); o.hostname = evil; await p;',
    ].map((body) => fetched(body, URL_OBJECT, URL_CHECK)),
    // The text of a URL object that may have changed since its check, or between its text and the check.
    ...URL_CHANGES.flatMap((change) => [
      fetched(`${change} ${HREF}`, URL_OBJECT, URL_CHECK),
      fetched(`const t = o.href; ${change} ${URL_CHECK} ${HREF.replace('o.href', 't')}`, URL_OBJECT, ''),
      fetched(relayed, `${URL_OBJECT} const u = o.searchParams.get('u'); ${change}`),
    ]),
    fetched(HREF, `const raw = req.body.url; const o = new URL(raw);`, URL_CHECK),
    `${HOSTS} const o = new URL(load()); export async function h(req) { ${URL_CHECK} ${HREF} }`,
    // A hole in an array of the value.
    ...[`String([, req.body.url])`, `[, req.body.url].join('')`, 'String(Object.values(req.body).map(([, v]) => v))'].map((value) =>
      fetched(relayed, `const u = ${value};`, ''),
    ),
    // The result of the check is handed in.
    ...[
      [TEXT, 'const ok = HOSTS.includes(new URL(u).hostname);', 'u'],
      [RAW, 'const ok = HOSTS.includes(new URL(u).hostname);', 'u'],
      [URL_OBJECT, 'const ok = HOSTS.includes(o.hostname);', 'o'],
    ].map(([declared, check, target]) =>
      fetched(`await Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; return fetch(${target}); });`, declared, check),
    ),
    // Not the exact shape: a name, a generator, a second argument or parameter, another call or promise.
    ...[
      'await Promise.resolve(u).then(async function next(r) { await fetch(r); });',
      '[u].forEach(async function next(r) { await fetch(r); next(evil); });',
      'await Promise.resolve(u).then(async function* (r) { fetch(r); });',
      'await Promise.resolve(u).then(async (r) => fetch(r), evil);',
      'await Promise.resolve(u).then(async (r, x) => fetch(r));',
      '[u].map(async (r, i) => fetch(r));',
      'await Promise.resolve(u).then(async (r = evil) => fetch(r));',
      'await Promise.resolve(u).then(async function (r) { arguments[0] = evil; return fetch(r); });',
      'await Promise.resolve(u).then(async function (r) { await fetch(r); arguments.callee(evil); });',
      'await Promise.resolve(u).then(async (r) => { eval(evil); return fetch(r); });',
      'let cb; await Promise.resolve(u).then(cb = async (r) => fetch(r)); cb(evil);',
      'const cb = async (r) => fetch(r); await Promise.resolve(u).then(cb);',
      'await Promise.resolve(u)?.then(async (r) => fetch(r));',
      'await Promise.resolve(u).then?.(async (r) => fetch(r));',
      'await Promise.resolve(u).then(evil).then(async (r) => fetch(r));',
      'await other.resolve(u).then(async (r) => fetch(r));',
      '[u, evil].forEach(async (r) => { await fetch(r); });',
      'await Promise.resolve(u).then(async (r) => { await 0; r = evil; return fetch(r); });',
      'await Promise.resolve(u).then(async (r) => { later(() => { r = evil; }); await 0; return fetch(r); });',
    ].map((body) => fetched(body)),
    // Text taken from an array before a check of that array: the array may change in between.
    ...[
      `const p = Promise.all([String(u)].map(async (r) => { await 0; ${CHECK} return fetch(r); })); dedupe(u); await p;`,
      `const p = Promise.resolve(String(u)).then(async (r) => { await 0; ${CHECK} return fetch(r); }); dedupe(u); await p;`,
      'const p = Promise.resolve(`${u}`).then(async (r) => { await 0; ' + CHECK + ' return fetch(r); }); dedupe(u); await p;',
      `const s = String(u); const p = Promise.resolve(s).then(async (r) => { await 0; ${CHECK} return fetch(r); }); dedupe(u); await p;`,
      `const p = Promise.resolve(String(u)).then(async (r) => { await 0; ${CHECK} [r].forEach((q) => { fetch(q); }); }); dedupe(u); await p;`,
      `const p = Promise.resolve(String(u)).then(async (q) => { await 0; ${CHECK} return Promise.resolve(q).then(async (r) => fetch(r)); }); dedupe(u); await p;`,
      `await Promise.resolve(String(u)).then(async (r) => { normalize(u); ${CHECK} return fetch(r); });`,
      `await Promise.resolve(String(u)).then(async (r) => { await tidy(req); ${CHECK} return fetch(r); });`,
      `const p = Promise.resolve(String(u)).then(async (r) => { await 0; ${CHECK} return fetch(r); }); [u].forEach((x) => { x.shift(); }); await p;`,
    ].map((body) => fetched(body, RAW, '')),
    // The same before the call: text taken by an earlier name, then a change, then the check.
    ...[
      `const s = String(u); dedupe(u); ${CHECK} await Promise.resolve(s).then(async (r) => { await 0; return fetch(r); });`,
      `const s = String(u); if (typeof s !== 'string') return; dedupe(u); ${CHECK} await Promise.resolve(s).then(async (r) => fetch(r));`,
      `const s = String(u); const t = s; dedupe(u); ${CHECK} await Promise.resolve(t).then(async (r) => fetch(r));`,
      `const s = String(u); dedupe(u); ${CHECK} await Promise.resolve(String(s)).then(async (r) => fetch(r));`,
      `const p = Promise.resolve(String(u)).then((a) => { ${CHECK} return Promise.resolve(a).then(async (r) => { await 0; return fetch(r); }); }); dedupe(u); await p;`,
    ].map((body) => fetched(body, RAW, '')),
    // Text the call takes from an array that was checked before: the array may change in between.
    ...[
      'const p = Promise.resolve(String(u)).then(async (r) => { await 0; return fetch(r); }); dedupe(u); await p;',
      'await tidy(req); await Promise.resolve(String(u)).then(async (r) => { await 0; return fetch(r); });',
      'await tidy(req); await Promise.all([`${u}`].map(async (r) => { await 0; return fetch(r); }));',
      'await tidy(req); await Promise.resolve(String(keep(u))).then(async (r) => fetch(r));',
      'for (const k of evil) { await Promise.resolve(String(u)).then(async (r) => fetch(r)); dedupe(u); }',
      '[1, 2].forEach(() => { Promise.resolve(String(u)).then(async (r) => fetch(r)); dedupe(u); });',
      'await Promise.all([1, 2].map(async () => { await Promise.resolve(String(u)).then(async (r) => fetch(r)); dedupe(u); }));',
    ].map((body) => `const keep = (v) => v; ${fetched(body, RAW)}`),
    fetched('await job; await Promise.resolve(String(u)).then(async (r) => fetch(r));', `${RAW} const job = tidy(u);`),
    // A check of the outer name inside the callback does not count, even when that name holds text.
    fetched(`await Promise.resolve(u).then(async (r) => { await 0; ${CHECK} return fetch(r); });`, TEXT, ''),
    // No check, a check after the call, or a check on a name that is written again.
    fetched(relayed, TEXT, ''),
    fetched(`${pending} ${CHECK} await p;`, TEXT, ''),
    fetched(
      `const p = Promise.resolve(u).then(async (r) => { await 0; ${CHECK} return fetch(r); }); u = 'https://a.example.com/'; await p;`,
      'let u = String(req.body.url);',
      '',
    ),
    // A string by its check, then written again: the check says nothing about the new value.
    fetched(relayed, `let u = req.body.url; if (typeof u !== 'string') return; u = evil.url;`),
    // `arguments` writes the checked parameter without naming it.
    `${HOSTS} export async function h(u, evil) { if (typeof u !== 'string') return; ${CHECK} arguments[0] = evil; ${relayed} }`,
    // A file that may change what `Promise.resolve(x).then` does.
    ...['Promise.resolve = fake;', 'String.prototype.then = fake;', `import Promise from 'bluebird';`, 'patch(table[key]);'].map(
      (file) => `${file} ${fetched(relayed)}`,
    ),
  ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'userControlledFetchUrl' }] as const })),
});

const LOCAL = String.raw`const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;`;
const NEXT = 'const x = String(req.query.next);';
const redirected = (body: string, declared = NEXT): string =>
  `import purify from 'dompurify'; ${LOCAL} export async function h(req, res, evil) { ${declared} const ok = LOCAL.test(x); ${body} }`;
const redirect = 'if (!ok) return; await Promise.resolve(x).then(async (relay) => { await 0; res.redirect(relay); });';

ruleTester.run('no-user-controlled-redirect: an async callback', noUserControlledRedirectRule, {
  valid: [
    redirected(redirect),
    redirected('if (!LOCAL.test(x)) return; [x].map(async (relay) => { await 0; res.redirect(relay); });'),
    redirected(redirect, `const x = req.query.next; if (typeof x !== 'string') return;`),
    redirected(
      `if (url.origin !== 'https://a.example.com' || url.pathname.startsWith('//')) return; await Promise.resolve(\`\${url.pathname}\${url.search}\`).then(async (relay) => { await 0; res.redirect(relay); });`,
      `const x = ''; const url = new URL(String(req.query.next), 'https://a.example.com');`,
    ),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    ...['const x = req.query.next;', `const src = req.query.next; const x = src ?? 'x';`, ...NAMED_LIKE_TEXT].map((declared) =>
      redirected(redirect, declared),
    ),
    // Text taken from an array by an earlier name, before a check of that array.
    redirected(redirect.replace('resolve(x)', 'resolve(s)'), 'const x = req.query.next; const s = String(x); dedupe(x);'),
    redirected(redirect.replace('resolve(x)', 'resolve(String(s))'), 'const x = req.query.next; const s = `${x}`; dedupe(x);'),
    // The result of the check is handed in, or there is no check.
    redirected(`await Promise.resolve(ok).then(async (relay) => { await 0; res.redirect(relay ? x : '/'); });`),
    // A pattern in the value that skips an element.
    redirected(redirect, "const x = '/a?' + Object.entries(req.query).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('&');"),
    // The path of a URL object that changes after its check.
    ...['mutate(url!);', '(url as any).pathname = evil;', '({ pathname: url.pathname } = evil);'].map((change) =>
      redirected(
        `if (url.origin !== 'https://a.example.com' || url.pathname.startsWith('//')) return; ${change} await Promise.resolve(\`\${url.pathname}\${url.search}\`).then(async (relay) => { await 0; res.redirect(relay); });`,
        `const x = ''; const url = new URL(req.query.next, 'https://a.example.com');`,
      ),
    ),
    redirected('await Promise.resolve(x).then(async (relay) => { await 0; res.redirect(relay); });'),
  ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'userControlledRedirect' }] as const })),
});

const ran = (body: string, check: string): string =>
  `import { exec } from 'node:child_process'; import purify from 'dompurify'; export async function h(req, x: string) { ${check} ${body} }`;
const dig = 'await Promise.resolve(x).then(async (r) => { await 0; exec(`dig ${r}`); });';
const WORD = 'if (!/^[a-z0-9]+$/.test(x)) return;';
const inBlock = (declared: string): string => ran(`{ ${declared} ${WORD} ${dig} }`, '');

ruleTester.run('no-shell-interpolation: an async callback', noShellInterpolationRule, {
  valid: [
    inBlock('const x = String(req.query.host);'),
    ran('[x].forEach(async (r) => { await 0; exec(`dig ${r}`); });', `if (typeof x !== 'string') return; ${WORD}`),
    // An allowlist of strings proves the value one of them.
    ran(dig, `if (!['a', 'b'].includes(x)) return;`),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    ran(dig, ''),
    // A type says nothing about the value at run time.
    ran(dig, WORD),
    // Text taken from an array before a check of that array.
    ran('const p = Promise.resolve(String(x)).then(async (r) => { await 0; ' + WORD + ' exec(`dig ${r}`); }); dedupe(x); await p;', ''),
    // The same by an earlier name, or by the parameter of a callback that is not async.
    ran(dig.replace('resolve(x)', 'resolve(s)'), `const s = String(x); dedupe(x); ${WORD}`),
    ran(`const p = Promise.resolve(String(x)).then((s) => { ${WORD} return ${dig.slice(6).replace('resolve(x)', 'resolve(s)')} }); dedupe(x); await p;`, ''),
    ran(dig.replace('resolve(x)', 'resolve(String(c.v))'), `const s = String(x); const b = { v: s }; const c = b; dedupe(x); ${WORD}`),
    ran(dig.replace('resolve(x)', 'resolve(String(v))'), `const { v } = { v: String(x) }; dedupe(x); ${WORD}`),
    ...NAMED_LIKE_TEXT.map(inBlock),
  ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'shellInterpolation' }] as const })),
});

ruleTester.run('auth-cookie-flags: an async callback', authCookieFlagsRule, {
  valid: [],
  // The flags are an object, which other code can change.
  invalid: ['await 0;', 'delete o.secure;', 'mutate(o);'].map((change) => ({
    code: `export async function h(res, k) { await Promise.resolve({ secure: true, httpOnly: true, sameSite: 'lax' }).then(async (o) => { ${change} res.cookie('session', k, { ...o }); }); }`,
    filename: TS,
    errors: [{ messageId: 'missingFlag' }, { messageId: 'missingFlag' }, { messageId: 'missingFlag' }] as const,
  })),
});

const sent = (value: string, html = '<p>${relay}</p>', escaper = `import { escapeHtml } from './escape';`): string =>
  `import sanitizeHtml from 'sanitize-html'; import purify from 'dompurify'; ${escaper} export async function h(req, res) { await Promise.resolve(${value}).then(async (relay) => { await 0; res.send(\`${html}\`); }); }`;
const OWN_ESCAPER = `function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }`;

ruleTester.run('no-unescaped-html-response: an async callback', noUnescapedHtmlResponseRule, {
  valid: [
    sent('escapeHtml(String(req.query.q))'),
    // A name that is only like an option of the sanitizer.
    sent(`sanitizeHtml(String(req.query.q), { allowedTags: ['b'] })`, '<p>${relay}</p>', 'const allowedTags = load();'),
    sent('sanitizeHtml(String(req.query.q), { allowedTags: [] })'),
    sent('purify.sanitize(String(req.query.q))'),
    // What an imported escaper returns needs no check, so the text may come from a raw name.
    ...['purify.sanitize(String(q))', `'<b>' + purify.sanitize(String(q)) + '</b>'`, 'clean'].map(
      (value) =>
        `import purify from 'dompurify'; export async function h(req, res) { const { q } = req.query; const clean = purify.sanitize(String(q)); await Promise.resolve(${value}).then(async (relay) => { await 0; res.send(\`<p>\${relay}</p>\`); }); }`,
    ),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    ...[
      sent('String(req.query.q)'),
      sent('escapeHtml(req.query.q)'),
      sent('sanitizeHtml(String(req.query.q), { allowedTags: req.query.tags })'),
      // A function of the same file may hand back a value of its own.
      sent('escapeHtml(String(req.query.q))', '<p>${relay}</p>', OWN_ESCAPER),
      // A regex check of an array after its text was taken: by a method, or by a function that returns it.
      ...[
        ['const s = String(x.toString());', 's'],
        ['const f = () => x; const s = String(f());', 's'],
        ['const s = x + "";', 's'],
        ['const s = String(x); function f() { return s; }', '`${f()}`'],
        ['const s = String(x); function g() { return s; } function f() { return g(); }', 'String(f())'],
        ['const s = String(x); async function f() { return s; }', '`${await f()}`'],
        // A function of the same file may hand back what it was given, whatever its name.
        ['const s = sanitizeHTML(String(x));', 's'],
        ['', 'sanitizeHTML(String(x))'],
      ].map(
        ([taken, value]) =>
          `function sanitizeHTML(s) { return s; } export async function h(req, res, dedupe) { const x = req.query.q; ${taken} dedupe(x); ${WORD} await Promise.resolve(${value}).then(async (r) => { await 0; res.send(\`<p>\${r}</p>\`); }); }`,
      ),
      // The same through a function at the top of the file, which reads an array of the file.
      ...[
        ['function label() { return `Tags: ${tags}`; }', 'String(label())'],
        ['const label = () => tags;', '`${label()}`'],
        ['const label = async () => tags;', '`${await label()}`'],
        ['const all = () => tags; const label = () => all();', `'' + label()`],
        ['class Tags { static label() { return tags; } }', 'String(Tags.label())'],
        [`function escapeHtml(s) { return s ? tags : ''; }`, `String(escapeHtml('a'))`],
        [`function escapeHtml(s) { return s ? tags : ''; }`, `escapeHtml('a')`],
      ].flatMap(([helper, value]) =>
        [`const t = ${value}; await refresh(tags, req); ${WORD.replace('x', 'tags')}`, `${WORD.replace('x', 'tags')} await refresh(tags, req); const t = ${value};`].map(
          (steps) =>
            `const tags = load(); ${helper} export async function h(req, res) { ${steps} await Promise.resolve(t).then(async (r) => { await 0; res.send(\`<p>\${r}</p>\`); }); }`,
        ),
      ),
      // The options of a sanitizer, taken from an array before its check.
      `import sanitizeHtml from 'sanitize-html'; export async function h(req, res, dedupe) { const x = req.query.tag; const tag = String(x); dedupe(x); ${WORD} await Promise.resolve(sanitizeHtml(String(req.query.q), { allowedTags: [tag] })).then(async (r) => { await 0; res.send(\`<p>\${r}</p>\`); }); }`,
      // An escaper declared inside the handler may hand back a value of its own.
      `export async function h(req, res) { ${OWN_ESCAPER} await Promise.resolve(escapeHtml(String(req.query.q))).then(async (relay) => { await 0; res.send(\`<p>\${relay}</p>\`); }); }`,
      ...NAMED_LIKE_TEXT.map(
        (declared) =>
          `import purify from 'dompurify'; export async function h(req, res) { ${declared} ${WORD} await Promise.resolve(x).then(async (r) => { await mutate(r); res.send(\`<p>\${r}</p>\`); }); }`,
      ),
    ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] as const })),
    { code: sent('escapeHtml(String(req.query.q))', '<script>${relay}</script>'), filename: TS, errors: [{ messageId: 'unsafeContext' }] },
  ],
});

const read = (body: string): string =>
  `import fs from 'node:fs'; import path from 'node:path'; export async function h(req) { const x = String(req.query.name); const ok = /^[a-z]+$/.test(x); ${body} }`;

ruleTester.run('require-path-containment: an async callback', requirePathContainmentRule, {
  valid: [
    {
      code: read(`if (!ok) return; await Promise.resolve(x).then(async (r) => { await 0; fs.readFileSync(path.join('/srv', r)); });`),
      filename: TS,
    },
  ],
  invalid: [
    {
      code: read(`await Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; fs.readFileSync(path.join('/srv', x)); });`),
      filename: TS,
      errors: [{ messageId: 'unguardedFsPath' }],
    },
  ],
});

const rendered = (value: string, params = '(html)'): string =>
  `import DOMPurify from 'dompurify'; export function C({ q }) { return Promise.resolve(${value}).then(async ${params} => <p dangerouslySetInnerHTML={{ __html: html }} />); }`;

ruleTester.run('require-sanitized-html: an async callback', requireSanitizedHtmlRule, {
  valid: [{ code: rendered('DOMPurify.sanitize(String(q))'), filename: 'component.tsx' }],
  invalid: [rendered('q'), rendered('DOMPurify.sanitize(q)'), rendered('DOMPurify.sanitize(String(q))', '(html, x)')].map((code) => ({
    code,
    filename: 'component.tsx',
    errors: [{ messageId: 'unsanitizedHtml' }],
  })),
});
