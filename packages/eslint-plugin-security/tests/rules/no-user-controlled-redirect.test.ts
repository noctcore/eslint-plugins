import { ruleTester } from '@noctcore/eslint-test-utils';
import { expectLinearScaling } from '@noctcore/eslint-test-utils/scaling';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { noUserControlledRedirectRule } from '../../src/rules/no-user-controlled-redirect';

const TS = 'controller.ts';
const error = { messageId: 'userControlledRedirect' } as const;

/** The trust config a NestJS OAuth controller would carry. */
const APP_URL_TRUST = {
  trustedOrigins: ['this.shared.appUrl', 'buildAuthErrorRedirect()'],
  sanitizers: ['sanitizeReturnTo'],
  trustedPaths: ['TWO_FACTOR_CHALLENGE_PATH'],
};

const raw = String.raw;

/** A handler that reads `next` from the query, exits unless `guard` fails, then runs `sink`. */
const guarded = (guard: string, sink: string): string =>
  `function h(req, res, reply) { const next = String(req.query.next); if (${guard}) return; ${sink} }`;

/** `startsWith('/')` with `//` and `/\` refused, but no tab or line break. */
const SLASH_ONLY = raw`!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')`;

/** A URL whose host (not origin) was checked, then `sink`. */
const hostChecked = (sink: string): string =>
  `function h(req, res) { const target = String(req.query.next); const host = new URL(target).hostname; if (host !== 'app.example.com') return; ${sink} }`;

/** A URL object whose origin was checked and `//` paths refused, then `change`, then the redirect. */
const originChecked = (change: string): string =>
  `const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next), ORIGIN); const ok = u.origin === ORIGIN && !u.pathname.startsWith('//'); ${change} res.redirect(ok ? u.pathname + u.search : '/'); }`;

/** A URL object whose host was checked against a list, then `change`, then the redirect. */
const hostListChecked = (change: string): string =>
  `const HOSTS = ['app.example.com']; function h(req, res) { const u = new URL(String(req.query.to)); if (!HOSTS.includes(u.hostname)) return; ${change} res.redirect(u.href); }`;

