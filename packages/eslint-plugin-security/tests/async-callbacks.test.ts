import { ruleTester } from '@noctcore/eslint-test-utils';

import { authCookieFlagsRule } from '../src/rules/auth-cookie-flags';
import { noShellInterpolationRule } from '../src/rules/no-shell-interpolation';
import { noUnescapedHtmlResponseRule } from '../src/rules/no-unescaped-html-response';
import { noUserControlledFetchUrlRule } from '../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../src/rules/no-user-controlled-redirect';
import { requirePathContainmentRule } from '../src/rules/require-path-containment';
import { requireSanitizedHtmlRule } from '../src/rules/require-sanitized-html';

/*
 * The parameter of a callback written in place is another name for the value
 * handed to it. An `async` callback holds it across an `await`, while other
 * code runs, so the value must be one nothing can change, or an object that
 * goes from the check to the sink under no other name.
 */

const TS = 'handler.ts';
const both = ['', 'async '];

const HOSTS = `const HOSTS = ['a.example.com'];`;
const CHECK = 'if (!HOSTS.includes(new URL(u).hostname)) return;';
const RAW = 'const u = req.body.url;';
const TEXT = 'const u = String(req.body.url);';

/** A handler that binds `u`, checks its host and runs `body`. */
const fetched = (body: string, declared = TEXT, check = CHECK): string =>
  `${HOSTS} export async function h(req, evil) { ${declared} ${check} ${body} }`;
const fetchError = [{ messageId: 'userControlledFetchUrl' }] as const;
const relayed = 'await Promise.resolve(u).then(async (r) => { await 0; return fetch(r); });';
const pending = 'const p = Promise.resolve(u).then(async (r) => { await 0; return fetch(r); });';

/** Each way to bind a value that may be an array. */
const STRING = `const u = req.body.url; if (typeof u !== 'string') return;`;
const NOT_TEXT = [RAW, 'let u = req.body.url;', 'const { url: u } = req.body;', 'const u = evil.url;'];

/** Values that carry a name of an escaper, a check or a length, and may still be an array of the request. */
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
  'purify.sanitize([String(req.query.next)])',
  'purify.encodeParts(String(req.query.next))',
  'req.query.length',
  'req.body.length',
].map((value) => `const escapeHtml = (name) => req.get(name); const x = ${value};`);

const URL_OBJECT = 'const o = new URL(req.body.url);';
const URL_CHECK = 'if (!HOSTS.includes(o.hostname)) return;';

/** The parameter `r` gets a further name, or goes through a helper or another callback, before the sink. */
const RENAMED = [
  'const s = r; await mutate(s); return fetch(s);',
  'const [s] = [r]; await mutate(s); return fetch(s);',
  '[r].forEach((s) => { mutate(s); fetch(s); });',
  'return Promise.resolve(r).then((s) => { mutate(s); return fetch(s); });',
  'const s = id(r); await mutate(s); return fetch(s);',
  'const s = r; state.v = s; await 0; return fetch(s);',
  'const s = r; s.x.push(evil); await 0; return fetch(s);',
];

