import { ruleTester } from '@noctcore/eslint-test-utils';

import { requireNosniffWithDynamicContentTypeRule } from '../../src/rules/require-nosniff-with-dynamic-content-type';

const TS = 'download.controller.ts';

ruleTester.run('require-nosniff-with-dynamic-content-type', requireNosniffWithDynamicContentTypeRule, {
  valid: [
    // The consumer's download: nosniff right after the dynamic type.
    {
      code: `async function download(res: Response, payload: { mime: string; body: Buffer }) {
  res.setHeader('Content-Type', payload.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(payload.body);
}`,
      filename: TS,
    },
    // Before, in another form, any case.
    { code: `function f(res) { res.set('x-content-type-options', 'nosniff'); res.type(file.mime); res.send(file.body); }`, filename: TS },
    { code: `function f(res) { res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Type': file.mime }); }`, filename: TS },
    { code: `function f(res) { res.header('X-CONTENT-TYPE-OPTIONS', 'nosniff').contentType(file.mime).send(file.body); }`, filename: TS },
    { code: `function f(res) { res.writeHead(200, { 'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff' }); }`, filename: TS },
    { code: `function f(reply) { reply.header('Content-Type', mime); reply.header('X-Content-Type-Options', 'nosniff'); }`, filename: TS },
    // Header names held in consts, both sides.
    {
      code: `const CT = 'Content-Type';
const XCTO = 'X-Content-Type-Options';
function f(res) { res.setHeader(CT, mime); res.setHeader(XCTO, 'nosniff'); }`,
      filename: TS,
    },
    // A const alias is the same response.
    {
      code: `function f(res, req) { const r = res; r.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Type', req.query.t); }`,
      filename: TS,
    },
    // Koa, once ctx is listed.
    {
      code: `function f(ctx) { ctx.set('Content-Type', file.mime); ctx.set('X-Content-Type-Options', 'nosniff'); }`,
      filename: TS,
      options: [{ responseObjects: ['res', 'ctx'] }],
    },
    // Literal types are not dynamic.
    { code: `function f(res) { res.setHeader('Content-Type', 'application/pdf'); }`, filename: TS },
    { code: `function f(res) { res.type('json'); res.contentType(\`text/csv\`); }`, filename: TS },
    { code: `const PDF = 'application/pdf'; function f(res) { res.type(PDF); }`, filename: TS },
    // A const built only from other constants.
    {
      code: `const ATOM = 'application/atom+xml';
const FEED_TYPE = \`\${ATOM}; charset=utf-8\`;
const CSV = 'text/csv' + '; charset=utf-8';
function f(response) { response.setHeader('Content-Type', FEED_TYPE); response.type(CSV); }`,
      filename: TS,
    },
    { code: `function f(res, csv: boolean) { res.type(csv ? 'text/csv' : 'application/json'); }`, filename: TS },
    // Another header, or not a response.
    { code: `function f(res) { res.setHeader('Content-Disposition', disposition); }`, filename: TS },
    { code: `function f(headers) { headers.set('Content-Type', mime); }`, filename: TS },
    { code: `function f(req) { req.type(mime); }`, filename: TS },
    // A helper that sets the header.
    {
      code: `function f(res) { res.setHeader('Content-Type', mime); applySecurityHeaders(res); }`,
      filename: TS,
      options: [{ helpers: ['applySecurityHeaders'] }],
    },
    {
      code: `function f(res) { res.type(mime); this.headers.noSniff(res); }`,
      filename: TS,
      options: [{ helpers: ['headers.noSniff'] }],
    },
    // Configured response objects replace the defaults.
    { code: `function f(res) { res.type(mime); }`, filename: TS, options: [{ responseObjects: ['out'] }] },
  ],
  invalid: [
    {
      code: `async function download(res: Response, payload: { mime: string; body: Buffer }) {
  res.setHeader('Content-Type', payload.mime);
  res.end(payload.body);
}`,
      filename: TS,
      errors: [{ messageId: 'missingNosniff', line: 2 }],
    },
    { code: `function f(res) { res.type(file.mime).send(file.body); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    { code: `function f(res) { res.contentType(mime); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    { code: `function f(res) { res.set('content-type', mime); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    { code: `function f(res) { res.set({ 'Content-Type': mime }); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    { code: `function f(response) { response.status(200).header('Content-Type', \`\${type}\`); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    // A handler parameter by its place, whatever its name.
    { code: `app.get('/file', (req, out) => { out.type(mime); out.send(body); });`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    // nosniff in another function does not count.
    {
      code: `function f(res) { res.type(mime); }
function g(res) { res.setHeader('X-Content-Type-Options', 'nosniff'); }`,
      filename: TS,
      errors: [{ messageId: 'missingNosniff' }],
    },
    // The header with another value is not nosniff.
    { code: `function f(res) { res.type(mime); res.setHeader('X-Content-Type-Options', 'none'); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
    // nosniff on another response, or on a Map, is not this response's header.
    {
      code: `function f(res, res2, req) { res.setHeader('Content-Type', req.query.t); res2.setHeader('X-Content-Type-Options', 'nosniff'); }`,
      filename: TS,
      options: [{ responseObjects: ['res', 'res2'] }],
      errors: [{ messageId: 'missingNosniff' }],
    },
    {
      code: `function f(res, m: Map<string, string>) { res.type(mime); m.set('X-Content-Type-Options', 'nosniff'); }`,
      filename: TS,
      errors: [{ messageId: 'missingNosniff' }],
    },
    // A header name in a const.
    {
      code: `const CT = 'Content-Type';
function f(res) { res.setHeader(CT, mime); }`,
      filename: TS,
      errors: [{ messageId: 'missingNosniff' }],
    },
    {
      code: `function f(ctx) { ctx.set('Content-Type', file.mime); }`,
      filename: TS,
      options: [{ responseObjects: ['res', 'ctx'] }],
      errors: [{ messageId: 'missingNosniff' }],
    },
    // An alias of another object is not the response.
    {
      code: `function f(res, m: Map<string, string>) { const r = m; r.set('X-Content-Type-Options', 'nosniff'); res.type(mime); }`,
      filename: TS,
      errors: [{ messageId: 'missingNosniff' }],
    },
    // An unlisted helper.
    { code: `function f(res) { res.type(mime); applySecurityHeaders(res); }`, filename: TS, errors: [{ messageId: 'missingNosniff' }] },
  ],
});

// A `with` object may stand in for any name its body reads that is declared
// outside the body, so a proof cannot rely on what that binding holds (#403).
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
ruleTester.run("require-nosniff-with-dynamic-content-type: a value read inside a with body", requireNosniffWithDynamicContentTypeRule, {
  valid: [
    // A const declared inside the body is read as written.
    { code: "function f(req, res) { with (req.query) { const PDF = 'application/pdf'; res.type(PDF); } }", ...WITH_SCRIPT },
    // Nosniff set outside the body still counts for a type set inside it (#431).
    { code: "function f(req, res, o, t) { res.set('X-Content-Type-Options', 'nosniff'); with (o) { res.type(t); } }", ...WITH_SCRIPT },
    // So does a configured member response or helper read outside any body.
    { code: "function f(ctx, o, t) { ctx.res.set('X-Content-Type-Options', 'nosniff'); with (o) {} ctx.res.type(t); }", ...WITH_SCRIPT, options: [{ responseObjects: ['ctx.res'] }] },
    { code: "function f(res, o, t) { applySecurityHeaders(res); with (o) {} res.type(t); }", ...WITH_SCRIPT, options: [{ helpers: ['applySecurityHeaders'] }] },
  ],
  invalid: [
    // A const type.
    { code: "function f(req, res) { const PDF = 'application/pdf'; with (req.query) { res.type(PDF); } }", ...WITH_SCRIPT, errors: [{ messageId: 'missingNosniff' }] },
    // A const nosniff header name does not prove the header is set.
    { code: "function f(req, res, t) { const X = 'X-Content-Type-Options'; with (req.query) { res.set(X, 'nosniff'); } res.type(t); }", ...WITH_SCRIPT, errors: [{ messageId: 'missingNosniff' }] },
    // A const Content-Type header name still finds the sink.
    { code: "function f(req, res, t) { const CT = 'Content-Type'; with (req.query) { res.set(CT, t); } }", ...WITH_SCRIPT, errors: [{ messageId: 'missingNosniff' }] },
    // A response alias read inside `with` does not prove nosniff was set (#431).
    { code: "function f(req, res, o, t) { const r = res; with (o) { r.set('X-Content-Type-Options', 'nosniff'); } res.type(t); }", ...WITH_SCRIPT, errors: [{ messageId: 'missingNosniff' }] },
    { code: "function f(req, res, o, t) { with (o) { res.set('X-Content-Type-Options', 'nosniff'); } res.type(t); }", ...WITH_SCRIPT, errors: [{ messageId: 'missingNosniff' }] },
    // A configured member response or helper read inside `with` does not prove it either.
    { code: "function f(ctx, o, t) { with (o) { ctx.res.set('X-Content-Type-Options', 'nosniff'); } ctx.res.type(t); }", ...WITH_SCRIPT, options: [{ responseObjects: ['ctx.res'] }], errors: [{ messageId: 'missingNosniff' }] },
    { code: "function f(res, o, t) { with (o) { applySecurityHeaders(res); } res.type(t); }", ...WITH_SCRIPT, options: [{ helpers: ['applySecurityHeaders'] }], errors: [{ messageId: 'missingNosniff' }] },
  ],
});