ruleTester.run('no-user-controlled-redirect', noUserControlledRedirectRule, {
  valid: [
    { code: `redirect('/login');`, filename: TS },
    {
      code: `NextResponse.redirect('https://example.com/login');`,
      filename: TS,
    },
    // Same-origin path with a runtime segment.
    { code: 'res.redirect(`/users/${id}`);', filename: TS },
    // Express two-argument form: the URL is the LAST argument, not the status.
    { code: `res.redirect(302, '/login');`, filename: TS },
    // Relative input on `new URL` inherits a trusted base's origin.
    {
      code: `NextResponse.redirect(new URL('/login', request.url));`,
      filename: TS,
      options: [{ trustedOrigins: ['request.url'] }],
    },
    // The OAuth controller shapes, once the trust vocabulary is configured.
    {
      code: [
        'class C {',
        '  a(res) { res.redirect(302, `${this.shared.appUrl}${TWO_FACTOR_CHALLENGE_PATH}`); }',
        '  b(res, flow) { res.redirect(302, `${this.shared.appUrl}${sanitizeReturnTo(flow.returnTo)}`); }',
        '  c(res, code) { res.redirect(302, buildAuthErrorRedirect(this.shared.appUrl, code)); }',
        '  d(res) { res.redirect(302, `${this.shared.appUrl}/dashboard?linked=1`); }',
        '}',
      ].join('\n'),
      filename: TS,
      options: [APP_URL_TRUST],
    },
    // A sanitizer's result on its own is a safe same-origin path.
    {
      code: 'res.redirect(sanitizeReturnTo(req.query.next));',
      filename: TS,
      options: [APP_URL_TRUST],
    },
    // TanStack Router: an options object names a route via `to`, not a location.
    {
      code: `throw redirect({ to: '/auth/login', search: { redirect: location.href } });`,
      filename: TS,
    },
    { code: `throw redirect({ to: LOGIN_PATH, search });`, filename: TS },
    // ...and a literal `href` is fine.
    {
      code: `throw redirect({ href: 'https://example.com/docs' });`,
      filename: TS,
    },
    // Not a redirect callee by default (`ctx.redirect` needs configuring).
    { code: 'ctx.redirect(url);', filename: TS },
    // A status code is not the URL in the single-argument-last shape.
    { code: `res.redirect('/done');`, filename: TS },
    // Location headers with a fixed origin.
    { code: "res.location('/login');", filename: TS },
    {
      code: "res.set('Location', `/users/${id}`).status(302).end();",
      filename: TS,
    },
    { code: "res.status(302).set('Location', '/home').end();", filename: TS },
    { code: "res.writeHead(302, { Location: '/home' });", filename: TS },
    { code: "res.set('Content-Type', contentType);", filename: TS },
    { code: "res.set({ 'Cache-Control': value });", filename: TS },
    { code: "headers.set('Location', target);", filename: TS },
    // A target whose host passed an anchored allowlist before the redirect.
    {
      code: "function go(req, res) { const target = String(req.query.next); let host = ''; try { host = new URL(target).hostname; } catch { return res.status(400).end(); } if (!/^(app|docs)\\.example\\.com$/.test(host)) return res.status(403).end(); res.redirect(target); }",
      filename: TS,
    },
    {
      code: "const HOSTS = ['app.example.com']; function go(req, res) { const target = req.query.next; const { hostname } = { hostname: '' }; const host = new URL(target).host; if (!HOSTS.includes(host)) { res.sendStatus(403); return; } const next = target; res.status(302).set('Location', String(next)).end(); }",
      filename: TS,
    },
    {
      code: "function go(req, res) { const target = req.query.next; const host = new URL(String(target)).hostname; if (host === 'app.example.com' || host === 'docs.example.com') { res.location(target).sendStatus(303); } }",
      filename: TS,
    },
    {
      code: "function go(req, res) { const target = req.query.next; const host = new URL(target).hostname; if (!/^([a-z]+\\.)?example\\.com$/.test(host)) throw new Error('host'); res.redirect(302, target); }",
      filename: TS,
    },
    // Same-site paths: one leading `/`, with `//`, `/\\`, a tab and line breaks refused.
    {
      code: "function h(req, res) { const next = String(req.query.next); if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\\\') || next.includes('\\t') || next.includes('\\n') || next.includes('\\r')) return res.redirect('/'); res.redirect(next); }",
      filename: TS,
    },
    {
      code: "function h(req, res) { const next = String(req.query.next); if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\\\') || /[\\t\\n\\r]/.test(next)) return res.end(); res.set('Location', next).sendStatus(302); }",
      filename: TS,
    },
    {
      code: "function h(req, res) { const next = req.query.next; if (!/^\\/[^\\/\\\\\\s]/.test(next)) return res.redirect('/'); res.location(next).sendStatus(302); }",
      filename: TS,
    },
    {
      code: 'function h(req, res) { const next = req.query.next; if (/^\\/[a-z0-9][\\w\\/-]*$/.test(next)) { res.writeHead(302, { Location: next }); } }',
      filename: TS,
    },
    // A table of literal destinations.
    {
      code: "const DESTINATIONS = { home: '/', billing: '/settings/billing' }; function h(req, res) { res.redirect(DESTINATIONS[req.query.to] ?? '/'); }",
      filename: TS,
    },
    {
      code: "const ROUTES = new Map([['a', '/a'], ['b', '/b']]); function h(req, res) { const target = ROUTES.get(req.query.to); res.set('Location', target).sendStatus(302); }",
      filename: TS,
    },
    // The host checked inline, and an origin compared with a `const`.
    {
      code: "const HOSTS = ['app.example.com']; function h(req, res) { const url = String(req.query.url); if (!HOSTS.includes(new URL(url).hostname)) return res.sendStatus(400); res.redirect(url); }",
      filename: TS,
    },
    // Shape: a URL resolved against a literal origin, its origin compared and `//` paths refused through a boolean.
    {
      code: "const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next), ORIGIN); const ok = u.origin === ORIGIN && !u.pathname.startsWith('//'); res.status(302).location(ok ? u.pathname + u.search : '/').end(); }",
      filename: TS,
    },
    {
      code: "const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next), ORIGIN); const ok = u.origin === ORIGIN && !u.pathname.startsWith('//'); res.writeHead(302, { Location: ok ? u.pathname + u.search : '/' }); }",
      filename: TS,
    },
    // Shape: a local-path regex with a lookahead, in a `?:` at the sink, also on a decoded value.
    {
      code: "const LOCAL = /^\\/(?![\\/\\\\])[\\x21-\\x7e]*$/; function h(req, res) { const next = String(req.query.next); res.redirect(LOCAL.test(next) ? next : '/'); }",
      filename: TS,
    },
    {
      code: "const LOCAL = /^\\/(?!\\/)[\\w\\-./?=&%]*$/; function h(req, res) { const next = decodeURIComponent(String(req.query.next)); res.redirect(LOCAL.test(next) ? next : '/'); }",
      filename: TS,
    },
    // Shape: the regex result and the target through two `const` bindings.
    {
      code: "const LOCAL = /^\\/(?!\\/|\\\\)[!-~]*$/; function h(req, res) { const next = String(req.query.next); const ok = LOCAL.test(next); const target = ok ? next : '/'; res.writeHead(302, { Location: target }); }",
      filename: TS,
    },
    // Shape: a literal origin with no path, then a value that starts with `/`.
    {
      code: "function h(req, res) { const next = String(req.query.next); const local = next.startsWith('/'); res.redirect('https://app.example.com' + (local ? next : '/')); }",
      filename: TS,
    },
    // Shape: exact membership in a module-level literal Set with an early return, then a query suffix.
    {
      code: "const TARGETS = new Set(['https://docs.example.com', '/home']); function h(req, res) { const to = String(req.query.to); if (!TARGETS.has(to)) { res.status(400).end(); return; } res.redirect(`${to}?from=login`); }",
      filename: TS,
    },
    // Shape: a URL parsed in try/catch with a literal fallback, protocol and host checked against a const list.
    {
      code: "const HOSTS = ['app.example.com', 'docs.example.com']; function h(req, res) { let u; try { u = new URL(String(req.query.to), 'https://app.example.com'); } catch { u = new URL('https://app.example.com/'); } const ok = u.protocol === 'https:' && HOSTS.includes(u.hostname); res.redirect(ok ? u.href : '/'); }",
      filename: TS,
    },
    // A host check is enough for a `Location` header a response object writes:
    // browsers refuse to follow one to a scheme other than http(s).
    {
      code: "function h(req, res) { const target = String(req.query.next); const host = new URL(target).hostname; if (host !== 'app.example.com') return; res.set('Location', target).sendStatus(302); }",
      filename: TS,
    },
    // An `origin` check pins the scheme too, so it counts at every sink.
    {
      code: "function h(req) { const target = String(req.query.next); const origin = new URL(target).origin; if (origin !== 'https://app.example.com') return; redirect(target); }",
      filename: TS,
    },
    {
      code: "function h(req) { const u = new URL(String(req.query.next)); if (u.origin !== 'https://app.example.com') return; return new Response(null, { status: 302, headers: { Location: u.href } }); }",
      filename: TS,
    },
    // A public suffix with one more literal label pinned before it.
    {
      code: 'function h(req, res) { const next = String(req.query.next); if (!/^[a-z0-9-]+\\.myapp\\.vercel\\.app$/.test(new URL(next).hostname)) return; res.redirect(next); }',
      filename: TS,
    },
    {
      code: 'function h(req, res) { const next = String(req.query.next); if (!/^[a-z0-9-]+\\.example\\.co\\.uk$/.test(new URL(next).hostname)) return; res.redirect(next); }',
      filename: TS,
    },
    // Any subdomain of example.com, and an origin with an optional subdomain.
    {
      code: 'function h(req, res) { const next = String(req.query.next); if (!/^(?:[a-z0-9-]+\\.)*example\\.com$/.test(new URL(next).hostname)) return res.status(403).end(); res.redirect(next); }',
      filename: TS,
    },
    {
      code: 'function h(req) { const next = String(req.query.next); if (!/^https:\\/\\/([a-z0-9-]+\\.)?example\\.com$/.test(new URL(next).origin)) return; redirect(next); }',
      filename: TS,
    },
    // Fixed values in the other header forms.
    { code: "res.writeHead(302, ['Location', '/home', 'Cache-Control', cache]);", filename: TS },
    { code: "res.writeHead(302, [['Location', '/home'], ['Content-Type', type]]);", filename: TS },
    { code: "res.setHeader('Location', ['/home']);", filename: TS },
    { code: "res.append('Link', link);", filename: TS },
    { code: "const L = 'Content-Type'; res.set(L, type);", filename: TS },
    {
      code: "function h(res) { const headers = { Location: '/home', 'Content-Type': type }; res.writeHead(302, headers); }",
      filename: TS,
    },
    { code: "Response.redirect('https://app.example.com/', 302);", filename: TS },
    { code: "new Response(null, { status: 302, headers: { Location: '/home' } });", filename: TS },
    // Literal text the parser keeps as a path (a tab after `/a` is dropped, leaving `/a`).
    { code: "res.redirect('/a\t' + req.query.next);", filename: TS },
  ],
  invalid: [
    // Plain user input.
    {
      code: 'redirect(searchParams.get("next"));',
      filename: TS,
      errors: [error],
    },
    { code: 'res.redirect(req.query.next);', filename: TS, errors: [error] },
    // Express two-argument form is recognised: the runtime URL in position 1 reports.
    {
      code: 'res.redirect(302, req.query.next);',
      filename: TS,
      errors: [error],
    },
    { code: 'reply.redirect(target);', filename: TS, errors: [error] },
    // The userinfo trick behind a trusted origin whose suffix is not sanitized:
    // `returnTo = "@evil.com"` makes the host evil.com.
    {
      code: 'class C { a(res, flow) { res.redirect(302, `${this.shared.appUrl}${flow.returnTo}`); } }',
      filename: TS,
      options: [APP_URL_TRUST],
      errors: [error],
    },
    // The same site with nothing configured: the origin itself is runtime.
    {
      code: 'class C { a(res) { res.redirect(302, `${this.shared.appUrl}${PATH}`); } }',
      filename: TS,
      errors: [error],
    },
    // A lone `/` then input: `//evil.com`.
    { code: 'res.redirect(`/${next}`);', filename: TS, errors: [error] },
    // TanStack Router `href` is a full location: a runtime one reports.
    {
      code: 'throw redirect({ href: search.next });',
      filename: TS,
      errors: [error],
    },
    // A configured `urlProperty` for an object-argument API.
    {
      code: 'navigate({ url: target });',
      filename: TS,
      options: [{ redirectCallees: [{ name: 'navigate', urlProperty: 'url' }] }],
      errors: [error],
    },
    // Configured callee with a numeric URL index.
    {
      code: 'ctx.redirect(301, url);',
      filename: TS,
      options: [
        {
          redirectCallees: [{ object: 'ctx', name: 'redirect', urlArgument: 1 }],
        },
      ],
      errors: [error],
    },
    // Location headers and chained receivers.
    { code: 'res.location(req.query.next);', filename: TS, errors: [error] },
    {
      code: 'res.location(String(next)).sendStatus(303);',
      filename: TS,
      errors: [error],
    },
    {
      code: "res.status(302).set('Location', String(target)).end();",
      filename: TS,
      errors: [error],
    },
    { code: "res.header('location', target);", filename: TS, errors: [error] },
    {
      code: "res.setHeader('Location', target);",
      filename: TS,
      errors: [error],
    },
    {
      code: 'response.set({ Location: target });',
      filename: TS,
      errors: [error],
    },
    {
      code: "res.writeHead(302, { 'Location': target });",
      filename: TS,
      errors: [error],
    },
    {
      code: "res.writeHead(302, 'Found', { location: target });",
      filename: TS,
      errors: [error],
    },
    {
      code: "reply.code(302).header('Location', target).send();",
      filename: TS,
      errors: [error],
    },
    {
      code: 'res.status(302).redirect(target);',
      filename: TS,
      errors: [error],
    },
    // A value read from storage or a header is still a runtime origin.
    {
      code: "async function go(res) { const row = await db.query('SELECT url FROM links'); res.location(String(row.url)).sendStatus(303); }",
      filename: TS,
      errors: [error],
    },
    // Near misses of the host allowlist.
    {
      code: 'function go(target, res) { const host = new URL(target).hostname; if (!/example\\.com$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { const host = new URL(target).hostname; if (!/^app\\.example\\.com|docs\\.example\\.com$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { const host = new URL(target).hostname; if (!/^[a-z]+\\.[a-z]+$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { const host = new URL(target).hostname; if (!/^.*\\.example\\.com$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { const host = new URL(target).hostname; if (!/^app\\.example\\.com$/.test(host)) { log(host); } res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: "function go(input, res) { let target = input; const host = new URL(target).hostname; if (!/^app\\.example\\.com$/.test(host)) return; target = input + '/x'; res.redirect(target); }",
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, other, res) { const host = new URL(other).hostname; if (!/^app\\.example\\.com$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { const host = new URL(target, base).hostname; if (!/^app\\.example\\.com$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { let host = new URL(target).hostname; host = getHost(); if (!/^app\\.example\\.com$/.test(host)) return; res.redirect(target); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function go(target, res) { res.redirect(target); const host = new URL(target).hostname; if (!/^app\\.example\\.com$/.test(host)) return; }',
      filename: TS,
      errors: [error],
    },
    // Near misses of the same-site checks.
    {
      code: "function h(req, res) { const next = String(req.query.next); if (!next.startsWith('/') || next.startsWith('//')) return res.redirect('/'); res.redirect(next); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res) { const next = req.query.next; if (!/^\\/[\\w\\/-]*$/.test(next)) return res.redirect('/'); res.redirect(next); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res) { const next = req.query.next; if (!/^\\/[^\\/\\\\]/.test(next)) return res.redirect('/'); res.redirect(next); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res) { const next = req.query.next; if (!/^\\/[a-z]?/.test(next)) return res.redirect('/'); res.redirect(next); }",
      filename: TS,
      errors: [error],
    },
    // A table that can change, or holds runtime values.
    {
      code: "const DESTINATIONS = { home: '/' }; function add(k, v) { DESTINATIONS[k] = v; } function h(req, res) { res.redirect(DESTINATIONS[req.query.to]); }",
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(req, res) { const DESTINATIONS = { back: req.query.back }; res.redirect(DESTINATIONS[req.query.to]); }',
      filename: TS,
      errors: [error],
    },
    // The inline host check must exit, and must check the URL that is used.
    {
      code: "const HOSTS = ['app.example.com']; function h(req, res) { const url = String(req.query.url); if (!HOSTS.includes(new URL(other).hostname)) return; res.redirect(url); }",
      filename: TS,
      errors: [error],
    },
    // Near misses: a non-literal origin, a missing `//` refusal, an unchanged-URL break.
    {
      code: "function h(req, res, origin: string) { const u = new URL(String(req.query.next), origin); const ok = u.origin === origin && !u.pathname.startsWith('//'); res.redirect(ok ? u.pathname + u.search : '/'); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next), ORIGIN); const ok = u.origin === ORIGIN; res.redirect(ok ? u.pathname + u.search : '/'); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next), ORIGIN); const ok = u.origin === ORIGIN && !u.pathname.startsWith('//'); u.pathname = String(req.query.p); res.redirect(ok ? u.pathname + u.search : '/'); }",
      filename: TS,
      errors: [error],
    },
    // An unanchored regex, a lookahead that lets `\\` through, a regex tested on another value.
    {
      code: "const LOCAL = /\\/(?![\\/\\\\])[\\x21-\\x7e]*/; function h(req, res) { const next = String(req.query.next); res.redirect(LOCAL.test(next) ? next : '/'); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const LOCAL = /^\\/(?!\\/)[\\x21-\\x7e]*$/; function h(req, res) { const next = String(req.query.next); res.redirect(LOCAL.test(next) ? next : '/'); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const LOCAL = /^\\/(?![\\/\\\\])[\\x21-\\x7e]*$/; function h(req, res) { const next = String(req.query.next); const ok = LOCAL.test(String(req.query.other)); res.redirect(ok ? next : '/'); }",
      filename: TS,
      errors: [error],
    },
    // The `?:` branches swapped, and a target in the wrong branch.
    {
      code: "const LOCAL = /^\\/(?![\\/\\\\])[\\x21-\\x7e]*$/; function h(req, res) { const next = String(req.query.next); res.redirect(LOCAL.test(next) ? '/' : next); }",
      filename: TS,
      errors: [error],
    },
    // An origin literal with a path or userinfo slot, and a value not checked for `/`.
    {
      code: "function h(req, res) { const next = String(req.query.next); res.redirect('https://app.example.com' + next); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res) { const next = String(req.query.next); const local = next.startsWith('/'); res.redirect('https://app.example.com' + (local ? next : '.evil.com')); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res, base: string) { const next = String(req.query.next); const local = next.startsWith('/'); res.redirect(base + (local ? next : '/')); }",
      filename: TS,
      errors: [error],
    },
    // A Set check without the early return, a mutated Set, a suffix that is not a query.
    {
      code: "const TARGETS = new Set(['/home']); function h(req, res) { const to = String(req.query.to); if (!TARGETS.has(to)) { res.status(400); } res.redirect(to); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const TARGETS = new Set(['/home']); function h(req, res) { TARGETS.add(String(req.query.x)); const to = String(req.query.to); if (!TARGETS.has(to)) return; res.redirect(to); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const TARGETS = new Set(['https://docs.example.com']); function h(req, res) { const to = String(req.query.to); if (!TARGETS.has(to)) return; res.redirect(`${to}${String(req.query.rest)}`); }",
      filename: TS,
      errors: [error],
    },
    // A host list that is not literal, and a URL written after the check.
    {
      code: "function h(req, res, hosts: string[]) { let u; try { u = new URL(String(req.query.to), 'https://app.example.com'); } catch { u = new URL('https://app.example.com/'); } const ok = u.protocol === 'https:' && hosts.includes(u.hostname); res.redirect(ok ? u.href : '/'); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const HOSTS = ['app.example.com']; function h(req, res) { let u = new URL(String(req.query.to), 'https://app.example.com'); const ok = HOSTS.includes(u.hostname); u = new URL(String(req.query.other)); res.redirect(ok ? u.href : '/'); }",
      filename: TS,
      errors: [error],
    },
    // `startsWith('/')` without refusing a tab or line break: browsers drop
    // them, so `/<tab>/evil.com` goes to evil.com through a raw header.
    {
      code: guarded(SLASH_ONLY, "res.set('Location', next).sendStatus(302);"),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(SLASH_ONLY, "res.setHeader('Location', next);"),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(SLASH_ONLY, 'res.writeHead(302, { Location: next });'),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(SLASH_ONLY, "reply.header('Location', next).code(302).send();"),
      filename: TS,
      errors: [error],
    },
    { code: guarded(SLASH_ONLY, 'res.redirect(next);'), filename: TS, errors: [error] },
    // Each of `\t`, `\n` and `\r` must be refused.
    {
      code: guarded(
        raw`${SLASH_ONLY} || next.includes('\n') || next.includes('\r')`,
        "res.set('Location', next);",
      ),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(
        raw`${SLASH_ONLY} || next.includes('\t') || next.includes('\r')`,
        "res.setHeader('Location', next);",
      ),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(
        raw`${SLASH_ONLY} || next.includes('\t') || next.includes('\n')`,
        'res.writeHead(302, { Location: next });',
      ),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(raw`${SLASH_ONLY} || /[\t\n]/.test(next)`, "reply.header('Location', next);"),
      filename: TS,
      errors: [error],
    },
    {
      code: guarded(raw`!/^\/[^\/\\]/.test(next)`, "res.set('Location', next);"),
      filename: TS,
      errors: [error],
    },
    // The bare value searched while `String(next)` was checked: an array `next` passes `includes`.
    {
      code: raw`function h(req, res) { const next = req.query.next; if (!String(next).startsWith('/') || String(next).startsWith('//') || String(next).startsWith('/\\') || next.includes('\t') || next.includes('\n') || next.includes('\r')) return; res.set('Location', next); }`,
      filename: TS,
      errors: [error],
    },
    // The URL changed after its origin or host was checked.
    {
      code: originChecked('Object.assign(u, { pathname: String(req.query.p) });'),
      filename: TS,
      errors: [error],
    },
    { code: originChecked('rewrite(u);'), filename: TS, errors: [error] },
    {
      code: originChecked("Reflect.set(u, 'pathname', String(req.query.p));"),
      filename: TS,
      errors: [error],
    },
    {
      code: originChecked('const v = u; v.pathname = String(req.query.p);'),
      filename: TS,
      errors: [error],
    },
    {
      code: hostListChecked("Object.assign(u, { hostname: 'evil.com' });"),
      filename: TS,
      errors: [error],
    },
    { code: hostListChecked('rewrite(u);'), filename: TS, errors: [error] },
    { code: hostListChecked('u.href = String(req.query.other);'), filename: TS, errors: [error] },
    // A guard in another function, or in a callback, proves nothing here.
    {
      code: raw`function check(next) { if (!/^\/[\w-]*$/.test(next)) throw new Error('next'); } function h(req, res) { const next = String(req.query.next); check(next); res.set('Location', next); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: raw`function h(req, res) { const next = String(req.query.next); [next].forEach((n) => { if (!/^\/[\w-]*$/.test(n)) throw new Error('next'); }); res.set('Location', next); }`,
      filename: TS,
      errors: [error],
    },
    // More header writes: `append`, a header name held in a binding or written
    // in another case, a computed method, Node's array forms, `setHeaders`.
    { code: "res.append('Location', req.query.next);", filename: TS, errors: [error] },
    { code: "res.status(302).append('location', target).end();", filename: TS, errors: [error] },
    { code: "res.appendHeader('Location', target);", filename: TS, errors: [error] },
    { code: "const L = 'Location'; res.set(L, target);", filename: TS, errors: [error] },
    { code: "const L = 'location'; res.setHeader(L, target);", filename: TS, errors: [error] },
    { code: "let L = 'LOCATION'; reply.header(L, target);", filename: TS, errors: [error] },
    {
      code: "const L = 'Location'; const NAME = L; res.set(NAME, target);",
      filename: TS,
      errors: [error],
    },
    { code: 'res.set(`Location`, target);', filename: TS, errors: [error] },
    { code: "res['setHeader']('Location', target);", filename: TS, errors: [error] },
    { code: "res['redirect'](target);", filename: TS, errors: [error] },
    {
      code: "const L = 'Location'; res.writeHead(302, { [L]: target });",
      filename: TS,
      errors: [error],
    },
    { code: "res.set({ ['location']: target });", filename: TS, errors: [error] },
    { code: "res.writeHead(302, ['Location', target]);", filename: TS, errors: [error] },
    {
      code: "res.writeHead(302, ['Content-Type', type, 'location', target]);",
      filename: TS,
      errors: [error],
    },
    { code: "res.writeHead(302, [['Location', target]]);", filename: TS, errors: [error] },
    {
      code: "res.writeHead(302, 'Found', [['Content-Type', type], ['Location', target]]);",
      filename: TS,
      errors: [error],
    },
    { code: "res.setHeader('Location', [target]);", filename: TS, errors: [error] },
    { code: "res.setHeaders(new Map([['Location', target]]));", filename: TS, errors: [error] },
    { code: 'res.setHeaders(new Headers({ Location: target }));', filename: TS, errors: [error] },
    // A headers holder built before the write.
    {
      code: 'function h(res) { const headers = { Location: target }; res.writeHead(302, headers); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(res) { const headers = {}; headers.Location = target; res.writeHead(302, headers); }',
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const headers = {}; headers['location'] = target; res.writeHead(302, headers); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const headers = []; headers.push('Location', target); res.writeHead(302, headers); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const headers = new Headers(); headers.set('Location', target); res.setHeaders(headers); }",
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(res) { const headers = {}; Object.assign(headers, { Location: target }); res.writeHead(302, headers); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'res.writeHead(302, Object.assign({}, base, { Location: target }));',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(res) { const extra = { Location: target }; res.writeHead(302, { ...extra }); }',
      filename: TS,
      errors: [error],
    },
    // A holder that refers to itself still ends.
    {
      code: 'function h(res) { const headers = {}; Object.assign(headers, headers, { Location: target }); res.writeHead(302, headers); }',
      filename: TS,
      errors: [error],
    },
    // A host regex must end in a literal domain of at least two labels, right
    // after `^`, a literal dot or a group ending in one: `evilexample.com` and
    // any `.com` host pass these.
    {
      code: 'function h(req, res) { const next = String(req.query.next); if (!/^[a-z0-9.-]*example\\.com$/.test(new URL(next).hostname)) return res.status(403).end(); res.redirect(next); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(req, res) { const next = String(req.query.next); const host = new URL(next).hostname; if (!/^[\\w.-]*example\\.com$/.test(host)) return; res.redirect(next); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(req, res) { const next = String(req.query.next); if (!/^[a-z0-9-]+\\.com$/.test(new URL(next).hostname)) return; res.redirect(next); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(req) { const next = String(req.query.next); if (!/^https:\\/\\/[a-z0-9.-]*example\\.com$/.test(new URL(next).origin)) return; redirect(next); }',
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res) { const next = String(req.query.next); const host = new URL(next).hostname; if (!/^[a-z]+\\.?example\\.com$/.test(host)) return; res.set('Location', next).sendStatus(302); }",
      filename: TS,
      errors: [error],
    },
    // Fetch API redirects.
    {
      code: 'const init = { status: 302, headers: { Location: target } }; new Response(null, init);',
      filename: TS,
      errors: [error],
    },
    { code: 'Response.redirect(req.query.next);', filename: TS, errors: [error] },
    {
      code: 'new Response(null, { status: 302, headers: { location: target } });',
      filename: TS,
      errors: [error],
    },
    {
      code: "new NextResponse(null, { status: 307, headers: [['Location', target]] });",
      filename: TS,
      errors: [error],
    },
    {
      code: 'new Response(null, { status: 302, headers: new Headers({ Location: target }) });',
      filename: TS,
      errors: [error],
    },
    // A host regex over a public suffix: anyone can register `evil.vercel.app`.
    ...[
      '/^[a-z0-9-]+\\.vercel\\.app$/',
      '/^[a-z0-9-]+\\.github\\.io$/',
      '/^[a-z0-9-]+\\.netlify\\.app$/',
      '/^[a-z0-9-]+\\.pages\\.dev$/',
      '/^[a-z0-9-]+\\.co\\.uk$/',
      '/^(?:[a-z0-9-]+\\.)*vercel\\.app$/',
      '/^myapp-[a-z0-9-]+\\.vercel\\.app$/',
    ].map((regex) => ({
      code: `function h(req, res) { const next = String(req.query.next);
  if (!${regex}.test(new URL(next).hostname)) return;
  res.redirect(next); }`,
      filename: TS,
      errors: [error],
    })),
    {
      code: 'function h(req) { const next = String(req.query.next); if (!/^https:\\/\\/[a-z0-9-]+\\.vercel\\.app$/.test(new URL(next).origin)) return; redirect(next); }',
      filename: TS,
      errors: [error],
    },
    // A host check (not an origin check) does not pin the scheme:
    // `javascript://app.example.com/%0aalert(1)` has that host, and a sink
    // that can hand the URL to a client-side router may run it.
    { code: hostChecked('redirect(target);'), filename: TS, errors: [error] },
    { code: hostChecked('return NextResponse.redirect(target);'), filename: TS, errors: [error] },
    { code: hostChecked('return Response.redirect(target, 302);'), filename: TS, errors: [error] },
    {
      code: hostChecked(
        'return new Response(null, { status: 302, headers: { Location: target } });',
      ),
      filename: TS,
      errors: [error],
    },
    {
      code: "const HOSTS = ['app.example.com']; function h(req) { const u = new URL(String(req.query.next)); if (!HOSTS.includes(u.hostname)) return; redirect(u.href); }",
      filename: TS,
      errors: [error],
    },
    // Literal text the URL parser shrinks to a lone `/` (or to nothing), or
    // an authority opened by extra slashes.
    { code: "res.redirect('/\t' + req.query.next);", filename: TS, errors: [error] },
    { code: 'res.redirect(`/\\n${req.query.next}`);', filename: TS, errors: [error] },
    { code: "res.redirect('\t/' + req.query.next);", filename: TS, errors: [error] },
    { code: "res.redirect(' /' + req.query.next);", filename: TS, errors: [error] },
    { code: "res.redirect(' ' + req.query.next);", filename: TS, errors: [error] },
    { code: "res.redirect('https:///' + req.query.next);", filename: TS, errors: [error] },
    { code: "res.redirect('///' + req.query.next);", filename: TS, errors: [error] },
    { code: raw`res.redirect('/\t\\' + req.query.next);`, filename: TS, errors: [error] },
  ],
});

// Relative prefixes that can still grow into a scheme.
ruleTester.run('no-user-controlled-redirect: scheme-shaped prefixes', noUserControlledRedirectRule, {
  valid: [
    // A relative prefix that does pin the origin.
    { code: 'res.redirect(`home/${x}`);', filename: TS },
    { code: 'res.redirect(`page.html?${x}`);', filename: TS },
    { code: 'res.redirect(`/home${x}`);', filename: TS },
  ],
  invalid: [
    // A relative prefix that can still grow into a scheme.
    { code: 'res.redirect(`h${x}`);', filename: TS, errors: [error] },
    { code: 'res.redirect(`java${x}`);', filename: TS, errors: [error] },
    { code: "res.redirect('h' + x);", filename: TS, errors: [error] },
    {
      code: 'NextResponse.redirect(new URL(`h${x}`, request.url));',
      filename: TS,
      options: [{ trustedOrigins: ['request.url'] }],
      errors: [error],
    },
  ],
});

// SvelteKit `redirect(status, location)` reads the location, not the status.
ruleTester.run('no-user-controlled-redirect: status-first redirect', noUserControlledRedirectRule, {
  valid: [
    // Status first, then a fixed path.
    { code: "redirect(302, '/home');", filename: TS },
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load() { redirect(303, '/login'); }",
      filename: TS,
    },
    {
      code: "import * as kit from '@sveltejs/kit'; export function load() { kit.redirect(303, '/login'); }",
      filename: TS,
    },
  ],
  invalid: [
    // SvelteKit `redirect(status, location)`.
    { code: 'redirect(302, next);', filename: TS, errors: [{ ...error, data: { url: 'next' } }] },
    { code: 'throw redirect(307, target);', filename: TS, errors: [{ ...error, data: { url: 'target' } }] },
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load({ url }) { redirect(status, url.searchParams.get('next')); }",
      filename: TS,
      errors: [{ ...error, data: { url: "url.searchParams.get('next')" } }],
    },
    {
      code: "import { redirect as go } from '@sveltejs/kit'; export function load({ url }) { go(303, url.searchParams.get('next')); }",
      filename: TS,
      errors: [{ ...error, data: { url: "url.searchParams.get('next')" } }],
    },
    // A namespace import of SvelteKit.
    {
      code: "import * as kit from '@sveltejs/kit'; export function load() { kit.redirect(303, target); }",
      filename: TS,
      errors: [{ ...error, data: { url: 'target' } }],
    },
    {
      code: "import * as kit from '@sveltejs/kit'; export function load() { kit.redirect(status, target); }",
      filename: TS,
      errors: [{ ...error, data: { url: 'target' } }],
    },
    // The one-argument form is still read at argument 0.
    { code: 'redirect(target);', filename: TS, errors: [error] },
  ],
});

// Conditional holders, Fetch `Response` header writes and rarer holder forms.
ruleTester.run('no-user-controlled-redirect: headers holders', noUserControlledRedirectRule, {
  valid: [
    // A fixed Location in either branch of a conditional holder.
    { code: "res.writeHead(302, c ? { Location: '/home' } : {});", filename: TS },
    { code: "const hd = c && { Location: '/home' }; res.writeHead(302, hd);", filename: TS },
    // A Fetch response with a fixed Location, or a header that is not Location.
    {
      code: "function GET() { const r = new Response(null, { status: 302 }); r.headers.set('Location', '/home'); return r; }",
      filename: TS,
    },
    {
      code: "function GET() { const r = NextResponse.next(); r.headers.set('Content-Type', type); return r; }",
      filename: TS,
    },
    {
      code: "function GET() { const { headers } = new Response(null, { status: 302 }); headers.set('Content-Type', type); }",
      filename: TS,
    },
    // A Headers object that never reaches a response.
    { code: "const h = new Headers(); h.set('Location', target);", filename: TS },
    // Rarer holder forms with a fixed value.
    { code: "const hd = {}; Reflect.set(hd, 'Location', '/home'); res.writeHead(302, hd);", filename: TS },
    { code: "res.writeHead(302, Object.fromEntries([['Location', '/home']]));", filename: TS },
    { code: "res.writeHead(302, { get Location() { return '/home'; } });", filename: TS },
    { code: "res.writeHead(302, { Location: '/home' }, undefined);", filename: TS },
    { code: "Response.json({}, { status: 302, headers: { Location: '/home' } });", filename: TS },
    { code: "res.setHeader('X-' + 'Loc', target);", filename: TS },
    // A setter is not a value the header is sent with.
    { code: "res.writeHead(302, { set Location(v) { log(v); }, Location: '/home' });", filename: TS },
  ],
  invalid: [
    // Conditional or logical header holders.
    {
      code: 'function h(req, res) { const next = req.query.next; res.writeHead(302, req.query.a ? { Location: next } : {}); }',
      filename: TS,
      errors: [error],
    },
    {
      code: 'function h(req, res) { const next = req.query.next; const hd = req.query.a && { Location: next }; res.writeHead(302, hd); }',
      filename: TS,
      errors: [error],
    },
    { code: 'res.set(c || { Location: target });', filename: TS, errors: [error] },
    { code: 'res.writeHead(302, hd ?? { Location: target });', filename: TS, errors: [error] },
    // `headers.set('Location', x)` on a Fetch response.
    {
      code: "function GET(req) { const next = new URL(req.url).searchParams.get('next'); const r = new Response(null, { status: 302 }); r.headers.set('Location', next); return r; }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function middleware(req) { const r = NextResponse.next(); r.headers.set('Location', next); return r; }",
      filename: TS,
      errors: [error],
    },
    {
      code: "const response = NextResponse.next(); response.headers.set('location', target);",
      filename: TS,
      errors: [error],
    },
    {
      code: "const r = Response.json({}); r.headers.append('Location', target);",
      filename: TS,
      errors: [error],
    },
    // The headers of a Fetch response, moved off it first.
    {
      code: "function GET() { const r = new Response(null, { status: 302 }); const h = r.headers; h.set('Location', target); return r; }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function GET() { const r = new Response(null, { status: 302 }); const { headers } = r; headers.set('Location', target); return r; }",
      filename: TS,
      errors: [error],
    },
    // Alias writes.
    {
      code: 'function h(res) { const hd = {}; const a = hd; a.Location = target; res.writeHead(302, hd); }',
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const hd = new Map(); const a = hd; a.set('Location', target); res.setHeaders(hd); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h() { const hd = new Headers(); const a = hd; a.set('Location', target); return new Response(null, { status: 302, headers: hd }); }",
      filename: TS,
      errors: [error],
    },
    // `Reflect.set`, `Object.defineProperty`, index writes, `Object.fromEntries`, a getter.
    {
      code: "function h(res) { const hd = {}; Reflect.set(hd, 'Location', target); res.writeHead(302, hd); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const hd = {}; Object.defineProperty(hd, 'Location', { value: target }); res.writeHead(302, hd); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const hd = {}; Object.defineProperty(hd, 'location', { get: () => target }); res.writeHead(302, hd); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(res) { const hd = []; hd[0] = ['Location', target]; res.writeHead(302, hd); }",
      filename: TS,
      errors: [error],
    },
    { code: "res.writeHead(302, Object.fromEntries([['Location', target]]));", filename: TS, errors: [error] },
    { code: 'res.writeHead(302, { get Location() { return target; } });', filename: TS, errors: [error] },
    // A quoted or computed `headers` key, `Response.json` and `NextResponse.json`.
    {
      code: "new Response(null, { status: 302, 'headers': { Location: target } });",
      filename: TS,
      errors: [error],
    },
    {
      code: "new Response(null, { status: 302, ['headers']: { Location: target } });",
      filename: TS,
      errors: [error],
    },
    {
      code: 'Response.json({}, { status: 302, headers: { Location: target } });',
      filename: TS,
      errors: [error],
    },
    {
      code: 'NextResponse.json({}, { status: 302, headers: { Location: target } });',
      filename: TS,
      errors: [error],
    },
    // Headers before a trailing argument, a header name built from pieces.
    { code: 'res.writeHead(302, { Location: target }, undefined);', filename: TS, errors: [error] },
    { code: "res.setHeader('Loc' + 'ation', target);", filename: TS, errors: [error] },
    { code: "res.setHeader(`Loc${'ation'}`, target);", filename: TS, errors: [error] },
  ],
});

/** `n` alias swaps between two bindings, the shape that made the walk exponential. */
const cyclic = (first: string, n: number, sink: string): string =>
  `function h(req, res) { let p = ${first}; let q = p; ${'q = p; p = q; '.repeat(n)}${sink} }`;

// SvelteKit targets at argument 0, header names that can still be Location,
// relative prefixes no origin moving scheme starts with, and cyclic aliases.
ruleTester.run('no-user-controlled-redirect: kit targets, header names, prefixes', noUserControlledRedirectRule, {
  valid: [
    // A relative prefix no scheme that leaves the origin starts with.
    { code: 'res.redirect(`page${x}`);', filename: TS },
    { code: "res.redirect('users' + req.query.id);", filename: TS },
    { code: 'res.redirect(`api${req.query.p}`);', filename: TS },
    { code: 'res.redirect(`Profile.${req.query.tab}`);', filename: TS },
    {
      code: 'NextResponse.redirect(new URL(`settings${x}`, request.url));',
      filename: TS,
      options: [{ trustedOrigins: ['request.url'] }],
    },
    // A header name that cannot become Location, fixed or with a runtime piece.
    { code: "res.set('X-' + n, req.query.u);", filename: TS },
    { code: 'res.set(`Content-${n}`, req.query.u);', filename: TS },
    // A kit call with a fixed target in either position.
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load() { throw redirect('/login'); }",
      filename: TS,
    },
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load() { throw redirect('/login', 302); }",
      filename: TS,
    },
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load({ url }) { throw redirect(status, '/login'); }",
      filename: TS,
    },
    // A cyclic alias of a fixed name or holder stays quiet.
    { code: cyclic("'X-Trace'", 40, 'res.set(p, req.query.u);'), filename: TS },
    { code: cyclic('{}', 40, "p.Location = '/home'; res.set(p);"), filename: TS },
  ],
  invalid: [
    // A kit call with one argument or a number literal second names the target first.
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load({ url }) { const next = url.searchParams.get('next'); throw redirect(next); }",
      filename: TS,
      errors: [{ ...error, data: { url: 'next' } }],
    },
    {
      code: "import { redirect } from '@sveltejs/kit'; export function load({ url }) { throw redirect(url.searchParams.get('next'), 302); }",
      filename: TS,
      errors: [{ ...error, data: { url: "url.searchParams.get('next')" } }],
    },
    {
      code: "import { redirect as go } from '@sveltejs/kit'; export function load({ url }) { go(url.searchParams.get('next')); }",
      filename: TS,
      errors: [{ ...error, data: { url: "url.searchParams.get('next')" } }],
    },
    {
      code: "import * as kit from '@sveltejs/kit'; export function load() { kit.redirect(target); }",
      filename: TS,
      errors: [{ ...error, data: { url: 'target' } }],
    },
    {
      code: "import * as kit from '@sveltejs/kit'; export function load() { kit.redirect(target, 307); }",
      filename: TS,
      errors: [{ ...error, data: { url: 'target' } }],
    },
    // A header name a runtime piece can finish into Location.
    { code: "res.set('Loc' + n, req.query.u);", filename: TS, errors: [error] },
    { code: 'res.setHeader(`loc${n}`, req.query.u);', filename: TS, errors: [error] },
    { code: "res.header(n + 'ation', req.query.u);", filename: TS, errors: [error] },
    { code: "res.set({ ['Loc' + n]: req.query.u });", filename: TS, errors: [error] },
    // A header name joined from more than 16 possible texts.
    {
      code: "function h(req, res) { let a = 'L'; if (c) a = 'l'; let b = 'o'; if (c) b = 'O'; let d = 'c'; if (c) d = 'C'; let e = 'a'; if (c) e = 'A'; let f = 'tion'; if (c) f = 'TION'; res.set(a + b + d + e + f, req.query.u); }",
      filename: TS,
      errors: [error],
    },
    // A relative prefix that can still grow into a scheme that leaves the origin, in any case.
    { code: 'res.redirect(`ht${x}`);', filename: TS, errors: [error] },
    { code: 'res.redirect(`dat${x}`);', filename: TS, errors: [error] },
    { code: "res.redirect('vb' + x);", filename: TS, errors: [error] },
    { code: 'res.redirect(`File${x}`);', filename: TS, errors: [error] },
    { code: 'res.redirect(`JAVASCRIPT${x}`);', filename: TS, errors: [error] },
    { code: 'res.redirect(`view-sou${x}`);', filename: TS, errors: [error] },
    { code: 'res.redirect(`w${x}`);', filename: TS, errors: [error] },
    // A cyclic alias of a Location name or holder is still read, and read once.
    { code: cyclic("'Location'", 40, 'res.set(p, req.query.u);'), filename: TS, errors: [error] },
    { code: cyclic('{}', 40, 'p.Location = req.query.u; res.set(p);'), filename: TS, errors: [error] },
    { code: cyclic('{}', 40, 'q.Location = req.query.u; res.writeHead(302, p);'), filename: TS, errors: [error] },
  ],
});