ruleTester.run('no-user-controlled-fetch-url: an async callback', noUserControlledFetchUrlRule, {
  valid: [
    ...[TEXT, STRING, `const u = new URL(req.url, 'http://localhost').searchParams.get('u') ?? '';`].flatMap((declared) =>
      [
        relayed,
        'await Promise.resolve(u).then(async (r) => { return fetch(r); });',
        'await Promise.resolve(u).then(async function (r) { await 0; return fetch(r); });',
        'await Promise.all([u].map(async (r) => { await 0; return fetch(r); }));',
        '[u].forEach(async (r) => { await 0; await fetch(r); });',
        'await Promise.resolve(u).then(async (a) => Promise.resolve(a).then(async (b) => { await 0; return fetch(b); }));',
        // Nothing can change text, whoever receives it.
        'await Promise.resolve(u).then(async (r) => { const s = r; await mutate(s); return fetch(s); });',
        'await Promise.resolve(u).then(async (r) => { log(r.length, r[0]); return fetch(r); });',
        'console.log(u); await Promise.resolve(u).then(async (r) => { console.log(r); return fetch(r); });',
        'return Promise.resolve(u).then(async (r) => { const x = await fetch(r); return x.json(); });',
      ].map((body) => fetched(body, declared)),
    ),
    // The check inside the callback, on the outer name that never changes.
    fetched(`await Promise.resolve(u).then(async (r) => { await 0; ${CHECK} return fetch(r); });`, TEXT, ''),
    fetched(`await Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; return fetch(u); });`, TEXT, 'const ok = HOSTS.includes(new URL(u).hostname);'),
    // Nothing can change text.
    fetched(`${pending} logger.info(u); await p;`),
    fetched('await Promise.resolve(u).then(async (r) => { await save({ r }); return fetch(r); });'),
    // A URL object that nothing else touches.
    fetched('log(o.hostname); await Promise.resolve(o).then(async (r) => { await 0; return fetch(r); });', URL_OBJECT, URL_CHECK),
    fetched('await Promise.resolve(o.href).then(async (r) => { await 0; return fetch(r); });', URL_OBJECT, URL_CHECK),
    // A name that is never used cannot call the callback again.
    fetched('[u].forEach(function next(r) { fetch(r); });'),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    // A change through the parameter, a second name of it or a type assertion.
    ...both.flatMap((kind) =>
      ['r[0] = evil;', 'const s = r; s.push(evil);', '(r as any)[0] = evil;', 'r!.push(evil);'].flatMap((change) => [
        fetched(`await Promise.resolve(u).then(${kind}(r) => { ${change} await0(); return fetch(r); });`, RAW),
        fetched(`[u].map(${kind}(r) => { ${change} return fetch(r); });`, RAW),
      ]),
    ),
    fetched('(u as any)[0] = evil; return fetch(u);', RAW),
    ...RENAMED.flatMap((body) => [
      ...NOT_TEXT.map((declared) => `const id = (z) => z; ${fetched(`await Promise.resolve(u).then(async (r) => { ${body} });`, declared)}`),
      `const id = (z) => z; ${fetched(`await Promise.resolve(o).then(async (r) => { ${body} });`, URL_OBJECT, URL_CHECK)}`,
    ]),
    // A fallback hands on the value of another name.
    ...[`src ?? 'https://a.example.com/'`, `src || 'x'`, `evil ? src : 'x'`].flatMap((value) =>
      ['mutate(src);', 'src[0] = evil;'].map((after) =>
        fetched(`${pending} ${after} await p;`, `const src = req.body.url; const u = ${value};`),
      ),
    ),
    fetched(`${pending} mutate(src); await p;`, 'const src = req.body.url; const { a: u = src } = evil;'),
    fetched(`${pending} arguments[0].body.url[0] = evil; await p;`, RAW),
    fetched(`${pending} mutate(req.body); await p;`, RAW),
    // A string by its check, then written again: the check says nothing about the new value.
    fetched(`${pending} mutate(u); await p;`, `let u = req.body.url; if (typeof u !== 'string') return; u = evil.url;`),
    ...NAMED_LIKE_TEXT.map((declared) => `import purify from 'dompurify'; ${fetched(`${pending} mutate(u); await p;`, `${declared} const u = x;`)}`),
    // Other code receives the value while the callback waits.
    ...NOT_TEXT.flatMap((declared) =>
      [
        'await Promise.resolve(u).then(async (r) => { await mutate(r); return fetch(r); });',
        'await Promise.resolve(u).then(async (r) => { await mutate(r as any); return fetch(r); });',
        'await Promise.resolve(u).then(async (r) => { r.items.push(evil); return fetch(r); });',
        'await Promise.resolve(u).then(async (r) => { state.v = r; await 0; return fetch(r); });',
        'await Promise.resolve(u).then(async (r) => { [r].forEach((s) => { mutate(s); }); return fetch(r); });',
        `${pending} mutate(u); await p;`,
        `mutate(u); ${relayed}`,
        `later(() => mutate(u)); ${relayed}`,
        `const w = u; ${pending} mutate(w); await p;`,
        `const v = u; ${CHECK.replace('(u)', '(v)')} const p = Promise.resolve(v).then(async (r) => { await 0; return fetch(r); }); mutate(u); await p;`,
      ].map((body) => fetched(body, declared)),
    ),
    // The result of the check is handed in, and the value goes elsewhere.
    ...NOT_TEXT.flatMap((declared) =>
      ['const ok = HOSTS.includes(new URL(u).hostname);', 'const host = new URL(u).hostname; const ok = HOSTS.includes(host);'].flatMap((check) => [
        fetched('const p = Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; return fetch(u); }); mutate(u); await p;', declared, check),
        fetched('await Promise.resolve(ok).then(async (r) => { if (!r) return; await mutate(u); return fetch(u); });', declared, check),
        fetched('await Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; const s = u; await mutate(s); return fetch(s); });', declared, check),
        fetched('const v = u; const p = Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; return fetch(v); }); mutate(u); await p;', declared, check),
        fetched('const v = u; const p = Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; return fetch(v); }); mutate(v); await p;', declared, check),
      ]),
    ),
    ...['o as URL', 'o!', 'o'].flatMap((given) => [
      fetched(`await Promise.resolve(ok).then(async (k) => { if (!k) return; await mutate(${given}); return fetch(o); });`, URL_OBJECT, 'const ok = HOSTS.includes(o.hostname);'),
      fetched(`const p = Promise.resolve(ok).then(async (k) => { await 0; if (!k) return; return fetch(o); }); mutate(${given}); await p;`, URL_OBJECT, 'const ok = HOSTS.includes(o.hostname);'),
    ]),
    // The callback calls itself, or hands itself on, with another value.
    ...both.flatMap((kind) =>
      ['if (evil) next(evil);', 'next.bind(null, evil)();', 'setTimeout(next, 5, evil);'].flatMap((again) => [
        fetched(`[u].forEach(${kind}function next(r) { fetch(r); ${again} });`),
        fetched(`await Promise.resolve(u).then(${kind}function next(r) { fetch(r); ${again} });`),
      ]),
    ),
    // Not the exact shape: a name, a generator, a second argument or parameter, another call or promise.
    ...[
      'await Promise.resolve(u).then(async function next(r) { await fetch(r); });',
      'await Promise.resolve(u).then(async function* (r) { fetch(r); });',
      'await Promise.resolve(u).then(async (r) => fetch(r), evil);',
      'await Promise.resolve(u).then(async (r, x) => fetch(r));',
      'await Promise.resolve(u).then(async (r = evil) => fetch(r));',
      'await Promise.resolve(u).then(async function (r) { arguments[0] = evil; return fetch(r); });',
      'await Promise.resolve(u).then(async function (r) { await fetch(r); arguments.callee(evil); });',
      'await Promise.resolve(u).then(async (r) => { eval(evil); return fetch(r); });',
      'let cb; await Promise.resolve(u).then(cb = async (r) => fetch(r)); cb(evil);',
      'const cb = async (r) => fetch(r); await Promise.resolve(u).then(cb);',
      'await Promise.resolve(u)?.then(async (r) => fetch(r));',
      'await Promise.resolve(u).then(evil).then(async (r) => fetch(r));',
      'await other.resolve(u).then(async (r) => fetch(r));',
      '[u, evil].forEach(async (r) => { await fetch(r); });',
      'await Promise.resolve(u).then(async (r) => { await 0; r = evil; return fetch(r); });',
      'await Promise.resolve(u).then(async (r) => { later(() => { r = evil; }); await 0; return fetch(r); });',
      'await Promise.resolve(u).then(async (r) => { setTimeout(() => fetch(r)); });',
    ].map((body) => fetched(body)),
    // No check, a check after the call, or a check on a name that is written again.
    fetched(relayed, RAW, ''),
    fetched(`${pending} ${CHECK} await p;`, RAW, ''),
    fetched(`const p = Promise.resolve(u).then(async (r) => { await 0; ${CHECK} return fetch(r); }); u = 'https://a.example.com/'; await p;`, 'let u = String(req.body.url);', ''),
    // A URL object changed inside the callback, after it, through another name or by other code.
    ...[
      ['', 'r.hostname = evil;', ''],
      ['', '', 'o.hostname = evil;'],
      ['const keep = o;', '', 'keep.hostname = evil;'],
      ['const later = () => { o.hostname = evil; };', '', 'later();'],
      ['', 'mutate(r);', ''],
    ].map(([before, inside, after]) =>
      fetched(
        `${before} const p = Promise.resolve(o).then(async (r) => { ${inside} await 0; return fetch(r); }); ${after} o = null; await p;`,
        'let o = new URL(req.body.url);',
        'if (!HOSTS.includes(o.hostname)) return;',
      ),
    ),
    // A file that may change what `Promise.resolve(x).then` does.
    ...['Promise.resolve = fake;', 'String.prototype.then = fake;', `import Promise from 'bluebird';`, 'patch(table[key]);'].map(
      (file) => `${file} ${fetched(relayed)}`,
    ),
  ].map((code) => ({ code, filename: TS, errors: fetchError })),
});

const LOCAL = String.raw`const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/;`;
const TARGET = 'const x = String(req.query.next);';
const redirected = (body: string, declared = 'const x = req.query.next;'): string =>
  `${LOCAL} export async function h(req, res, evil) { ${declared} const ok = LOCAL.test(x); ${body} }`;
const whenOk = `await 0; res.redirect(relay ? x : '/');`;

ruleTester.run('no-user-controlled-redirect: an async callback', noUserControlledRedirectRule, {
  valid: [
    redirected('if (!ok) return; await Promise.resolve(x).then(async (relay) => { await 0; res.redirect(relay); });', TARGET),
    redirected(`await Promise.resolve(ok).then(async (relay) => { ${whenOk} });`, TARGET),
    redirected(`[ok].map(async (relay) => { ${whenOk} });`, TARGET),
    redirected(`mutate(x); await Promise.resolve(ok).then(async (relay) => { ${whenOk} });`, `const x = req.query.next; if (typeof x !== 'string') return;`),
    // The value changes nowhere, so a callback that only reads it leaves the check alone.
    redirected('if (!ok) return; [x].forEach((relay) => { count(relay.length); }); res.redirect(x);'),
    // The result goes through a callback that cannot wait, inside one that can.
    ...['', 'logger.info(next);'].map(
      (before) =>
        `${LOCAL} export async function login(req, res, next) { await Promise.resolve(req.user).then(async (user) => { ${before} const ok = LOCAL.test(next); [ok].forEach((allowed) => { if (allowed) res.redirect(next); else res.render('login', { next }); }); }); }`,
    ),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    // Changed in one callback, used in it or after it.
    ...both.flatMap((kind) => [
      redirected(`if (!ok) return; await Promise.resolve(x).then(${kind}(relay) => { relay[0] = evil; res.redirect(relay); });`),
      redirected(`if (!ok) return; [x].forEach(${kind}(relay) => { relay[0] = evil; }); res.redirect(x);`),
      redirected(`if (!ok) return; [x].forEach(${kind}(relay, i) => { relay[0] = evil; }); res.redirect(x);`),
    ]),
    ...['const s = relay; await mutate(s); res.redirect(s);', '[relay].forEach((s) => { mutate(s); res.redirect(s); });'].map((body) =>
      redirected(`if (!ok) return; await Promise.resolve(x).then(async (relay) => { ${body} });`),
    ),
    ...NAMED_LIKE_TEXT.flatMap((declared) =>
      [
        'if (!ok) return; await Promise.resolve(x).then(async (relay) => { await mutate(relay); res.redirect(relay); });',
        `const p = Promise.resolve(ok).then(async (relay) => { ${whenOk} }); mutate(x); await p;`,
      ].map((body) => `import purify from 'dompurify'; ${redirected(body, declared)}`),
    ),
    redirected(`const y = x; const p = Promise.resolve(ok).then(async (relay) => { await 0; res.redirect(relay ? y : '/'); }); mutate(y); await p;`),
    redirected(`await Promise.resolve(ok).then(async (relay) => { const s = x; await mutate(s); res.redirect(relay ? s : '/'); });`),
    redirected(
      'const p = Promise.resolve(same).then(async (relay) => { await 0; if (!relay) return; res.redirect(u.pathname); }); mutate(u as any); await p;',
      `const x = req.query.next; const u = new URL(x, 'https://app.example.com'); const same = u.origin === 'https://app.example.com';`,
    ),
    // The target changes while the callback waits.
    ...['x[0] = evil;', 'const y = x; y[0] = evil;', 'mutate(x);'].map((after) =>
      redirected(`const p = Promise.resolve(ok).then(async (relay) => { ${whenOk} }); ${after} await p;`),
    ),
    redirected(`const p = Promise.resolve(ok).then(async (relay) => { [1].forEach((n) => { res.redirect(relay ? x : '/'); }); }); mutate(x); await p;`, 'let x = req.query.next;'),
    redirected(`const p = Promise.resolve(ok).then(async (relay) => { ${whenOk} }); x = evil; await p;`, 'let x = String(req.query.next);'),
    // The callback calls itself with another result.
    redirected('[ok].forEach(function again(relay) { if (!relay) { again(true); return; } res.redirect(x); });'),
  ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'userControlledRedirect' }] })),
});