/**
 * A header name passed down six `const` aliases into `N`, then written into
 * `N` again straight from `V`. `wrap` dresses each link (a template, a `+ ''`).
 */
const aliasChain = (name: string, sink: string, wrap = (link: string): string => link): string => {
  const links = [6, 5, 4, 3, 2, 1].map((i) => `const c${i} = ${wrap(i === 6 ? 'V' : `c${i + 1}`)};`).join(' ');
  return `function h(req, res) { const L = '${name}'; const V = L; ${links} let N = c1; N = V; ${sink} }`;
};
/** `a0` set to `name`, then `n` aliases each set to the one before. */
const longAliases = (name: string, n: number, sink: string): string =>
  `function h(req, res) { const a0 = '${name}'; ${Array.from({ length: n }, (_, i) => `const a${i + 1} = a${i};`).join(' ')} ${sink.replaceAll('NAME', `a${n}`)} }`;

// A header name read through a long alias chain is the same name however
// deep the binding was first met.
ruleTester.run('no-user-controlled-redirect: long alias chains', noUserControlledRedirectRule, {
  valid: [
    { code: aliasChain('X-Trace', 'res.set(N, req.query.x);'), filename: TS },
    { code: aliasChain('X-Trace', 'res.writeHead(302, { [N]: req.query.x });'), filename: TS },
    { code: aliasChain('X-Trace', 'res.set(N, req.query.x);', (link) => `\`\${${link}}\``), filename: TS },
    { code: longAliases('X-Trace', 100, 'res.set(NAME, req.query.x);'), filename: TS },
  ],
  invalid: [
    { code: aliasChain('Location', 'res.set(N, req.query.x);'), filename: TS, errors: [error] },
    { code: aliasChain('Location', 'res.writeHead(302, { [N]: req.query.x });'), filename: TS, errors: [error] },
    { code: aliasChain('Location', 'res.set(N, req.query.x);', (link) => `\`\${${link}}\``), filename: TS, errors: [error] },
    { code: aliasChain('Location', 'res.set(N, req.query.x);', (link) => `${link} + ''`), filename: TS, errors: [error] },
    {
      code: aliasChain('Location', 'res.writeHead(302, { [N]: req.query.x });', (link) => `\`\${${link}}\``),
      filename: TS,
      errors: [error],
    },
    { code: aliasChain('Location', 'res.setHeader(`${N}`, req.query.x);'), filename: TS, errors: [error] },
    { code: aliasChain('Loc', "res.set(N + 'ation', req.query.x);", (link) => `${link} + ''`), filename: TS, errors: [error] },
    { code: longAliases('Location', 100, 'res.set(NAME, req.query.x);'), filename: TS, errors: [error] },
    // Past 256 aliases in one chain the name may be anything.
    { code: longAliases('Location', 300, 'res.set(NAME, req.query.x);'), filename: TS, errors: [error] },
  ],
});

// Relative text that can still grow into a scheme an operating system
// protocol handler opens.
ruleTester.run('no-user-controlled-redirect: protocol handler schemes', noUserControlledRedirectRule, {
  valid: [
    { code: 'res.redirect(`docs${req.query.p}`);', filename: TS },
    { code: 'res.redirect(`about${req.query.p}`);', filename: TS },
    ...['page', 'users', 'items', 'msx', 'steamy'].map((prefix) => ({
      code: `res.redirect(\`${prefix}\${req.query.p}\`);`,
      filename: TS,
    })),
  ],
  invalid: [
    ...['m', 'ms', 'ms-', 'MS-MSDT', 'ms-officecmd', 'se', 'search', 'search-m', 'vscode', 'itms-', 'mk', 'hc', 'mhtml'].map((prefix) => ({
      code: `res.redirect(\`${prefix}\${req.query.p}\`);`,
      filename: TS,
      errors: [error],
    })),
    // Application handlers, and every scheme of the `ms-` family.
    ...['steam', 'zoommtg', 'zoom', 'jnlp', 'microsoft-edge', 'micro', 'ms-teams', 'ms-new-handler', 'slack', 'mailto', 'Disc'].map((prefix) => ({
      code: `res.redirect(\`${prefix}\${req.query.p}\`);`,
      filename: TS,
      errors: [error],
    })),
    { code: "res.redirect('ms-' + req.query.p);", filename: TS, errors: [error] },
    { code: "res.set('Location', `ms-${req.query.p}`);", filename: TS, errors: [error] },
  ],
});

/** `r` and `x2` alias each other, `x2` is also `Location` and `r` is `x2` joined with more text. */
const joinCycle = (start: string, join: string, sink: string): string =>
  `function h(req, res) { let r = ${start}; let x2 = r; x2 = 'Location'; r = ${join}; ${sink} }`;