const ran = (body: string, check = `if (typeof d !== 'string' || !/^[a-z0-9]+$/.test(d)) return;`): string =>
  `import { exec } from 'node:child_process'; export async function h(evil, d: string) { ${check} ${body} }`;

ruleTester.run('no-shell-interpolation: an async callback', noShellInterpolationRule, {
  valid: [
    ran('await Promise.resolve(d).then(async (r) => { await 0; exec(`dig ${r}`); });'),
    // An allowlist of strings proves the value one of them.
    ran('const p = Promise.resolve(d).then(async (r) => { await 0; exec(`dig ${r}`); }); mutate(d); await p;', `if (!['a', 'b'].includes(d)) return;`),
    // A command is text: other code may receive it too.
    ...['`dig ${d}`', `'dig ' + d`, `'dig '.concat(d)`, `['dig', d].join(' ')`, 'String(`dig ${d}`)'].map((command) =>
      ran(`const cmd = ${command}; log(cmd); await Promise.resolve(cmd).then(async (c) => { await log(c); exec(c); });`),
    ),
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    ran('await Promise.resolve(d).then(async (r) => { await 0; exec(`dig ${r}`); });', ''),
    ...both.flatMap((kind) => [
      ran(`await Promise.resolve(d).then(${kind}(r) => { r[0] = evil; exec(\`dig \${r}\`); });`),
      ran(`await Promise.resolve(d).then(${kind}function next(r) { exec(\`dig \${r}\`); next(evil); });`),
    ]),
    // Without the `typeof` the value may be an array, which other code can change.
    ...[
      'await 0; exec(`dig ${r}`);',
      'await mutate(r); exec(`dig ${r}`);',
      'const s = r; await mutate(s); exec(`dig ${s}`);',
      '[r].forEach((s) => { mutate(s); exec(`dig ${s}`); });',
    ].map((body) => ran(`await Promise.resolve(d).then(async (r) => { ${body} });`, 'if (!/^[a-z0-9]+$/.test(d)) return;')),
    ...NAMED_LIKE_TEXT.map(
      (declared) =>
        `import purify from 'dompurify'; import { exec } from 'node:child_process'; export async function h(req) { ${declared} if (!/^[a-z0-9]+$/.test(x)) return; await Promise.resolve(x).then(async (r) => { await mutate(r); exec(\`head -c \${r} f\`); }); }`,
    ),
  ].map((code) => ({ code, filename: TS, errors: [{ messageId: 'shellInterpolation' }] })),
});

const flagged = (body: string, kind = 'async '): string =>
  `export async function h(res, k, evil) { await Promise.resolve({ secure: true, httpOnly: true, sameSite: 'lax' }).then(${kind}${body}); }`;

ruleTester.run('auth-cookie-flags: an async callback', authCookieFlagsRule, {
  valid: [{ code: flagged(`(o) => { await 0; res.cookie('session', k, { ...o }); }`), filename: TS }],
  invalid: [
    ...['delete o.secure;', 'Object.assign(o, evil);', 'mutate(o);'].map((change) => ({
      code: flagged(`(o) => { ${change} res.cookie('session', k, { ...o }); }`),
      filename: TS,
      errors: [{ messageId: 'missingFlag' }, { messageId: 'missingFlag' }, { messageId: 'missingFlag' }] as const,
    })),
    {
      code: flagged(`(o) => { res.cookie('session', k, { ...o, secure: false }); }`),
      filename: TS,
      errors: [{ messageId: 'weakFlag' }],
    },
    {
      code: flagged(`function next(o) { res.cookie('session', k, { ...o }); next({}); }`, ''),
      filename: TS,
      errors: [{ messageId: 'missingFlag' }, { messageId: 'missingFlag' }, { messageId: 'missingFlag' }],
    },
  ],
});