// Bindings in a cycle that joins text: each keeps the shapes it can take,
// whichever binding the sink reads first.
ruleTester.run('no-user-controlled-redirect: cycles with joins', noUserControlledRedirectRule, {
  valid: [
    {
      code: "function h(req, res) { let r = ''; let x2 = r; x2 = 'X-Trace'; r = x2 + '-B'; let N = r; N = x2; res.set(N, req.query.x); }",
      filename: TS,
    },
    { code: joinCycle("''", "x2 + '-B'", 'res.set(r, req.query.x);'), filename: TS },
  ],
  invalid: [
    { code: joinCycle("''", "x2 + '-B'", 'let N = r; N = x2; res.set(N, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("''", "x2 + '-B'", 'let N = x2; N = r; res.set(N, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("'X-'", "x2 + 'Y'", 'let N = r; N = x2; res.set(N, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("'X-'", "x2 + 'Y'", 'let N = x2; N = r; res.set(N, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("''", "x2 + '-B'", 'res.set(r + x2, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("''", "x2 + '-B'", 'res.set(`${r}${x2}`, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("''", "x2 + '-B'", 'res.writeHead(302, { [r + x2]: req.query.x });'), filename: TS, errors: [error] },
    // A cycle of three bindings, each joined onto the next.
    {
      code: "function h(req, res) { let a = ''; let b = a; let c = b; c = 'Location'; a = c + '-B'; b = a + '-C'; let N = a; N = b; N = c; res.set(N, req.query.x); }",
      filename: TS,
      errors: [error],
    },
    {
      code: "function h(req, res) { let a = ''; let b = a; let c = b; c = 'Location'; a = c + '-B'; b = a + '-C'; res.set(a + c, req.query.x); }",
      filename: TS,
      errors: [error],
    },
    // A template join.
    { code: joinCycle("''", '`${x2}-B`', 'let N = r; N = x2; res.set(N, req.query.x);'), filename: TS, errors: [error] },
    { code: joinCycle("''", '`${x2}-B`', 'res.set(`${r}${x2}`, req.query.x);'), filename: TS, errors: [error] },
  ],
});

/** `body` in a handler, with the two `[first, second]` writes in the order given. */
const ordered = (head: string, writes: readonly [string, string], tail: string, swap: boolean): string =>
  `function h(req, res) { ${head} ${(swap ? [writes[1], writes[0]] : writes).join(' ')} ${tail} }`;
/** Both write orders of one shape. */
const bothOrders = (head: string, writes: readonly [string, string], tail: string): string[] => [
  ordered(head, writes, tail, false),
  ordered(head, writes, tail, true),
];

// A cycle is computed to a fixed point: a binding read twice from inside its
// own cycle keeps its shapes, so the answer does not depend on write order.
ruleTester.run('no-user-controlled-redirect: cycles at a fixed point', noUserControlledRedirectRule, {
  valid: [
    // Cycles whose names can never be Location stay quiet, however they grow.
    ...bothOrders("let a = 'X-Trace'; let b = ''; a = 'X-Trace' + b;", ["b = a + '-';", 'b = a;'], 'res.set(b, req.query.x);'),
    ...bothOrders("let a = 'X'; let b = ''; let c = ''; a = 'X-Trace' + c;", ["b = a + '-';", 'b = a;'], 'c = b + "-"; c = b; res.set(c, req.query.x);'),
    "function h(req, res) { let h = 'X-Trace'; h = h + '-1'; res.set(h, req.query.x); }",
    "function h(req, res) { let h = 'X-Trace'; h = `${h}-${h}`; res.writeHead(302, { [h]: req.query.x }); }",
    // A name that is runtime as a whole, also through a cycle, is still not read.
    'function h(req, res) { let a = req.query.n; let b = a; a = b; res.set(b, req.query.x); }',
  ].map((code) => ({ code, filename: TS })),
  invalid: [
    ...bothOrders("let a = 'X'; let b = ''; a = 'Location' + b;", ["b = a + '-';", 'b = a;'], 'res.set(b, req.query.x);'),
    ...bothOrders("let a = 'X'; let b = ''; a = 'Location' + b;", ["b = a + '-';", 'b = a;'], 'res.writeHead(302, { [b]: req.query.x });'),
    ...bothOrders("let a = 'X'; let b = ''; a = 'Location' + b;", ["b = a + '-';", 'b = a;'], 'res.setHeader(b, req.query.x);'),
    ...bothOrders("let a = 'X'; let b = ''; a = 'Location' + b;", ["b = 'Y' + a;", 'b = a;'], 'res.set(b, req.query.x);'),
    ...bothOrders("let a = 'X'; let b = ''; a = b; a = 'Location';", ["b = a + '-';", 'b = a;'], 'res.set(b, req.query.x);'),
    ...bothOrders("let a = 'X'; let b = ''; a = 'Location'; a = b;", ["b = a + '-';", 'b = a;'], 'res.set(b, req.query.x);'),
    ...bothOrders(
      "let name = 'Location'; let prefix = ''; name = prefix + name;",
      ["prefix = name + '-';", 'prefix = name;'],
      'res.set(prefix, req.query.x);',
    ),
    ...bothOrders("let v0 = 'X'; let v1 = ''; v0 = `Location${v1}`;", ['v1 = `Y${v0}`;', 'v1 = v0;'], 'res.set(v1, req.query.x);'),
    // A cycle of three bindings, each aliased and joined onto the next.
    ...bothOrders(
      "let a = 'X'; let b = ''; let c = ''; a = 'Location' + c;",
      ["b = a + '-';", 'b = a;'],
      "c = b + '-'; c = b; res.set(c, req.query.x);",
    ),
    ...bothOrders(
      "let a = 'X'; let b = ''; let c = ''; a = 'Location' + c;",
      ["b = a + '-';", 'b = a;'],
      "c = b; c = b + '-'; res.writeHead(302, { [c]: req.query.x });",
    ),
    // Nested cycles: one feeding another, and two sharing a binding.
    ...bothOrders(
      "let a = 'X'; let b = ''; a = 'Location' + b; b = a + '-'; b = a; let c = ''; let d = '';",
      ["c = d + '-';", 'c = d;'],
      'd = c; d = a; res.set(d, req.query.x);',
    ),
    ...bothOrders(
      "let a = ''; let b = ''; let c = ''; a = b + '-'; a = b; c = b + '-';",
      ['b = a;', 'b = c;'],
      "c = 'Location'; res.set(a, req.query.x);",
    ),
    // A cycle that grows past 16 shapes that can still be Location may be anything.
    "function h(req, res) { let a = 'L'; a = a + n; res.set(a, req.query.x); }",
    "function h(req, res) { let a = 'Loc'; a = a + 'ation'; res.set(a, req.query.x); }",
  ].map((code) => ({ code, filename: TS, errors: [error] })),
});

/** A run of `n` runtime pieces in a template. */
const pieces = (n: number): string => '${x}'.repeat(n);

// A run of runtime pieces is one runtime piece, so a cycle that keeps adding
// them settles and the name is matched in bounded time.
const pieceRuns: readonly { readonly body: string; readonly reports: boolean }[] = [
  { body: "let v1 = 'Loc'; v1 = x + x + x + v1; res.setHeader(v1, x);", reports: false },
  { body: "let v1 = 'Location'; v1 = x + x + v1; res.setHeader(v1, x);", reports: true },
  { body: `res.set(\`${pieces(28)}L\`, x);`, reports: false },
  { body: `res.set(\`${pieces(28)}n\`, x);`, reports: true },
  { body: "let v = 'Loc'; v = x + v; res.set(v, x);", reports: false },
  { body: "let v = 'Lo'; v = x + v + x; res.set(v, x);", reports: true },
  { body: `let v = 'ation'; v = \`${pieces(3)}\${v}\`; res.writeHead(302, { [v]: x });`, reports: true },
];

ruleTester.run('no-user-controlled-redirect: runs of runtime pieces', noUserControlledRedirectRule, {
  valid: pieceRuns
    .filter((item) => !item.reports)
    .map((item) => ({ code: `function h(req, res) { const x = req.query.x; ${item.body} }`, filename: TS })),
  invalid: pieceRuns
    .filter((item) => item.reports)
    .map((item) => ({ code: `function h(req, res) { const x = req.query.x; ${item.body} }`, filename: TS, errors: [error] })),
});

describe('no-user-controlled-redirect: runs of runtime pieces stay fast', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ plugins: { s: { rules: { redirect: noUserControlledRedirectRule } } }, rules: { 's/redirect': 'error' } }];
  for (const item of pieceRuns) {
    it(item.body, () => {
      const messages = linter.verify(`function h(req, res) { const x = req.query.x; ${item.body} }`, config as never);
      expect(messages.filter((message) => message.ruleId !== null).length > 0).toBe(item.reports);
    });
  }

  it(
    'scales linearly as a header name gains runtime pieces',
    () => {
      // The three guarded shapes: a template name, the same inside a cycle, and a `+` chain in a
      // cycle (kept shorter: a long chain nests the AST and overflows the visitor's stack).
      const sources = (count: number) => [
        `function h(req, res) { const x = req.query.x; res.set(\`${pieces(count)}n\`, x); }`,
        `function h(req, res) { const x = req.query.x; let v = 'ation'; v = \`${pieces(count)}\${v}\`; res.writeHead(302, { [v]: x }); }`,
        `function h(req, res) { const x = req.query.x; let v = 'Lo'; v = ${'x + '.repeat(count / 32)}v; res.set(v, x); }`,
      ];
      expectLinearScaling(sources(4000), sources(32_000), (code) => {
        for (const source of code) {
          linter.verify(source, config as never);
        }
      });
    },
    60_000,
  );
});

/** Declarations shared by the cases below: a local-path regex, allowlists and small helpers. */
const CARRY = raw`const LOCAL = /^\/(?![\/\\])[\x21-\x7e]*$/; const ALLOWED = ['/a', '/b']; const WORD = /^[a-z]+$/;
function forward(v) { return v; }
function pick(a, b) { return b; }
function first(a, b) { return a; }
function trim(v) { return v.trim(); }
function rewrite(v) { v = '/ok'; return v; }
function withDefault(v = '/ok') { return v; }
let later = (v) => v; later = (v) => '/ok';
`;

/** A handler that reads `x` from the query and runs `body`. */
const carried = (body: string): string => `${CARRY}function h(req, res) { const x = String(req.query.next); ${body} }`;

/** A check on `read` that exits unless it passed, then a redirect to `x`. */
const checkedOn = (decl: string, read: string): string =>
  carried(`${decl} if (!LOCAL.test(${read})) return; res.redirect(x);`);

ruleTester.run('no-user-controlled-redirect: a check on a value that holds the target', noUserControlledRedirectRule, {
  valid: [
    // The checked value is the target itself, moved exactly.
    { code: checkedOn('const relay = x;', 'relay'), filename: TS },
    { code: checkedOn('const r1 = x; const relay = r1;', 'relay'), filename: TS },
    { code: checkedOn('', 'forward(x)'), filename: TS },
    { code: checkedOn('', `pick('/a', x)`), filename: TS },
    { code: checkedOn('const same = (v) => v;', 'same(x)'), filename: TS },
    { code: checkedOn('const holder = { value: x };', 'holder.value'), filename: TS },
    { code: checkedOn('const items = [x];', 'items[0]'), filename: TS },
    { code: checkedOn('const { value: picked } = { value: x };', 'picked'), filename: TS },
    { code: checkedOn('const [picked] = [x];', 'picked'), filename: TS },
    { code: checkedOn('const relay = x as string;', 'relay!'), filename: TS },
    { code: checkedOn('const relay = x;', 'String(relay)'), filename: TS },
    // Every kind of check reads the carrier the same way.
    { code: carried(`const relay = x; if (!ALLOWED.includes(relay)) return; res.redirect(x);`), filename: TS },
    { code: carried(`const relay = x; if (relay !== '/a' && relay !== '/b') return; res.redirect(x);`), filename: TS },
    { code: carried(`const relay = x; res.setHeader('Location', LOCAL.test(relay) ? x : '/');`), filename: TS },
    { code: carried(`[x].forEach((relay) => { res.setHeader('Location', LOCAL.test(relay) ? x : '/'); });`), filename: TS },
    {
      code: carried(
        raw`const relay = x; if (!relay.startsWith('/') || relay.startsWith('//') || relay.startsWith('/\\') || /[\t\n\r]/.test(relay)) return; res.redirect(x);`,
      ),
      filename: TS,
    },
    // A parameter that is never written is as fixed as a `const`.
    { code: `${CARRY}function h(res, x) { const relay = x; if (!LOCAL.test(relay)) return; res.redirect(x); }`, filename: TS },
    // A bare `startsWith` on the carrier throws unless the value is a string, so its bare `includes` counts.
    {
      code: `${CARRY}function h(req, res) { const x = req.query.next; const relay = x; if (!relay.startsWith('/') || relay.startsWith('//') || relay.startsWith('/\\\\') || relay.includes('\\t') || relay.includes('\\n') || relay.includes('\\r')) return; res.redirect(x); }`,
      filename: TS,
    },
  ],
  invalid: [
    // The value was taken, then the target changed: the check is about the old value.
    {
      code: `${CARRY}function h(req, res) { let x = String(req.query.next); const relay = x; x = String(req.query.other); if (!LOCAL.test(relay)) return; res.redirect(x); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `${CARRY}function h(req, res, x) { const relay = x; x = String(req.query.other); if (!LOCAL.test(relay)) return; res.redirect(x); }`,
      filename: TS,
      errors: [error],
    },
    // A `var` read above its initializer is `undefined`, which a word regex accepts.
    {
      code: `${CARRY}function h(req, res) { const relay = x; var x = String(req.query.next); if (!WORD.test(relay)) return; res.redirect(x); }`,
      filename: TS,
      errors: [error],
    },
    // A helper that returns another parameter, changes the value, or may be another function.
    { code: checkedOn('', `pick(x, '/a')`), filename: TS, errors: [error] },
    { code: checkedOn('', `first('/a', x)`), filename: TS, errors: [error] },
    { code: checkedOn('', 'trim(x)'), filename: TS, errors: [error] },
    { code: checkedOn('', 'rewrite(x)'), filename: TS, errors: [error] },
    { code: checkedOn('', 'withDefault(x)'), filename: TS, errors: [error] },
    { code: checkedOn('', 'later(x)'), filename: TS, errors: [error] },
    { code: checkedOn('', 'imported(x)'), filename: TS, errors: [error] },
    // A cast peeled over a call or a member is another value.
    { code: checkedOn('', '(x as any)()'), filename: TS, errors: [error] },
    { code: checkedOn('', '(x as any).y'), filename: TS, errors: [error] },
    // A holder that is written, read by a runtime key, or filled from elsewhere.
    { code: checkedOn(`const holder = { value: x }; holder.value = '/a';`, 'holder.value'), filename: TS, errors: [error] },
    { code: checkedOn(`const holder = { value: x }; Object.assign(holder, { value: '/a' });`, 'holder.value'), filename: TS, errors: [error] },
    { code: checkedOn(`const holder = { value: x }; const k = String(req.query.k);`, 'holder[k]'), filename: TS, errors: [error] },
    { code: checkedOn(`const holder = { value: '/a', other: x };`, 'holder.value'), filename: TS, errors: [error] },
    { code: checkedOn(`let holder = { value: x }; holder = { value: '/a' };`, 'holder.value'), filename: TS, errors: [error] },
    { code: checkedOn(`const holder = { __proto__: { value: '/a' }, value: x };`, 'holder.value'), filename: TS, errors: [error] },
    { code: checkedOn(`const holder = { value: x, ...req.query };`, 'holder.value'), filename: TS, errors: [error] },
    { code: checkedOn(`const holder = { box: { value: x } }; const b = holder.box; b.value = '/a';`, 'holder.box.value'), filename: TS, errors: [error] },
    { code: checkedOn(`const items = [x]; items[0] = '/a';`, 'items[0]'), filename: TS, errors: [error] },
    { code: checkedOn(`const items = [x]; items.unshift('/a');`, 'items[0]'), filename: TS, errors: [error] },
    { code: checkedOn(`const items = ['/a', x];`, 'items[0]'), filename: TS, errors: [error] },
    // A destructuring default, or another key.
    { code: checkedOn(`const { missing: picked = '/a' } = { value: x };`, 'picked'), filename: TS, errors: [error] },
    { code: checkedOn(`const { value: picked = '/a' } = { value: x };`, 'picked'), filename: TS, errors: [error] },
    { code: checkedOn(`const { other: picked } = { value: x, other: '/a' };`, 'picked'), filename: TS, errors: [error] },
    // A binding written again, a branch, or a value derived from the target.
    { code: checkedOn(`let relay = x; relay = '/a';`, 'relay'), filename: TS, errors: [error] },
    { code: checkedOn(`const relay = req.query.k ? x : '/a';`, 'relay'), filename: TS, errors: [error] },
    { code: checkedOn(`const relay = x || '/a';`, 'relay'), filename: TS, errors: [error] },
    { code: checkedOn(`const y = String(req.query.other); const relay = y;`, 'relay'), filename: TS, errors: [error] },
    // A chain past the number of moves the rule follows is unknown.
    {
      code: checkedOn(
        'const a1 = x; const a2 = a1; const a3 = a2; const a4 = a3; const a5 = a4; const a6 = a5; const a7 = a6; const a8 = a7; const a9 = a8; const a10 = a9;',
        'a10',
      ),
      filename: TS,
      errors: [error],
    },
    // A callback that receives another value, two values, a second parameter, or is passed by name.
    {
      code: carried(`const y = String(req.query.other); [y].forEach((relay) => { res.setHeader('Location', LOCAL.test(relay) ? x : '/'); });`),
      filename: TS,
      errors: [error],
    },
    {
      code: carried(`const y = String(req.query.other); [y, x].forEach((relay) => { if (!LOCAL.test(relay)) return; res.redirect(x); });`),
      filename: TS,
      errors: [error],
    },
    { code: carried(`[x].forEach((relay, i) => { if (!LOCAL.test(relay)) return; res.redirect(x); });`), filename: TS, errors: [error] },
    {
      code: carried(`const cb = (relay) => { if (!LOCAL.test(relay)) return; res.redirect(x); }; [x].forEach(cb); [String(req.query.other)].forEach(cb);`),
      filename: TS,
      errors: [error],
    },
    // The checked array changes after the check, directly or through the carrier.
    {
      code: `${CARRY}function h(req, res) { const x = req.query.next; const relay = x; if (!LOCAL.test(relay)) return; relay.push('//evil.example'); res.redirect(x); }`,
      filename: TS,
      errors: [error],
    },
    // A bare `includes` on the carrier of a value that may be an array compares whole elements.
    {
      code: `${CARRY}function h(req, res) { const x = req.query.next; const relay = x; if (!String(x).startsWith('/') || String(x).startsWith('//') || String(x).startsWith('/\\\\') || relay.includes('\\t') || relay.includes('\\n') || relay.includes('\\r')) return; res.redirect(x); }`,
      filename: TS,
      errors: [error],
    },
    // A check in another function, in another `case`, or in a loop body before the redirect.
    { code: carried(`const relay = x; function check() { if (!LOCAL.test(relay)) return; } check(); res.redirect(x);`), filename: TS, errors: [error] },
    {
      code: carried(`const relay = x; switch (req.query.k) { case 'a': if (!LOCAL.test(relay)) return; break; default: res.redirect(x); }`),
      filename: TS,
      errors: [error],
    },
    { code: carried(`const relay = x; for (const k of [1]) { if (!LOCAL.test(relay)) continue; } res.redirect(x);`), filename: TS, errors: [error] },
    // A name or a type is not a check.
    { code: carried(`if (!isSafeUrl(x)) return; res.redirect(x);`), filename: TS, errors: [error] },
    { code: `${CARRY}function h(req, res) { const x: SafePath = req.query.next; res.redirect(x); }`, filename: TS, errors: [error] },
  ],
});

/** A handler whose `ok` holds the result of a local-path check on `x`, then `body`. */
const resultOf = (body: string): string => carried(`const ok = LOCAL.test(x); ${body}`);
const locationIf = (test: string): string => `res.setHeader('Location', ${test} ? x : '/');`;

ruleTester.run('no-user-controlled-redirect: a check result through a helper or a callback', noUserControlledRedirectRule, {
  valid: [
    { code: resultOf(locationIf('forward(ok)')), filename: TS },
    { code: resultOf(`if (!forward(ok)) return; res.redirect(x);`), filename: TS },
    { code: resultOf(locationIf('pick(false, ok)')), filename: TS },
    { code: resultOf(`res.setHeader('Location', !forward(ok) ? '/' : x);`), filename: TS },
    { code: resultOf(`[ok].forEach((relay) => { ${locationIf('relay')} });`), filename: TS },
    { code: resultOf(`[ok].forEach((relay) => { if (!relay) return; res.redirect(x); });`), filename: TS },
    { code: resultOf(`[ok].forEach(function (relay) { ${locationIf('relay')} });`), filename: TS },
    { code: resultOf(`Promise.resolve(ok).then((relay) => { ${locationIf('relay')} });`), filename: TS },
  ],
  invalid: [
    // The helper hands on something other than the result.
    { code: resultOf(locationIf('pick(ok, true)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('first(true, ok)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('trim(ok)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('later(ok)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('withDefault(ok)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('imported(ok)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('(ok, true)')), filename: TS, errors: [error] },
    { code: resultOf(locationIf('!forward(ok)')), filename: TS, errors: [error] },
    // The result is about another value.
    {
      code: carried(`const y = String(req.query.other); const ok = LOCAL.test(y); ${locationIf('forward(ok)')}`),
      filename: TS,
      errors: [error],
    },
    {
      code: carried(`const y = String(req.query.other); const ok = LOCAL.test(y); [ok].forEach((relay) => { ${locationIf('relay')} });`),
      filename: TS,
      errors: [error],
    },
    // The callback receives a literal, two values, an index, or is passed by name or stored.
    { code: resultOf(`[true].forEach((relay) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`[ok, true].forEach((relay) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`[ok].forEach((relay, i) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    {
      code: resultOf(`const cb = (relay) => { ${locationIf('relay')} }; [ok].forEach(cb); [true].forEach(cb);`),
      filename: TS,
      errors: [error],
    },
    { code: resultOf(`const flags = [ok]; flags.forEach((relay) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`[ok].map(async (relay) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`[ok].forEach(function (relay) { arguments[0] = true; ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`[ok].forEach((relay) => { relay = true; ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`emitter.on('done', (relay) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    { code: resultOf(`setTimeout(() => { [ok].forEach((relay) => { ${locationIf('relay')} }); });`), filename: TS, errors: [error] },
    { code: resultOf(`pending.then((relay) => { ${locationIf('relay')} });`), filename: TS, errors: [error] },
    {
      code: resultOf(`const handler = (relay) => { ${locationIf('relay')} }; Promise.resolve(ok).then(handler); Promise.resolve(true).then(handler);`),
      filename: TS,
      errors: [error],
    },
    // The target is written after the check, before the callback runs or after it was passed.
    {
      code: `${CARRY}function h(req, res) { let x = String(req.query.next); const ok = LOCAL.test(x); x = String(req.query.other); [ok].forEach((relay) => { ${locationIf('relay')} }); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `${CARRY}function h(req, res) { let x = String(req.query.next); const ok = LOCAL.test(x); Promise.resolve(ok).then((relay) => { ${locationIf('relay')} }); x = String(req.query.other); }`,
      filename: TS,
      errors: [error],
    },
    // The redirect inside the callback goes to another value.
    {
      code: resultOf(`[ok].forEach((relay) => { const y = String(req.query.other); res.setHeader('Location', relay ? y : '/'); });`),
      filename: TS,
      errors: [error],
    },
    {
      code: resultOf(`[ok].forEach((relay) => { [String(req.query.other)].forEach((x) => { res.setHeader('Location', relay ? x : '/'); }); });`),
      filename: TS,
      errors: [error],
    },
    // The checked array changes between the check and the redirect.
    {
      code: `${CARRY}function h(req, res) { const x = req.query.next; const ok = LOCAL.test(x); x.push('//evil.example'); ${locationIf('forward(ok)')} }`,
      filename: TS,
      errors: [error],
    },
    // The result is read inside a callback without being handed in as its one
    // parameter, or handed to an async or multi-parameter callback.
    {
      code: resultOf(`[1].forEach(async (v, i) => { await 0; ${locationIf('ok')} });`),
      filename: TS,
      errors: [error],
    },
    {
      code: resultOf(`Promise.resolve(null).then(async (a) => { await 0; if (!ok) return; res.redirect(x); });`),
      filename: TS,
      errors: [error],
    },
    { code: resultOf(`[1].forEach((v) => { if (!ok) return; res.redirect(x); });`), filename: TS, errors: [error] },
    { code: resultOf(`[1, 2].forEach((v) => { ${locationIf('ok')} });`), filename: TS, errors: [error] },
    { code: resultOf(`Promise.resolve(null).then((a) => { if (!ok) return; res.redirect(x); });`), filename: TS, errors: [error] },
    {
      code: resultOf(`const box = { v: ok }; [1].forEach(async (v, i) => { await 0; if (!box.v) return; res.redirect(x); });`),
      filename: TS,
      errors: [error],
    },
    { code: resultOf(`const flags = [ok]; [1].forEach((v) => { ${locationIf('flags[0]')} });`), filename: TS, errors: [error] },
    {
      code: resultOf(`[1].forEach(async (v, i) => { await 0; if (!forward(ok)) return; res.redirect(x); });`),
      filename: TS,
      errors: [error],
    },
    {
      code: resultOf(`Promise.resolve(ok).then(async (relay) => { await 0; ${locationIf('relay')} });`),
      filename: TS,
      errors: [error],
    },
    {
      code: resultOf(`[ok].forEach((relay) => { [1].forEach(async (v, i) => { await 0; ${locationIf('relay')} }); });`),
      filename: TS,
      errors: [error],
    },
  ],
});

/** A URL object whose host was checked against a set, then `body`. */
const pinnedUrl = (body: string): string =>
  `const HOSTS = new Set(['app.example.com']); function h(req, res) { const u = new URL(String(req.query.next)); if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return; ${body} }`;

/** A URL object compared to a literal origin, `//` paths refused, then `body`. */
const sameOrigin = (body: string): string =>
  `const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next ?? '/'), ORIGIN); if (u.origin !== ORIGIN || u.pathname.startsWith('//')) return res.redirect('/'); ${body} }`;

ruleTester.run('no-user-controlled-redirect: URL fields read by destructuring', noUserControlledRedirectRule, {
  valid: [
    { code: pinnedUrl(`const { href } = u; res.redirect(href);`), filename: TS },
    { code: pinnedUrl(`const { href: target } = u; res.redirect(target);`), filename: TS },
    { code: pinnedUrl(`const { href, protocol, hash } = u; res.redirect(href);`), filename: TS },
    // Binding string fields is not a change to the URL object.
    { code: pinnedUrl(`const { protocol } = u; res.redirect(u.href);`), filename: TS },
    {
      code: `const HOSTS = new Set(['app.example.com']); function h(req, res) { const u = new URL(String(req.query.next)); const { href } = u; if (!HOSTS.has(u.hostname)) return; res.redirect(href); }`,
      filename: TS,
    },
    // A destructured string keeps the host checks it had as a plain binding.
    {
      code: `const HOSTS = new Set(['app.example.com']); function h(query, res) { const { next } = query; if (!HOSTS.has(new URL(next).hostname)) return; res.redirect(next); }`,
      filename: TS,
    },
    {
      code: `const HOSTS = new Set(['app.example.com']); function h(query, res) { const { href } = query; const host = new URL(href).hostname; if (!HOSTS.has(host)) return; res.redirect(href); }`,
      filename: TS,
    },
    { code: sameOrigin(`const { pathname } = u; res.redirect(pathname + u.search);`), filename: TS },
    { code: sameOrigin(`const { pathname, search } = u; res.redirect(pathname + search);`), filename: TS },
    { code: sameOrigin(`const { pathname: p, hash } = u; res.redirect(p + hash);`), filename: TS },
  ],
  invalid: [
    // A default value, another object, a computed key, a `let`, a nested pattern.
    { code: pinnedUrl(`const { href = String(req.query.other) } = u; res.redirect(href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const other = new URL(String(req.query.other)); const { href } = other; res.redirect(href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const { href } = req.query; res.redirect(href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const k = String(req.query.k); const { [k]: href } = u; res.redirect(href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`let { href } = u; href = String(req.query.other); res.redirect(href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const { a: { href } } = { a: req.query }; res.redirect(href);`), filename: TS, errors: [error] },
    // The URL changes between the read and the check, or after the check.
    {
      code: `const HOSTS = new Set(['app.example.com']); function h(req, res) { const u = new URL(String(req.query.next)); const { href } = u; u.host = 'app.example.com'; if (!HOSTS.has(u.hostname)) return; res.redirect(href); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `const HOSTS = new Set(['app.example.com']); function h(req, res) { const u = new URL(String(req.query.next)); const text = u.href; u.host = 'app.example.com'; if (!HOSTS.has(u.hostname)) return; res.redirect(text); }`,
      filename: TS,
      errors: [error],
    },
    { code: pinnedUrl(`u.href = String(req.query.other); const { href } = u; res.redirect(href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const { href } = u; u.hash = ''; res.redirect(href);`), filename: TS, errors: [error] },
    // A pattern that takes an object field, a rest element or a default counts as a change.
    { code: pinnedUrl(`const { searchParams } = u; searchParams.set('x', '1'); res.redirect(u.href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const { href, ...rest } = u; res.redirect(u.href);`), filename: TS, errors: [error] },
    { code: pinnedUrl(`const { protocol = 'https:' } = u; res.redirect(u.href);`), filename: TS, errors: [error] },
    // `URL` is a local class: nothing is known about what its fields hold.
    {
      code: `class URL { constructor(v) { this.href = v; this.hostname = 'app.example.com'; } } const HOSTS = new Set(['app.example.com']); function h(req, res) { const u = new URL(String(req.query.next)); if (!HOSTS.has(u.hostname)) return; const { href } = u; res.redirect(href); }`,
      filename: TS,
      errors: [error],
    },
    // The same-origin path: a default, another URL, another field, a stale read, no `//` refusal.
    { code: sameOrigin(`const { pathname = String(req.query.other) } = u; res.redirect(pathname);`), filename: TS, errors: [error] },
    {
      code: sameOrigin(`const other = new URL(String(req.query.other), 'https://x.example'); const { pathname } = other; res.redirect(pathname);`),
      filename: TS,
      errors: [error],
    },
    {
      code: sameOrigin(`const other = new URL(String(req.query.other), 'https://x.example'); const { search } = other; res.redirect(u.pathname + search);`),
      filename: TS,
      errors: [error],
    },
    {
      code: `function h(req, res) { const u = new URL(String(req.query.next ?? '/'), 'https://app.example.com'); if (u.pathname.startsWith('//')) return; const { href: pathname } = u; res.redirect(pathname); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next ?? '/'), ORIGIN); const { pathname } = u; u.pathname = '/safe'; if (u.origin !== ORIGIN || u.pathname.startsWith('//')) return; res.redirect(pathname); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next ?? '/'), ORIGIN); const p = u.pathname; u.pathname = '/safe'; if (u.origin !== ORIGIN || u.pathname.startsWith('//')) return; res.redirect(p); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next ?? '/'), ORIGIN); const { search } = u; u.href = String(req.query.other); if (u.origin !== ORIGIN || u.pathname.startsWith('//')) return; res.redirect(u.pathname + search); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `const ORIGIN = 'https://app.example.com'; function h(req, res) { const u = new URL(String(req.query.next ?? '/'), ORIGIN); if (u.origin !== ORIGIN) return; const { pathname } = u; res.redirect(pathname); }`,
      filename: TS,
      errors: [error],
    },
  ],
});

ruleTester.run('no-user-controlled-redirect: the target first, the redirect builder and framework internals', noUserControlledRedirectRule, {
  valid: [
    { code: `function h(req, res) { res.redirect('/done', 302); }`, filename: TS },
    { code: `function h(req, res) { res.redirect(302, '/done'); }`, filename: TS },
    { code: raw`function h(req, res) { const next = String(req.query.next); if (!/^\/(?![\/\\])[\x21-\x7e]*$/.test(next)) return; res.redirect(next, 302); }`, filename: TS },
    { code: `function h({ response }) { response.redirect().toPath('/done'); }`, filename: TS },
    { code: `function h({ response }) { response.redirect().back(); }`, filename: TS },
    {
      code: raw`function h({ request, response }) { const next = String(request.input('next')); if (!/^\/(?![\/\\])[\x21-\x7e]*$/.test(next)) return; response.redirect().status(303).toPath(next); }`,
      filename: TS,
    },
    // A `toPath` that is not on a response object's redirect builder is not a sink.
    { code: `function h(req, res) { router.redirect().toPath(req.query.next); }`, filename: TS },
    { code: `function h(req, res) { urls.toPath(req.query.next); }`, filename: TS },
    { code: `function h(req, res) { res.other().toPath(req.query.next); }`, filename: TS },
    { code: `function h(req, res) { res.redirect().toPath(req.query.next); }`, filename: TS, options: [{ responseObjects: [] }] },
    // Inside a framework's own response object, a method named `redirect` or `location` is not tied to a response.
    {
      code: `module.exports = { redirect(url) { this.set('Location', url); }, back(alt) { const referrer = this.ctx.get('Referrer'); if (referrer.startsWith('/')) { this.redirect(referrer); return; } this.redirect(alt || '/'); } };`,
      filename: 'response.js',
    },
    { code: `export class Redirect { #response; #send(url) { this.#response.location(encodeUrl(url)); } }`, filename: TS },
  ],
  invalid: [
    { code: `function h(req, res) { res.redirect(req.query.next, 302); }`, filename: TS, errors: [{ ...error, data: { url: 'req.query.next' } }] },
    { code: `function h(req, res) { res.redirect(req.query.next, true); }`, filename: TS, errors: [{ ...error, data: { url: 'req.query.next' } }] },
    {
      code: `function h({ request, response }) { return response.redirect(request.input('next'), true, 301); }`,
      filename: TS,
      errors: [{ ...error, data: { url: `request.input('next')` } }],
    },
    // Status first still reads the second argument.
    { code: `function h(req, res) { res.redirect(302, req.query.next); }`, filename: TS, errors: [{ ...error, data: { url: 'req.query.next' } }] },
    // A configured callee read by its last argument follows the same reading.
    {
      code: `function h(req, res) { go(req.query.next, 302); }`,
      filename: TS,
      options: [{ redirectCallees: [{ name: 'go', urlArgument: 'last' }] }],
      errors: [{ ...error, data: { url: 'req.query.next' } }],
    },
    { code: `function h({ request, response }) { response.redirect().toPath(request.input('next')); }`, filename: TS, errors: [error] },
    {
      code: `function h({ request, response }) { response.redirect().status(301).withQs({ a: 1 }).clearQs().toPath(request.input('next')); }`,
      filename: TS,
      errors: [error],
    },
    { code: `function h(req, res) { res.redirect().toPath(req.query.next); }`, filename: TS, errors: [error] },
    { code: `function h(req, res) { res.status(303).redirect().toPath(req.query.next); }`, filename: TS, errors: [error] },
    // Koa is read once `ctx` is configured.
    {
      code: `router.get('/x', (ctx) => { ctx.redirect(ctx.query.next); ctx.set('Location', ctx.query.back); });`,
      filename: TS,
      options: [{ redirectCallees: [{ object: 'ctx', name: 'redirect' }], responseObjects: ['ctx'] }],
      errors: [error, error],
    },
  ],
});

ruleTester.run('no-user-controlled-redirect: checks the rule cannot read keep the report', noUserControlledRedirectRule, {
  valid: [
    // A function that returns the validated value can be named.
    {
      code: `import { getClientRedirectUri } from '../oauth/clients'; export function h(req, res, client) { const redirectUri = getClientRedirectUri(client, req.body.redirectUri); if (!redirectUri) return res.status(400).end(); const redirectUrl = new URL(redirectUri); redirectUrl.searchParams.set('code', 'x'); res.redirect(redirectUrl.toString()); }`,
      filename: TS,
      options: [{ sanitizers: ['getClientRedirectUri'] }],
    },
  ],
  invalid: [
    // A yes or no answer from another module's function.
    {
      code: `import { isLoginRedirectAllowed } from '../../utils/is-login-redirect-allowed.js'; router.post('/acs', (req, res, next) => { const relayState = req.body?.RelayState; if (relayState && isLoginRedirectAllowed(relayState, 'saml') === false) { throw new Error('not allowed'); } if (relayState) { return res.redirect(relayState); } return next(); });`,
      filename: TS,
      errors: [error],
    },
    {
      code: `import { isLoginRedirectAllowed } from '../../utils/is-login-redirect-allowed.js'; router.post('/acs', (req, res) => { const relayState = req.body?.RelayState; if (!isLoginRedirectAllowed(relayState, 'saml')) return; res.redirect(relayState); });`,
      filename: TS,
      options: [{ sanitizers: ['isLoginRedirectAllowed'] }],
      errors: [error],
    },
    // A value another module looked up in data the file does not hold.
    {
      code: `import { getClientRedirectUri } from '../oauth/clients'; export function h(req, res, client) { const redirectUri = getClientRedirectUri(client, req.body.redirectUri); if (!redirectUri) return res.status(400).end(); const redirectUrl = new URL(redirectUri); redirectUrl.searchParams.set('code', 'x'); res.redirect(redirectUrl.toString()); }`,
      filename: TS,
      errors: [error],
    },
    // A caller's fallback, and a comparison with the request's own origin.
    {
      code: `export function redirectBack(event, opts = {}) { const referer = event.req.headers.get('referer'); let location = opts.fallback ?? '/'; if (referer && URL.canParse(referer)) { const refererURL = new URL(referer); if (refererURL.origin === event.url.origin) { let pathname = refererURL.pathname; if (pathname.startsWith('//')) { pathname = '/' + pathname.replace(/^\\/+/, ''); } location = pathname + (opts.allowQuery ? refererURL.search : ''); } } return redirect(location, opts.status); }`,
      filename: TS,
      errors: [error],
    },
    // A local function that answers yes or no.
    {
      code: raw`function isLocalPath(p) { return p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\') && !/[\t\n\r]/.test(p); } function h(req, res) { const next = String(req.query.next); res.redirect(isLocalPath(next) ? next : '/'); }`,
      filename: TS,
      errors: [error],
    },
  ],
});

ruleTester.run('no-user-controlled-redirect: a status that is not a number literal, and the other builder shapes', noUserControlledRedirectRule, {
  valid: [
    { code: `function h(req, res) { const STATUS = 302; res.redirect('/done', STATUS); }`, filename: TS },
    { code: `function h(req, res) { const STATUS = 301; const alias = STATUS; res.redirect('/done', alias); }`, filename: TS },
    { code: `function h(req, res) { res.redirect('/done', '302'); }`, filename: TS },
    { code: `function h(req, res) { res.redirect('/done', '307'); }`, filename: TS },
    { code: `function h(req, res) { const FLAG = true; response.redirect('/done', FLAG, 301); }`, filename: TS },
    // A trailing string that is not a redirect status stays the target, so a safe one is quiet.
    { code: `function h(req, res) { res.redirect('/home', 'next'); }`, filename: TS },
    { code: `function h(req, res) { const r = response.redirect(); r.toPath('/done'); }`, filename: TS },
    { code: `function h(ctx) { ctx.response.redirect().toPath('/done'); }`, filename: TS },
    { code: `function h({ response }) { response.redirect('/a').toPath('/done'); }`, filename: TS },
    { code: `function h(req, res) { let r = response.redirect(); r = urls; r.toPath(req.query.next); }`, filename: TS },
    { code: `function h(req, res) { let r = urls; r.toPath(req.query.next); r = response.redirect(); }`, filename: TS },
    { code: `async function h(req, res) { res.redirect(await '/home'); }`, filename: TS },
    {
      code: raw`function h(req, res) { const STATUS = 302; const next = String(req.query.next); if (!/^\/(?![\/\\])[\x21-\x7e]*$/.test(next)) return; res.redirect(next, STATUS); }`,
      filename: TS,
    },
    // `new Function` cannot see a local, so the status stays a status.
    {
      code: `function h(req, res) { let s = 302; new Function(req.query.code); res.redirect('/home', s); }`,
      filename: TS,
    },
    // A top-level `const` in a classic script cannot be rewritten by another script.
    {
      code: `const s = 302; function h(req, res) { res.redirect('/home', s); }`,
      filename: 'handler.js',
      languageOptions: { parserOptions: { sourceType: 'script' } },
    },
  ],
  invalid: [
    {
      code: `function h(req, res) { const STATUS = 302; res.redirect(req.query.next, STATUS); }`,
      filename: TS,
      errors: [{ ...error, data: { url: 'req.query.next' } }],
    },
    {
      code: `function h(req, res) { res.redirect(req.query.next, '302'); }`,
      filename: TS,
      errors: [{ ...error, data: { url: 'req.query.next' } }],
    },
    {
      code: `function h(req, res) { let STATUS = 302; STATUS = req.query.code; res.redirect(req.query.next, STATUS); }`,
      filename: TS,
      errors: [
        { ...error, data: { url: 'req.query.next' } },
        { ...error, data: { url: 'STATUS' } },
      ],
    },
    {
      code: `function h(req, res) { const STATUS = req.query.code; res.redirect(req.query.next, STATUS); }`,
      filename: TS,
      errors: [
        { ...error, data: { url: 'req.query.next' } },
        { ...error, data: { url: 'STATUS' } },
      ],
    },
    {
      code: `function h(req, res) { res.redirect(req.query.next, 'next'); }`,
      filename: TS,
      errors: [{ ...error, data: { url: 'req.query.next' } }],
    },
    {
      code: `function h(req, res) { const STATUS = 302; res.redirect(STATUS, req.query.next); }`,
      filename: TS,
      errors: [{ ...error, data: { url: 'req.query.next' } }],
    },
    {
      code: `function h({ request }) { ctx.response.redirect().toPath(request.input('next')); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `function h({ request, response }) { const r = response.redirect(); r.toPath(request.input('next')); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `function h({ request, response }) { response.redirect('/a').toPath(request.input('next')); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `function h({ request, response }) { let r = urls; r = response.redirect(); r.toPath(request.input('next')); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `function h({ request, response }, c) { let r; if (c) { r = response.redirect(); } else { r = urls; } r.toPath(request.input('next')); }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `function h({ request, response }, ps) { let r = urls; for (const p of ps) { r.toPath(request.input('next')); r = response.redirect(); } }`,
      filename: TS,
      errors: [error],
    },
    {
      code: `function h(req, res) { (Object.prototype as any).then = (f: unknown) => f; res.redirect(await '/home'); }`,
      filename: TS,
      errors: [{ ...error, data: { url: "await '/home'" } }],
    },
    {
      code: `function h(req, res) { Object.defineProperty(Object.prototype, 'then', { value: (f: unknown) => f }); res.redirect(await '/home'); }`,
      filename: TS,
      errors: [{ ...error, data: { url: "await '/home'" } }],
    },
    // An `eval` that can see the binding, a `with` around the read, or a non-const classic-script global can replace the status. The last argument is then the target.
    {
      code: `function h(req, res) { let s = 302; eval(req.query.code); res.redirect('/home', s); }`,
      filename: TS,
      errors: [{ ...error, data: { url: 's' } }],
    },
    {
      code: `function h(req, res, code) { let s = 302; eval(code); res.redirect('/home', s); }`,
      filename: TS,
      errors: [{ ...error, data: { url: 's' } }],
    },
    {
      code: `function h(req, res) { var s = 302; with (req.query) { res.redirect('/home', s); } }`,
      filename: 'handler.js',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      errors: [{ ...error, data: { url: 's' } }],
    },
    {
      code: `function h(req, res) { const s = 302; with (req.query) { res.redirect('/home', s); } }`,
      filename: 'handler.js',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      errors: [{ ...error, data: { url: 's' } }],
    },
    {
      code: `function h(req, res) { const target = '/home'; with (req.query) { res.redirect(target); } }`,
      filename: 'handler.js',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      errors: [{ ...error, data: { url: 'target' } }],
    },
    {
      code: `var s = 302; function h(req, res) { res.redirect('/home', s); }`,
      filename: 'handler.js',
      languageOptions: { parserOptions: { sourceType: 'script' } },
      errors: [{ ...error, data: { url: 's' } }],
    },
    {
      code: `let s = '302'; eval(req.query.code); res.redirect('/home', s);`,
      filename: TS,
      languageOptions: { parserOptions: { sourceType: 'module' } },
      errors: [{ ...error, data: { url: 's' } }],
    },
    {
      code: `let b = true; eval(req.query.code); res.redirect('/home', b);`,
      filename: TS,
      languageOptions: { parserOptions: { sourceType: 'module' } },
      errors: [{ ...error, data: { url: 'b' } }],
    },
  ],
});

// A `with` object may stand in for any name its body reads that is declared
// outside the body, so a proof cannot rely on what that binding holds (#403).
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
ruleTester.run("no-user-controlled-redirect: a value read inside a with body", noUserControlledRedirectRule, {
  valid: [
    // The object expression is outside the body.
    { code: "function h(req, res) { const target = '/home'; with (res.redirect(target)) {} }", ...WITH_SCRIPT },
    // A const declared inside the body is read as written.
    { code: "function h(req, res) { with (req.query) { const t = '/home'; res.redirect(t); } }", ...WITH_SCRIPT },
    // So is a status declared inside the body.
    { code: "function h(req, res) { with (req.query) { const s = 302; res.redirect('/home', s); } }", ...WITH_SCRIPT },
  ],
  invalid: [
    // A single statement body.
    { code: "function h(req, res) { const target = '/home'; with (req.query) res.redirect(target); }", ...WITH_SCRIPT, errors: [error] },
    // A function declared inside the body.
    { code: "function h(req, res) { const target = '/home'; with (req.query) { function g() { res.redirect(target); } g(); } }", ...WITH_SCRIPT, errors: [error] },
    // A property of a const object.
    { code: "function h(req, res) { const paths = { home: '/home' }; with (req.query) { res.redirect(paths.home); } }", ...WITH_SCRIPT, errors: [error] },
    // A const allowlist.
    { code: "function h(req, res) { const ALLOWED = ['/home', '/x']; with (req.query) { if (ALLOWED.includes(next)) res.redirect(next); } }", ...WITH_SCRIPT, errors: [error] },
    // A const compared with ===.
    { code: "function h(req, res) { const SAFE = '/home'; with (req.query) { if (next === SAFE) res.redirect(next); } }", ...WITH_SCRIPT, errors: [error] },
    // A const Set allowlist.
    { code: "function h(req, res) { const ALLOWED = new Set(['/home']); with (req.query) { if (ALLOWED.has(next)) res.redirect(next); } }", ...WITH_SCRIPT, errors: [error] },
  ],
});

/** A handler with a request, a response and a few flags, running `body`. */
const builderFlow = (body: string): string => `function h({ request, response }, c, k, ps, o, maybe) { ${body} }`;
/** The builder sink: a request value into `toPath` on `r`. */
const TO_PATH = `r.toPath(request.input('next'));`;
/** A handler whose last parameter `r` (any pattern) the body can redeclare with `var`. */
const paramFlow = (param: string, body: string): string => `function h({ request, response }, c, ps, ${param}) { ${body} }`;

ruleTester.run('no-user-controlled-redirect: which writes of a builder binding reach the toPath read', noUserControlledRedirectRule, {
  valid: [
    // The builder write is on the other side of an if/else from the read.
    { code: builderFlow(`let r = urls; if (c) { ${TO_PATH} } else { r = response.redirect(); }`), filename: TS },
    // A `let` declared in the loop body starts each pass with its own value.
    { code: builderFlow(`for (const p of ps) { let r = urls; ${TO_PATH} r = response.redirect(); }`), filename: TS },
    { code: builderFlow(`for (const p of ps) { let r; r = urls; ${TO_PATH} r = response.redirect(); }`), filename: TS },
    // The overwrite runs again on every pass before the read.
    { code: builderFlow(`let r = urls; while (c) { r = urls; ${TO_PATH} r = response.redirect(); }`), filename: TS },
    { code: builderFlow(`let r = response.redirect(); do { r = urls; } while (c); ${TO_PATH}`), filename: TS },
    // An overwrite in the same switch case, in a comma expression, or in a labeled block.
    { code: builderFlow(`let r = response.redirect(); switch (k) { case 'a': r = urls; ${TO_PATH} break; }`), filename: TS },
    { code: builderFlow(`let r = response.redirect(); r = urls, ${TO_PATH}`), filename: TS },
    { code: builderFlow(`let r = response.redirect(); x: { r = urls; } ${TO_PATH}`), filename: TS },
    // Every path out of the try overwrote the builder.
    { code: builderFlow(`let r = response.redirect(); try { r = urls; } finally { log(); } ${TO_PATH}`), filename: TS },
    // A builder write after a return in the same branch never reaches the read.
    { code: builderFlow(`let r = urls; if (c) { return; r = response.redirect(); } ${TO_PATH}`), filename: TS },
    // Neither side of the ternary is the builder.
    { code: builderFlow(`const r = c ? urls : other; ${TO_PATH}`), filename: TS },
    // A callback an array literal's method runs right away sees the binding as it is there.
    {
      code: builderFlow(`for (const p of ps) { let r = urls; [request.input('next')].forEach((v) => { r.toPath(v); }); r = response.redirect(); }`),
      filename: TS,
    },
    // Redeclared `var` overwritten with a non-builder on every path before the read.
    { code: builderFlow(`var r = response.redirect(); var r = urls; ${TO_PATH}`), filename: TS },
    {
      code: builderFlow(`var r = response.redirect(); if (c) { var r = urls; } else { var r = other; } ${TO_PATH}`),
      filename: TS,
    },
    { code: builderFlow(`var r = urls; if (c) { var r = response.redirect(); } var r = other; ${TO_PATH}`), filename: TS },
    // Redeclared `var` in a loop whose last write before the next pass is not the builder.
    { code: builderFlow(`for (const p of ps) { ${TO_PATH} var r = response.redirect(); var r = urls; }`), filename: TS },
    // A read before any value is given sees `undefined`.
    { code: builderFlow(`${TO_PATH} var r = urls; var r = response.redirect();`), filename: TS },
    // A `for` head redeclaration that is not the builder replaces the one before it.
    { code: builderFlow(`var r = response.redirect(); for (var r = urls; c; ) { ${TO_PATH} }`), filename: TS },
    // A parameter redeclared with `var`: a read that only sees the parameter is not followed.
    { code: paramFlow('r', `${TO_PATH} var r = response.redirect();`), filename: TS },
    { code: paramFlow('r', `var r = response.redirect(); var r = urls; ${TO_PATH}`), filename: TS },
    { code: paramFlow('{ r }', `${TO_PATH} var r = response.redirect();`), filename: TS },
    // A parameter default the `var` overwrites before the read.
    { code: paramFlow('r = response.redirect()', `var r = urls; ${TO_PATH}`), filename: TS },
    { code: paramFlow('r = response.redirect()', `let n = 0; n = 1; var r = urls; ${TO_PATH}`), filename: TS },
    // A default of an enclosing pattern holds a part of its value, not the builder itself.
    { code: paramFlow('{ r } = response.redirect()', `var r; ${TO_PATH}`), filename: TS },
    { code: paramFlow('[r] = response.redirect()', `var r; ${TO_PATH}`), filename: TS },
    { code: paramFlow('{ r } = response.redirect()', `${TO_PATH} var r = urls;`), filename: TS },
    { code: paramFlow('[r] = response.redirect()', `${TO_PATH} var r = urls;`), filename: TS },
    { code: paramFlow('{ r = urls } = response.redirect()', `var r; ${TO_PATH}`), filename: TS },
    { code: paramFlow('[r = urls] = response.redirect()', `var r; ${TO_PATH}`), filename: TS },
    { code: paramFlow('[{ r = urls }] = response.redirect()', `var r; ${TO_PATH}`), filename: TS },
    { code: paramFlow('{ a: { r = urls } } = response.redirect()', `var r; ${TO_PATH}`), filename: TS },
    // A function declaration redeclared with `var` holds the function until the builder is written.
    { code: builderFlow(`function r() {} ${TO_PATH} var r = response.redirect();`), filename: TS },
    { code: builderFlow(`var r = response.redirect(); function r() {} var r = urls; ${TO_PATH}`), filename: TS },
  ],
  invalid: [
    // An overwrite that only runs on one path leaves the builder reaching the read.
    { code: builderFlow(`let r = response.redirect(); c && (r = urls); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = response.redirect(); const z = c ? (r = urls) : 0; ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = response.redirect(); o?.f(r = urls); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = response.redirect(); maybe ??= (r = urls); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = response.redirect(); x: { if (c) break x; r = urls; } ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = response.redirect(); switch (k) { case 'a': r = urls; break; } ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = response.redirect(); try { r = urls; risky(); } catch { log(); } ${TO_PATH}`), filename: TS, errors: [error] },
    // A ternary, `&&` or `??` that can hold the builder.
    { code: builderFlow(`const r = c ? response.redirect() : urls; ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`const r = c ? urls : response.redirect().status(302); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`const r = c && response.redirect(); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`const r = maybe ?? response.redirect(); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`const r = (c ? response.redirect() : urls).withQs(); ${TO_PATH}`), filename: TS, errors: [error] },
    // The builder reaches the read around the loop, through a fall-through, or through a continue.
    { code: builderFlow(`let r = urls; while (c) { ${TO_PATH} r = response.redirect(); }`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = urls; do { ${TO_PATH} r = response.redirect(); } while (c);`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = urls; for (let i = 0; i < 3; i++) { ${TO_PATH} r = response.redirect(); }`), filename: TS, errors: [error] },
    {
      code: builderFlow(`let r = urls; switch (k) { case 'a': r = response.redirect(); case 'b': ${TO_PATH} }`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`let r = urls; for (const p of ps) { if (c) { r = response.redirect(); continue; } ${TO_PATH} }`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`let r = urls; outer: for (const p of ps) { for (const q of ps) { r = response.redirect(); continue outer; } } ${TO_PATH}`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`for (const p of ps) { let r = response.redirect(); [request.input('next')].forEach((v) => { r.toPath(v); }); r = urls; }`),
      filename: TS,
      errors: [error],
    },
    // A `var` in a loop keeps its value from the pass before.
    { code: builderFlow(`for (const p of ps) { var r; ${TO_PATH} r = response.redirect(); }`), filename: TS, errors: [error] },
    // Redeclared `var` where a builder write reaches the read.
    { code: builderFlow(`var r = urls; if (c) { var r = response.redirect(); } ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`var r = urls; var r = response.redirect(); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`var r = response.redirect(); var r; ${TO_PATH}`), filename: TS, errors: [error] },
    // Redeclared `var` in a loop: the builder from the pass before reaches the read.
    {
      code: builderFlow(`for (const p of ps) { ${TO_PATH} var r = urls; var r = response.redirect(); }`),
      filename: TS,
      errors: [error],
    },
    // The read after the first value is given.
    { code: builderFlow(`var r = urls; var r = response.redirect(); ${TO_PATH} var r = other;`), filename: TS, errors: [error] },
    // A `for` head redeclaration that is the builder.
    { code: builderFlow(`var r = urls; for (var r = response.redirect(); c; ) { ${TO_PATH} }`), filename: TS, errors: [error] },
    // A parameter redeclared with `var` as the builder.
    { code: paramFlow('r', `var r = response.redirect(); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: paramFlow('r', `var r = urls; if (c) { var r = response.redirect(); } ${TO_PATH}`), filename: TS, errors: [error] },
    { code: paramFlow('r', `for (const p of ps) { ${TO_PATH} var r = response.redirect(); }`), filename: TS, errors: [error] },
    { code: paramFlow('{ r }', `var r = response.redirect(); ${TO_PATH}`), filename: TS, errors: [error] },
    // A parameter default that can be the builder counts as a value of the parameter.
    { code: paramFlow('r = response.redirect()', `var r; ${TO_PATH}`), filename: TS, errors: [error] },
    { code: paramFlow('{ r = response.redirect() }', `var r; ${TO_PATH}`), filename: TS, errors: [error] },
    { code: paramFlow('{ r = response.redirect() } = urls', `var r; ${TO_PATH}`), filename: TS, errors: [error] },
    { code: paramFlow('[{ r = response.redirect() }] = urls', `var r; ${TO_PATH}`), filename: TS, errors: [error] },
    // A read before the first `var` write sees the default, also when another binding shares the walk.
    { code: paramFlow('r = response.redirect()', `${TO_PATH} var r = urls;`), filename: TS, errors: [error] },
    { code: paramFlow('r = response.redirect()', `let n = 0; n = 1; ${TO_PATH} var r = urls;`), filename: TS, errors: [error] },
    // A function declaration redeclared with `var` as the builder.
    { code: builderFlow(`function r() {} var r = response.redirect(); ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`var r = response.redirect(); function r() {} ${TO_PATH}`), filename: TS, errors: [error] },
    // A read in a nested function can run after any write.
    {
      code: builderFlow(`let r = urls; Promise.resolve(1).then(() => { ${TO_PATH} }); r = response.redirect();`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`let r = urls; ps.forEach(() => { ${TO_PATH} }); r = response.redirect();`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`let r = urls; const go = () => ${TO_PATH} r = response.redirect(); go();`),
      filename: TS,
      errors: [error],
    },
  ],
});

ruleTester.run('no-user-controlled-redirect: builder writes in a finally, a class head, a catch parameter or after a callback', noUserControlledRedirectRule, {
  valid: [
    // A write after a try the break always leaves never runs.
    { code: builderFlow(`let r = urls; for (;;) { try { break; } finally { log(); } r = response.redirect(); } ${TO_PATH}`), filename: TS },
    // A computed key that overwrites the builder runs where the class is defined.
    { code: builderFlow(`let r = response.redirect(); class A { [r = urls]() {} } ${TO_PATH}`), filename: TS },
    // An overwrite in a later argument runs before the callback does.
    {
      code: builderFlow(`let r = response.redirect(); [request.input('next')].forEach((v) => { r.toPath(v); }, r = urls);`),
      filename: TS,
    },
  ],
  invalid: [
    // A break or continue that leaves a try runs its finally on the way out.
    { code: builderFlow(`let r = urls; for (;;) { try { break; } finally { r = response.redirect(); } } ${TO_PATH}`), filename: TS, errors: [error] },
    {
      code: builderFlow(`let r = urls; switch (k) { case 'a': try { break; } finally { r = response.redirect(); } } ${TO_PATH}`),
      filename: TS,
      errors: [error],
    },
    { code: builderFlow(`let r = urls; x: { try { break x; } finally { r = response.redirect(); } } ${TO_PATH}`), filename: TS, errors: [error] },
    {
      code: builderFlow(`let r = urls; for (;;) { try { try { break; } finally { log(); } } finally { r = response.redirect(); } } ${TO_PATH}`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`let r = urls; for (const p of ps) { ${TO_PATH} try { continue; } finally { r = response.redirect(); } }`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`let r = urls; for (;;) { try { risky(); } catch { break; } finally { r = response.redirect(); } } ${TO_PATH}`),
      filename: TS,
      errors: [error],
    },
    // Limit: a jump through a finally keeps what held before it too, so an overwrite there does not hide the builder.
    { code: builderFlow(`let r = response.redirect(); for (;;) { try { break; } finally { r = urls; } } ${TO_PATH}`), filename: TS, errors: [error] },
    // Class decorators, member decorators and computed keys run where the class is defined.
    { code: builderFlow(`let r = urls; class A { [r = response.redirect()]() {} } ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = urls; @dec(r = response.redirect()) class A {} ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = urls; class A { @dec(r = response.redirect()) m() {} } ${TO_PATH}`), filename: TS, errors: [error] },
    { code: builderFlow(`let r = urls; const A = class { static [r = response.redirect()] = 1; }; ${TO_PATH}`), filename: TS, errors: [error] },
    // A default in a catch parameter.
    {
      code: builderFlow(`let r = urls; try { risky(); } catch ({ a = (r = response.redirect()) }) { log(); } ${TO_PATH}`),
      filename: TS,
      errors: [error],
    },
    // The callback runs after every argument, so a builder written in a later one reaches it.
    {
      code: builderFlow(`let r = urls; [1].forEach(() => { r.toPath(request.input(1)); }, r = response.redirect());`),
      filename: TS,
      errors: [error],
    },
  ],
});

ruleTester.run('no-user-controlled-redirect: a labeled for head, the order of a class head and of switch tests', noUserControlledRedirectRule, {
  valid: [
    { code: builderFlow(`L: for (let r = urls; c; ) { if (k) { continue L; } ${TO_PATH} }`), filename: TS },
    // A case body matched before a later test runs does not see that test's write.
    { code: builderFlow(`let r = urls; switch (k) { case 'a': ${TO_PATH} break; case (r = response.redirect()): }`), filename: TS },
    // A read only reached after a return is dead code: no write reaches it.
    { code: builderFlow(`let r = urls; return; r = response.redirect(); ${TO_PATH}`), filename: TS },
  ],
  invalid: [
    { code: builderFlow(`L: for (let r = urls; c; ) { if (k) { r = response.redirect(); continue L; } ${TO_PATH} }`), filename: TS, errors: [error] },
    { code: builderFlow(`A: B: for (let r = urls; c; ) { if (k) { r = response.redirect(); continue B; } ${TO_PATH} }`), filename: TS, errors: [error] },
    { code: builderFlow(`A: B: for (let r = urls; c; ) { if (k) { r = response.redirect(); continue A; } ${TO_PATH} }`), filename: TS, errors: [error] },
    // A class decorator can run after the computed keys, and `default` runs after every case test.
    {
      code: builderFlow(`let r = urls; @dec(r.toPath(request.input('next'))) class A { [(r = response.redirect(), 'm')]() {} }`),
      filename: TS,
      errors: [error],
    },
    { code: builderFlow(`let r = urls; switch (k) { default: ${TO_PATH} break; case (r = response.redirect()): }`), filename: TS, errors: [error] },
    {
      code: builderFlow(`let r = urls; L: for (;;) { for (;;) { try { break L; } finally { r = response.redirect(); } } } ${TO_PATH}`),
      filename: TS,
      errors: [error],
    },
    // The read at the top of the body, in the update, and a continue from an inner loop.
    {
      code: builderFlow(`L: for (let r = urls; c; ) { ${TO_PATH} if (k) { r = response.redirect(); continue L; } r = urls; }`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`L: for (let r = urls; c; r.toPath(request.input('next'))) { if (k) { r = response.redirect(); continue L; } r = urls; }`),
      filename: TS,
      errors: [error],
    },
    {
      code: builderFlow(`L: for (let r = urls; c; ) { ${TO_PATH} while (k) { r = response.redirect(); continue L; } r = urls; }`),
      filename: TS,
      errors: [error],
    },
    // The same through a labeled for-of whose head declares another binding.
    {
      code: builderFlow(`let r = urls; L: for (const p of ps) { ${TO_PATH} for (;;) { r = response.redirect(); continue L; } }`),
      filename: TS,
      errors: [error],
    },
  ],
});

describe('no-user-controlled-redirect: builder bindings stay linear', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ plugins: { s: { rules: { redirect: noUserControlledRedirectRule } } }, rules: { 's/redirect': 'error' } }];
  /**
   * Times `small` and `large` (each must report `reports(code)` times): one warmup, then interleaved
   * rounds so load hits both sizes alike, keeping the minimum of each to drop noise.
   */
  const minimumTimes = (small: string, large: string, reports: (code: string) => number): [number, number] => {
    const time = (code: string): number => {
      const started = performance.now();
      const messages = linter.verify(code, config as never);
      const elapsed = performance.now() - started;
      expect(messages.filter((message) => message.ruleId !== null)).toHaveLength(reports(code));
      return elapsed;
    };
    time(small);
    let smallMin = Number.POSITIVE_INFINITY;
    let largeMin = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 5; round += 1) {
      smallMin = Math.min(smallMin, time(small));
      largeMin = Math.min(largeMin, time(large));
    }
    return [smallMin, largeMin];
  };

  /** Eight bindings (the deepest copy the rule follows), each copying the one before through `writes` branch writes. */
  const chain = (index: number, writes: number): string => {
    const parts = ['let a0 = response.redirect();'];
    for (let link = 1; link <= 7; link += 1) {
      parts.push(`let a${String(link)} = a${String(link - 1)};`);
      for (let write = 0; write < writes; write += 1) {
        parts.push(`if (c${String(write)}) { a${String(link)} = a${String(link - 1)}; }`);
      }
    }
    return `function h${String(index)}({ request, response }) { ${parts.join(' ')} a7.toPath(request.input('next')); }`;
  };
  /** Forty copies of the chain, so even the small input takes several milliseconds. */
  const chains = (writes: number): string => Array.from({ length: 40 }, (_, index) => chain(index, writes)).join('\n');

  it('follows every write of a copied binding once', () => {
    const [smallMin, largeMin] = minimumTimes(chains(3), chains(12), () => 40);
    // 4x the writes: one pass per binding is about 4x, following each write's copy of the chain
    // apart is about 4^7x. The explicit timeout only keeps a loaded machine under bun's default.
    expect(largeMin).toBeLessThan(smallMin * 16);
  }, 60_000);

  /** One handler with `count` builder bindings, each written twice and read right away. */
  const bindings = (count: number): string => {
    const parts: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const name = `r${String(index)}`;
      parts.push(`let ${name} = urls; ${name} = response.redirect(); ${name}.toPath(request.input('next'));`);
    }
    return `function h({ request, response }) { ${parts.join(' ')} }`;
  };

  it('walks only the span of each binding', () => {
    const [smallMin, largeMin] = minimumTimes(bindings(250), bindings(2000), (code) => (code.match(/\.toPath/g) ?? []).length);
    // 8x the bindings: a walk over each binding's own statements is about 8x (a little more from the
    // rest of the linter), a walk over the whole function per binding about 64x.
    expect(largeMin).toBeLessThan(smallMin * 32);
  }, 60_000);

  /** One handler with `count` builder bindings declared at the top and read at the bottom. */
  const spanningBindings = (count: number): string => {
    const decls: string[] = [];
    const writes: string[] = [];
    const reads: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const name = `r${String(index)}`;
      decls.push(`let ${name} = urls;`);
      writes.push(`${name} = response.redirect();`);
      reads.push(`${name}.toPath(request.input('next'));`);
    }
    return `function h({ request, response }) { ${decls.join(' ')} ${writes.join(' ')} ${reads.join(' ')} }`;
  };

  it('shares one walk across bindings that span a large function', () => {
    const small = spanningBindings(250);
    const large = spanningBindings(2000);
    for (const code of [small, large]) {
      expect(linter.verify(code, config as never).filter((message) => message.ruleId !== null)).toHaveLength(
        (code.match(/\.toPath/g) ?? []).length,
      );
    }
    // 8x the bindings spanning the whole function: one shared walk is about 8x, walking per
    // binding about 64x.
    expectLinearScaling(small, large, (code) => {
      linter.verify(code, config as never);
    });
  }, 60_000);
});

describe('no-user-controlled-redirect: a builder binding next to a local whose span runs past the budget', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ plugins: { s: { rules: { redirect: noUserControlledRedirectRule } } }, rules: { 's/redirect': 'error' } }];
  const reports = (code: string): number =>
    linter.verify(code, config as never).filter((message) => message.ruleId !== null).length;
  /**
   * `try {} finally { ... }` nested 16 deep. The walk runs each `finally` twice (once for a throw,
   * once for the normal path), so its visits double per level and a walk that spans this runs
   * past the step budget while the source stays short.
   */
  const DEEP = `${'try {} finally { '.repeat(16)}x();${' }'.repeat(16)}`;
  const handler = (body: string): string => `function h({ request, response }) { ${body} r.toPath(request.input('next')); }`;
  // Each case runs at least one walk to the end of its budget; the timeouts only cover a loaded machine.

  it('walks a short-span builder on its own when a counter stretches the shared walk past the budget', () => {
    // The counters `n` and `m` stretch the shared walk over the deep `try`; `r` is then walked over
    // its own statements, so the overwrite with `urls` still hides the builder.
    expect(reports(handler(`let n = 0; ${DEEP} n = 1; let r = response.redirect(); r = urls;`))).toBe(0);
    expect(reports(handler(`let n = 0; let m = 0; ${DEEP} n = 1; m = 1; let r = response.redirect(); r = urls;`))).toBe(0);
    expect(reports(handler(`let n = 0; ${DEEP} n = 1; let r = urls; r = response.redirect();`))).toBe(1);
  }, 60_000);

  it('gives every write to a builder whose own span runs past the budget', () => {
    // The builder's own span holds the deep `try`, so its own walk gives up too: every write reaches
    // the read, the builder among them.
    expect(reports(handler(`let n = 0; let r = response.redirect(); ${DEEP} n = 1; r = urls;`))).toBe(1);
    expect(reports(handler(`let r = response.redirect(); ${DEEP} r = urls;`))).toBe(1);
  }, 60_000);

  it('walks the same builder precisely when its span stays within the budget', () => {
    // The same shapes with a shallow `try`: the shared walk finishes and the overwrite hides the builder.
    const shallow = `${'try {} finally { '.repeat(4)}x();${' }'.repeat(4)}`;
    expect(reports(handler(`let n = 0; let r = response.redirect(); ${shallow} n = 1; r = urls;`))).toBe(0);
    expect(reports(handler(`let r = response.redirect(); ${shallow} r = urls;`))).toBe(0);
  }, 60_000);
});

describe('no-user-controlled-redirect: a builder binding after a jump that ends another binding', () => {
  const linter = new Linter({ configType: 'flat' });
  const config = [{ plugins: { s: { rules: { redirect: noUserControlledRedirectRule } } }, rules: { 's/redirect': 'error' } }];
  const reports = (code: string): number =>
    linter.verify(code, config as never).filter((message) => message.ruleId !== null).length;
  // The counter `n` starts the shared walk before the jump; `r` is then walked over its own statements.
  const handler = (jump: string, builder: string): string =>
    `function h({ request, response }) { let n = 0; n = 1; ${jump} ${builder} r.toPath(request.input('next')); }`;
  const reaches = 'let r = urls; r = response.redirect();';
  const hidden = 'let r = response.redirect(); r = urls;';

  it('reports a builder after a return, a throw, an endless loop or a labeled break', () => {
    expect(reports(handler('return;', reaches))).toBe(1);
    expect(reports(handler('for (;;) { x(); }', reaches))).toBe(1);
    expect(reports(handler('{ throw e; }', reaches))).toBe(1);
    expect(
      reports(
        `function h({ request, response }) { L: { let n = 0; n = 1; break L; ${reaches} r.toPath(request.input('next')); } }`,
      ),
    ).toBe(1);
  });

  it('stays quiet when an overwrite after the jump hides the builder', () => {
    expect(reports(handler('return;', hidden))).toBe(0);
    expect(reports(handler('for (;;) { x(); }', hidden))).toBe(0);
  });
});