const sent = (value: string, html: string): string =>
  `import { escapeHtml } from './escape'; export async function h(req, res) { await Promise.resolve(${value}).then(async (relay) => { await 0; res.send(\`${html}\`); }); }`;

ruleTester.run('no-unescaped-html-response: an async callback', noUnescapedHtmlResponseRule, {
  valid: [
    { code: sent('escapeHtml(String(req.query.q))', '<p>${relay}</p>'), filename: TS },
    {
      code: `function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); } ${sent('escapeHtml(String(req.query.q))', '<p>${relay}</p>').replace(/^import.*?; /, '')}`,
      filename: TS,
    },
  ],
  invalid: [
    ...NAMED_LIKE_TEXT.map((declared) => ({
      code: `import purify from 'dompurify'; export async function h(req, res) { ${declared} if (!/^[a-z0-9]+$/.test(x)) return; await Promise.resolve(x).then(async (r) => { await mutate(r); res.send(\`<p>\${r}</p>\`); }); }`,
      filename: TS,
      errors: [{ messageId: 'unescapedHtmlResponse' }] as const,
    })),
    { code: sent('String(req.query.q)', '<p>${relay}</p>'), filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: sent('escapeHtml(String(req.query.q))', '<script>${relay}</script>'), filename: TS, errors: [{ messageId: 'unsafeContext' }] },
  ],
});

const read = (change: string): string =>
  `import fs from 'node:fs'; import path from 'node:path'; export async function h(req, evil) { const x = req.query.name; if (!/^[a-z]+$/.test(x)) return; await Promise.resolve(x).then(async (r) => { ${change} fs.readFileSync(path.join('/srv', r)); }); }`;

ruleTester.run('require-path-containment: an async callback', requirePathContainmentRule, {
  valid: [{ code: read('await 0;'), filename: TS }],
  invalid: [
    ...NAMED_LIKE_TEXT.filter((declared) => !declared.includes('sanitize()')).map((declared) => ({
      code: `import purify from 'dompurify'; import fs from 'node:fs'; import path from 'node:path'; export async function h(req) { ${declared} const ok = /^[a-z]+$/.test(x); const p = Promise.resolve(ok).then(async (r) => { await 0; if (!r) return; fs.readFileSync(path.join('/srv', x)); }); mutate(x); await p; }`,
      filename: TS,
      errors: [{ messageId: declared.endsWith('.length;') ? 'unguardedPathJoin' : 'unguardedFsPath' }] as const,
    })),
    { code: read('r.push(evil);'), filename: TS, errors: [{ messageId: 'unguardedPathJoin' }] },
  ],
});

const rendered = (value: string, callback: string): string =>
  `import DOMPurify from 'dompurify'; export function C({ q }) { return Promise.resolve(${value}).then(${callback}); }`;
const MARKUP = '<p dangerouslySetInnerHTML={{ __html: html }} />';

ruleTester.run('require-sanitized-html: an async callback', requireSanitizedHtmlRule, {
  valid: [{ code: rendered('DOMPurify.sanitize(String(q))', `async (html) => ${MARKUP}`), filename: 'component.tsx' }],
  invalid: [
    rendered('q', `async (html) => ${MARKUP}`),
    rendered('DOMPurify.sanitize(q)', `function next(html) { if (q) return next(q); return ${MARKUP}; }`),
  ].map((code) => ({ code, filename: 'component.tsx', errors: [{ messageId: 'unsanitizedHtml' }] })),
});
