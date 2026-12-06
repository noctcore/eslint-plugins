import { ruleTester } from '@noctcore/eslint-test-utils';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

const TS = 'handler.ts';
const TSX = 'page.tsx';
const html = [{ messageId: 'unescapedHtmlResponse' as const }];
const where = [{ messageId: 'unsafeContext' as const }];
const raw = [{ messageId: 'rawTemplateValue' as const }];
const dollar = [{ messageId: 'dollarReplacement' as const }];

const PURIFY = "import DOMPurify from 'isomorphic-dompurify';";
const SANITIZE = "import sanitizeHtml from 'sanitize-html';";
const NUNJUCKS = "import nunjucks from 'nunjucks';";
const CHAIN =
  ".replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;')";

ruleTester.run('no-unescaped-html-response', noUnescapedHtmlResponseRule, {
  valid: [
    // Not HTML, or not a response body.
    { code: 'res.json({ name });', filename: TS },
    { code: 'res.send(data);', filename: TS },
    { code: "res.send('Hello ' + name);", filename: TS },
    { code: 'res.send(`count: ${count}`);', filename: TS },
    { code: "logger.send('<p>' + name + '</p>');", filename: TS },
    { code: "res.send('<p>Hello</p>');", filename: TS },
    { code: "const FOOTER = '<footer>v1</footer>'; res.send(`<main>ok</main>${FOOTER}`);", filename: TS },
    // Escaped, sanitized or numeric parts.
    { code: "res.send('<p>' + escapeHtml(name) + '</p>');", filename: TS },
    { code: "import he from 'he'; res.status(200).send(`<p>${he.encode(name)}</p>`);", filename: TS },
    {
      code: `${PURIFY} const clean = DOMPurify.sanitize(comment); const shown = clean; res.send('<div>' + shown + '</div>');`,
      filename: TS,
    },
    {
      code: `${PURIFY} res.end('<section>' + DOMPurify.sanitize(marked.parse(body)) + '</section>');`,
      filename: TS,
    },
    { code: `const safe = input${CHAIN}; res.send(\`<p>\${safe}</p>\`);`, filename: TS },
    { code: "res.send('<p>' + items.length + ' items, ' + Number(total) + ' total</p>');", filename: TS },
    { code: 'res.send(`<p>${price.toFixed(2)}</p>`);', filename: TS },
    { code: "res.send(`<li class=\"${active ? 'on' : 'off'}\">x</li>`);", filename: TS },
    { code: 'res.send(`<p>Generated ${new Date().toISOString()}</p>`);', filename: TS },
    // Values checked before the response.
    {
      code: "function h(req, res) { const sort = String(req.query.sort); if (!/^(asc|desc)$/.test(sort)) { res.status(400).json({ error: 'sort' }); return; } res.send('<p>' + sort + '</p>'); }",
      filename: TS,
    },
    {
      code: "function h(req, res) { const tag = req.query.tag; if (!/^[a-zA-Z0-9 _.#%-]+$/.test(tag)) return; res.send(`<p>${tag}</p>`); }",
      filename: TS,
    },
    // In element text, `'` and `"` are plain text: a guard only has to refuse `<` and `&`.
    {
      code: "function h(bio, res) { if (!/^[\\w\\s.,'-]{1,200}$/.test(bio)) return; res.end(`<p>${bio}</p>`); }",
      filename: TS,
    },
    // A literal allowlist proves a value even in a script element.
    {
      code: "function h(req, res) { const sort = req.query.sort; if (!['asc', 'desc'].includes(sort)) return; res.send(`<script>var sort = '${sort}';</script>`); }",
      filename: TS,
    },
    // A non-HTML content type set on every path first.
    { code: "function h(res, name) { res.type('text/plain'); res.send('<p>' + name + '</p>'); }", filename: TS },
    {
      code: "function h(res, name) { res.set('Content-Type', 'application/json'); res.end(`{\"html\": \"<p>${name}</p>\"}`); }",
      filename: TS,
    },
    { code: "function h(res, name) { res.type('text').send('<p>' + name + '</p>'); }", filename: TS },
    {
      code: "function h(res, name) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('<p>' + name + '</p>'); }",
      filename: TS,
    },
    // A configured escaper.
    { code: "res.send('<p>' + toHtml(name) + '</p>');", filename: TS, options: [{ sanitizers: ['toHtml'] }] },
    {
      code: "res.send('<p>' + utils.toHtml(name) + '</p>');",
      filename: TS,
      options: [{ sanitizers: ['utils.toHtml'] }],
    },
    // Templates: escaped by default, or a raw key bound to a safe value.
    { code: `${NUNJUCKS} nunjucks.renderString('<p>{{ bio }}</p>', { bio: input });`, filename: TS },
    { code: `${NUNJUCKS} nunjucks.renderString('<p>{{ user.bio }}</p>', { user: req.user });`, filename: TS },
    {
      code: `${NUNJUCKS} ${PURIFY} nunjucks.renderString('<p>{{ bio | safe }}</p>', { bio: DOMPurify.sanitize(input) });`,
      filename: TS,
    },
    {
      code: `${NUNJUCKS} const shown = input${CHAIN}; nunjucks.renderString('<p>{{ bio | safe }}</p>', { bio: shown });`,
      filename: TS,
    },
    { code: `${NUNJUCKS} nunjucks.renderString('<p>{{ bio | escape }}</p>', { bio: input });`, filename: TS },
    { code: "ejs.render('<p><%= bio %></p>', { bio: input });", filename: TS },
    { code: `${NUNJUCKS} nunjucks.renderString(template, { bio: input });`, filename: TS },
    {
      code: `${NUNJUCKS} nunjucks.renderString('<p>{{ bio | safe }}</p>', { title: input, bio: '<b>fixed</b>' });`,
      filename: TS,
    },
    {
      code: `${NUNJUCKS} ${PURIFY} nunjucks.renderString('<p>{{ user.bio | safe }}</p>', { user: { bio: DOMPurify.sanitize(input) } });`,
      filename: TS,
    },
    // Escapers imported from their modules under any name.
    { code: "import { encode } from 'he'; res.send('<p>' + encode(comment) + '</p>');", filename: TS },
    { code: "import * as entities from 'he'; res.send(`<p>${entities.encode(comment)}</p>`);", filename: TS },
    { code: "const esc = require('escape-html'); res.send('<p>' + esc(comment) + '</p>');", filename: TS },
    { code: "const { escape: e } = require('lodash'); res.send('<p>' + e(comment) + '</p>');", filename: TS },
    { code: "import _ from 'lodash'; res.send('<p>' + _.escape(comment) + '</p>');", filename: TS },
    { code: "const xss = require('xss'); res.send('<p>' + xss(comment) + '</p>');", filename: TS },
    { code: "import { filterXSS } from 'xss'; res.send('<p>' + filterXSS(comment) + '</p>');", filename: TS },
    {
      code: "import createDOMPurify from 'dompurify'; const purify = createDOMPurify(window); res.send('<p>' + purify.sanitize(comment) + '</p>');",
      filename: TS,
    },
    // React escapes the text it renders.
    {
      code: "import { renderToString } from 'react-dom/server'; res.send('<!doctype html><div id=\"root\">' + renderToString(app) + '</div>');",
      filename: TS,
    },
    // A Unicode letter class with the `u` flag admits no markup.
    {
      code: "function h(req, res) { const bio = String(req.body.bio); if (!/^[\\p{L}\\p{N} .,-]{0,200}$/u.test(bio)) return res.status(400).end(); res.send('<p>' + bio + '</p>'); }",
      filename: TS,
    },
    // `.replace` chains: global, every character consumed, plain text written.
    {
      code: "res.send('<p>' + q.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\"', '&quot;') + '</p>');",
      filename: TS,
    },
    { code: "res.send('<p>' + q.replace(/[&<>\"]/g, '') + '</p>');", filename: TS },
    {
      code: "const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }; res.send(`<a title='${q.replace(/[&<>\"']/g, (c) => MAP[c])}'>x</a>`);",
      filename: TS,
    },
    {
      code: "res.send('<p>' + q.replace(/[&<>\"]/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }) + '</p>');",
      filename: TS,
    },
    { code: "import he from 'he'; res.send('<p>' + he.encode(q).replace(/\\n/g, '<br>') + '</p>');", filename: TS },
    // Escaping that fits where the value lands.
    { code: "res.send(`<a href=\"/users/${escapeHtml(id)}\">profile</a>`);", filename: TS },
    { code: 'res.send(`<a href="${encodeURIComponent(next)}">next</a>`);', filename: TS },
    { code: 'res.send(`<img src=${encodeURIComponent(name)}>`);', filename: TS },
    { code: "import he from 'he'; res.send(`<a title='${he.encode(name)}'>x</a>`);", filename: TS },
    { code: 'res.send(`<div onclick="open(${Number(id)})">x</div>`);', filename: TS },
    { code: 'res.send(`<textarea>${escapeHtml(note)}</textarea>`);', filename: TS },
    { code: 'res.send(`<!-- ${escapeHtml(note)} --><p>x</p>`);', filename: TS },
    {
      code: "import serialize from 'serialize-javascript'; res.send(`<script>window.__STATE__ = ${serialize(state)};</script>`);",
      filename: TS,
    },
    // Division and closed regex literals leave the lexer in code position.
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>const a = b\nconst c = d / 2\nvar s = ${serialize(req.query.q)};</script>`); }", filename: TS, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>function f() { return 1 } // it's\nvar s = ${serialize(req.query.q)};</script>`); }", filename: TS, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>if (a) { b() } /* it's */ var s = ${serialize(req.query.q)};</script>`); }", filename: TS, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var i = 1, n = 2; i\nn / 2; var s = ${serialize(req.query.q)};</script>`); }", filename: TS, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var r = a.b / c; var s = ${serialize(req.query.q)};</script>`); }", filename: TS, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var r = a / ${serialize(req.query.q)};</script>`); }', filename: TS, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var x = a / b / c; var s = ${serialize(req.query.q)};</script>`); }', filename: TS, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>x = /\'/; var s = ${serialize(req.query.q)};</script>`); }', filename: TS, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var m = (a + b) / 2; f(g(1)) / 3; var s = ${serialize(req.query.q)};</script>`); }', filename: TS, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>function f(s) { return /\'/.test(s) } var s = ${serialize(req.query.q)};</script>`); }', filename: TS, },
    // Serialized JSON in code position: after a closed string (escaped quotes included), a comment, or in `${}`.
    {
      code: "import serialize from 'serialize-javascript'; res.send(`<script>var a = 'it\\'s'; /* \"x */ // 'y\nvar s = ${serialize(state)};</script>`);",
      filename: TS,
    },
    {
      code: "import serialize from 'serialize-javascript'; res.send(`<script>var t = \\`x ${'${'}${serialize(state)}}\\`; var u = ${serialize(other)};</script>`);",
      filename: TS,
    },
    {
      code: "import htmlescape from 'htmlescape'; res.send(`<script>var a = ${htmlescape(one)}, b = ${htmlescape(two)};</script>`);",
      filename: TS,
    },
    // A same-file function named like a configured escaper is judged by its body, which here encodes everything.
    { code: "function escapeHtml(s) { return String(s)" + CHAIN + "; } res.send(`<p>${escapeHtml(q)}</p>`);", filename: TS },
    {
      code: "function escapeHtml(s) { return String(s)" + CHAIN + "; } res.send(`<p>${escapeHtml(q)}</p>`);",
      filename: TS,
      options: [{ sanitizers: ['escapeHtml'] }],
    },
    // The name is trusted for an import from a module this file cannot see into.
    { code: "import { escapeHtml } from './util'; res.send(`<p>${escapeHtml(q)}</p>`);", filename: TS },
    { code: "function escapeHtml(s) { return String(s)" + CHAIN + ".replace(/'/g, '&#39;'); } res.send(`<a title='${escapeHtml(t)}'>x</a>`);", filename: TS },
    // Sanitizer options that keep protection on.
    {
      code: `${SANITIZE} res.send('<p>' + sanitizeHtml(bio, { allowedTags: ['b', 'i', 'a'], allowedAttributes: { a: ['href'] } }) + '</p>');`,
      filename: TS,
    },
    {
      code: `${SANITIZE} const OPTIONS = { allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img']) }; res.send('<p>' + sanitizeHtml(bio, OPTIONS) + '</p>');`,
      filename: TS,
    },
    {
      code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(bio, { ALLOWED_TAGS: ['b', 'i'], ALLOWED_ATTR: ['title'] }) + '</p>');`,
      filename: TS,
    },
    // String building followed through accumulators, joins and helpers.
    {
      code: "const ROWS = [['north', 12], ['south', 7]]; function h(res) { let html = '<table>'; for (const [region, total] of ROWS) { html += '<tr><td>' + region + '</td><td>' + total + '</td></tr>'; } html += '</table>'; res.send(html); }",
      filename: TS,
    },
    {
      code: 'function h(res, items) { res.send(`<ul>${items.map((item) => `<li>${escapeHtml(item.name)}</li>`).join(\'\')}</ul>`); }',
      filename: TS,
    },
    {
      code: 'function row(cell) { return `<td>${escapeHtml(cell)}</td>`; } function h(res, name) { res.send(`<tr>${row(name)}</tr>`); }',
      filename: TS,
    },
    { code: 'function h(res, user) { res.send(`<p>${user && escapeHtml(user.name)}</p>`); }', filename: TS },
    {
      code: 'function h(res, items) { res.send(`<ul>${items.map((item) => { const name = escapeHtml(item.name); return `<li>${name}</li>`; }).join(\'\')}</ul>`); }',
      filename: TS,
    },
    { code: 'res.send(`<a href=" JavaScript:void(${Number(id)})">x</a>`);', filename: TS },
    { code: "const STRIP = /[&<>\"]/g; res.send('<p>' + q.replace(STRIP, '') + '</p>');", filename: TS },
    { code: "function h(reply, name) { reply.type('application/json').send(`<p>${name}</p>`); }", filename: TS },
    { code: "function h(ctx, name) { ctx.type = 'text/plain'; ctx.body = '<p>' + name + '</p>'; }", filename: TS },
    // Sinks that send text unless an HTML type is set.
    { code: "function h(reply, name) { reply.send('<p>' + name + '</p>'); }", filename: TS },
    { code: "function h(ctx, name) { ctx.body = 'Hello ' + name + '<br>'; }", filename: TS },
    { code: "export function GET(req) { return new Response(`<p>${req.url}</p>`); }", filename: TS },
    // A global sanitizer config that keeps protection on, or set on another instance.
    {
      code: "import { sanitize, setConfig } from 'isomorphic-dompurify'; setConfig({ ALLOWED_TAGS: ['b'], ADD_URI_SAFE_ATTR: ['title'], ADD_DATA_URI_TAGS: ['img'] }); res.send('<div>' + sanitize(q) + '</div>');",
      filename: TS,
    },
    {
      code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(q, { NAMESPACE: 'http://www.w3.org/1999/xhtml', PARSER_MEDIA_TYPE: 'text/html' }) + '</p>');`,
      filename: TS,
    },
    {
      code: "import createDOMPurify from 'dompurify'; const purify = createDOMPurify(window); const loose = createDOMPurify(window); loose.setConfig({ ADD_TAGS: ['script'] }); res.send('<p>' + purify.sanitize(q) + '</p>');",
      filename: TS,
    },
    // Shared defaults only read, copied or handed to the sanitizer.
    {
      code: `${SANITIZE} const count = sanitizeHtml.defaults.allowedTags.length; res.send('<p>' + count + sanitizeHtml(q, { allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img']) }) + '</p>');`,
      filename: TS,
    },
    {
      code: "const xss = require('xss'); const list = xss.getDefaultWhiteList(); list.img.push('onerror'); res.send('<p>' + xss(q) + '</p>');",
      filename: TS,
    },
    { code: `${SANITIZE} res.send('<p>' + sanitizeHtml(q, { allowedAttributes: { '*': ['data-*'] }, allowedSchemesByTag: { img: ['data'] } }) + '</p>');`, filename: TS },
    { code: `${SANITIZE} res.send('<p>' + sanitizeHtml(q, { allowedSchemes: ['data', 'https'] }) + '</p>');`, filename: TS },
    // React rendering with inner HTML that is constant or sanitized.
    {
      code: `import { renderToString } from 'react-dom/server'; ${PURIFY} function Bio({ bio }) { return <p dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(bio) }} />; } res.send('<div id="root">' + renderToString(<main><Bio bio={q} /><i dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} /></main>) + '</div>');`,
      filename: TSX,
    },
    { code: "import { renderToString } from 'react-dom/server'; res.send(renderToString(<p>{q}</p>));", filename: TSX },
    { code: "import { renderToString } from 'react-dom/server'; res.send(renderToString(<i dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} />));", filename: TSX },
    { code: "import { renderToString } from 'react-dom/server'; res.json({ markup: renderToString(<p dangerouslySetInnerHTML={{ __html: q }} />) });", filename: TSX },
    // EJS options that keep escaping and read a custom delimiter.
    { code: "ejs.render('<p><?= bio ?></p>', { bio: input }, { delimiter: '?' });", filename: TS },
    { code: "ejs.render('<p><%= bio %></p>', { bio: input }, { cache: true, filename: 'bio.ejs', rmWhitespace: true });", filename: TS },
    { code: "ejs.render('<p><?= bio ?></p>', { bio: input, delimiter: '?' });", filename: TS },
    // Constant text, dotted escapers that are imported, and data blocks.
    {
      code: "import serialize from 'serialize-javascript'; const OPEN = 'window.S = '; export function h(req, res) { res.send(`<script>${OPEN}${serialize(req.query.q)}</script>`); }",
      filename: TS,
    },
    {
      code: "import utils from './utils'; res.send('<p>' + utils.escapeHtml(q) + '</p>');",
      filename: TS,
      options: [{ sanitizers: ['utils.escapeHtml'] }],
    },
    {
      code: "const utils = require('./utils'); res.send('<p>' + utils.escapeHtml(q) + '</p>');",
      filename: TS,
      options: [{ sanitizers: ['utils.escapeHtml'] }],
    },
    {
      code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var a = 1// n\nb / 2; var s = ${serialize(req.query.q)};</script>`); }",
      filename: TS,
    },
    {
      code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var a = [...b], c = 1.5 / 2, d = x\u00B7y / 2; var s = ${serialize(req.query.q)};</script>`); }",
      filename: TS,
    },
    {
      code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"application/json\" id=\"state\">${serialize(req.query.q)}</script>`); }",
      filename: TS,
    },
    {
      code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"application/ld+json\">'${serialize(req.query.q)}'</script>`); }",
      filename: TS,
    },
    { code: "export function h(req, res) { res.send(`<script type=\"text/plain\"><p>${escapeHtml(req.query.q)}</p></script>`); }", filename: TS },
    {
      code: "export function h(req, res) { res.send(`<script><!-- a --></script><p>${escapeHtml(req.query.q)}</p>`); }",
      filename: TS,
    },
    // Markup through calls, tags, placeholders and accumulators, escaped.
    { code: "export function h(req, res) { res.send(layout(`<h1>${escapeHtml(req.query.q)}</h1>`)); }", filename: TS },
    { code: "import { safeHtml } from 'common-tags'; export function h(req, res) { res.send(safeHtml`<h1>${req.query.q}</h1>`); }", filename: TS },
    { code: `export function h(req, res) { res.send(\`<a href="${' '.repeat(300)}/s?q=\${encodeURIComponent(req.query.q)}">x</a>\`); }`, filename: TS },
    { code: `export function h(req, res) { res.send(\`<a href="https${'\\t'.repeat(300)}://x.test/\${escapeHtml(req.query.q)}">x</a>\`); }`, filename: TS },    { code: "ejs.render('<p><%= bio %></p>', { ...opts, bio: escapeHtml(input) });", filename: TS },
    { code: "import utils from './utils'; utils.cache = new Map(); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require('./utils'); Object.assign(other, utils); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: `${PURIFY} DOMPurify.setConfig.apply(null, [{ ALLOWED_TAGS: ['b'] }]); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS },
    { code: "import utils from './utils'; if (utils) { res.send('<p>' + utils.escapeHtml(q) + '</p>'); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from './utils'; const keys = Object.keys(utils); log(typeof utils, keys); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from './utils'; const u2 = utils; log(u2.version, u2.escapeHtml.name); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "globalThis.config = load(); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from './utils'; const n = Object.keys(utils.html).length; log(n); res.send('<p>' + utils.html.escape(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }] },
    // A replacer function's result is written as is, with no `$` patterns.
    { code: "const TPL = '<h1>{{name}}</h1>'; export function h(req, res) { res.send(TPL.replace('{{name}}', () => escapeHtml(req.query.q))); }", filename: TS },
    { code: "const TPL = '<a href=\"/s?q={{q}}\">x</a>'; export function h(req, res) { res.send(TPL.replace('{{q}}', encodeURIComponent(req.query.q))); }", filename: TS },
    {
      code: "const TPL = '<p>{{a}}</p><p>{{b}}</p>'; export function h(req, res) { res.send(TPL.replace('{{a}}', () => escapeHtml(req.query.a)).replace('{{b}}', () => escapeHtml(req.query.b))); }",
      filename: TS,
    },
    // A call from elsewhere given escaped markup and constants, with no author tag around it.
    { code: "export function h(req, res) { res.send(layout(`<main>${escapeHtml(req.query.q)}</main>`, 'Title', 2)); }", filename: TS },
    {
      code: "export function h(res, list) { const rows = []; for (const r of list) rows.push('<li>' + escapeHtml(r.name) + '</li>'); res.send('<ul>' + rows.join('') + '</ul>'); }",
      filename: TS,
    },
    {
      code: "export function h(res, items) { res.send(`<ul>${items.map((i) => { if (i.hidden) return ''; return `<li>${escapeHtml(i.name)}</li>`; }).join('')}</ul>`); }",
      filename: TS,
    },
    // Nest handlers that do not send their return value as HTML.
    {
      code: "import { Controller, Get, Header, Query } from '@nestjs/common'; @Controller() class C { @Get() @Header('Content-Type', 'text/plain') find(@Query('q') q: string) { return `<h1>${q}</h1>`; } }",
      filename: TS,
    },
    {
      code: "import { Controller, Get, Query, Render } from '@nestjs/common'; @Controller() class C { @Get() @Render('page') find(@Query('q') q: string) { return { q }; } }",
      filename: TS,
    },
    {
      code: "import { Controller, Get, Query, Res } from '@nestjs/common'; @Controller() class C { @Get() find(@Query('q') q: string, @Res() res) { res.json({ q }); return `<h1>${q}</h1>`; } }",
      filename: TS,
    },
    {
      code: "import * as common from '@nestjs/common'; @common.Controller() class C { @common.Get() @common.Header('Content-Type', 'application/json') find(@common.Query('q') q = '') { return `<h1>${q}</h1>`; } }",
      filename: TS,
    },
    {
      code: "import * as common from '@nestjs/common'; @common.Controller() class C { @common.Get() find(@common.Query('q') q = '', @common.Res() res = null) { res.json({ q }); return `<h1>${q}</h1>`; } }",
      filename: TS,
    },
    { code: "export function h(req, res) { res.send(layout('<h1>'.concat(escapeHtml(req.query.q), '</h1>'))); }", filename: TS },
    { code: "class C { find(q: string) { return `<h1>${q}</h1>`; } }", filename: TS },
    // URLs, comments and meta content where the value is safe.
    { code: "export function h(req, res) { res.send(`<img src=\"data:image/png;base64,${encodeURIComponent(req.query.b)}\"><iframe src=\"https://x.test/?q=${encodeURIComponent(req.query.q)}\"></iframe>`); }", filename: TS },
    { code: "export function h(req, res) { res.send(`<!-- ${escapeHtml(req.query.q)} --><a href=\"/s?a=1&amp;q=${encodeURIComponent(req.query.q)}\">s</a>`); }", filename: TS },
    { code: "export function h(req, res) { res.send(`<meta name=\"description\" content=\"${escapeHtml(req.query.d)}\"><meta http-equiv=\"refresh\" content=\"5;url=/home?q=${encodeURIComponent(req.query.q)}\">`); }", filename: TS },
    { code: `${NUNJUCKS} nunjucks.renderString('{% set b = bio %}<p>{{ b }}</p>', { bio: input });`, filename: TS },
    // Other frameworks: no HTML type, or no branch that starts with markup.
    { code: "fastify.get('/', async (request, reply) => { return `<h1>${request.query.q}</h1>`; });", filename: TS },
    { code: "function h(ctx, ok) { ctx.body = ok ? 'Done' : 'Failed: ' + ctx.query.q + '<br>'; }", filename: TS },  ],
  invalid: [
    // A same-file function with a configured name is judged by its body, not its name.
    {
      code: "function escapeHtml(str) { return str.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('\"', '&quot;'); }\nexport function h(req, res) { res.send('<p>Results for ' + escapeHtml(req.query.q) + '</p>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function escapeHtml(str) { return str.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('\"', '&quot;'); }\nexport function h(req, res) { res.send('<p>Results for ' + escapeHtml(req.query.q) + '</p>'); }",
      filename: TS,
      options: [{ sanitizers: ['escapeHtml'] }],
      errors: html,
    },
    {
      code: "const htmlEscape = (s) => String(s).replace(/[&<>\"]/, (c) => '&#' + c.charCodeAt(0) + ';');\nexport function h(req, res) { res.send('<p>' + htmlEscape(req.query.q) + '</p>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function escapeHtml(s) { return String(s); }\nexport function h(req, res) { res.send('<p>' + escapeHtml(req.query.q) + '</p>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function escapeHtml(s) { return String(s); }\nexport function h(req, res) { res.send('<p>' + escapeHtml(req.query.q) + '</p>'); }",
      filename: TS,
      options: [{ sanitizers: ['escapeHtml'] }],
      errors: html,
    },
    {
      code: "const escapeHtml = (s) => s.replace('<', '&lt;');\nexport function h(req, res) { res.send('<p>' + escapeHtml(req.query.q) + '</p>'); }",
      filename: TS,
      errors: html,
    },
    // Whitespace ends a word, a property is never a keyword, and a `/` after `}` or a contextual keyword is unknown.
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>if (a) x = y\nelse /'/.test(s) ? 'n' : '${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>function f(c) {\n  const q = c\n  return /'/.test(q) ? '${serialize(req.query.q)}' : ''\n}</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>let m = s\nif (m) /'/.test(m) && f('${serialize(req.query.q)}')</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var a = {} / '/; var b = ${serialize(req.query.q)}; //'</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var a = function(){} / '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var r = a.return / 2, s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var r = a.with(0, 1) / 2, s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var r = a.if(x) / 2, s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var of = 4; var r = of / 2; var s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var await = 4; var r = await / 2; var s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var yield = 4; var r = yield / 2; var s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>i\nn / 2, s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where, },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>for (const ch of /'/.exec(s)) f('${serialize(req.query.q)}')</script>`); }", filename: TS, errors: where, },
    // A quote inside a regex literal opens no string; a value in a regex body is not code.
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var ok = /^[a-z\']+$/.test(n); var s = \'${serialize(req.query.q)}\';</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var re = /\'/g; var s = \'${serialize(req.query.q)}\';</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var re = /"/g; var s = "${serialize(req.query.q)}";</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var re = /\\`/g; var s = \\`${serialize(req.query.q)}\\`;</script>`); }', filename: TS, errors: where, },
    { code: 'import htmlescape from \'htmlescape\';\nexport function h(req, res) { res.send(`<script>var re = /${htmlescape(req.query.q)}/i;</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var re = /${serialize(req.query.q)}/i;</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>if (a) /\'/.test(s); var s = \'${serialize(req.query.q)}\';</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var x = i++ / 2 + \'/\' + \'${serialize(req.query.q)}\';</script>`); }', filename: TS, errors: where, },
    { code: 'import serialize from \'serialize-javascript\';\nexport function h(req, res) { res.send(`<script>var re = /[/\']/; var s = \'${serialize(req.query.q)}\';</script>`); }', filename: TS, errors: where, },
    // Serialized JSON inside a JS string, template or comment can close it.
    {
      code: "import serialize from 'serialize-javascript';\nres.send(`<script>window.__STATE__ = JSON.parse('${serialize(req.query.q, { isJSON: true })}');</script>`);",
      filename: TS,
      errors: where,
    },
    {
      code: "import serialize from 'serialize-javascript';\nres.send(`<script>var s = \"${serialize(req.query.q)}\";</script>`);",
      filename: TS,
      errors: where,
    },
    {
      code: "import serialize from 'serialize-javascript';\nres.send(`<script>var s = \\`${serialize(req.query.q)}\\`;</script>`);",
      filename: TS,
      errors: where,
    },
    {
      code: "import htmlescape from 'htmlescape'; res.send(`<script>var s = 'a\\\\'b ${htmlescape(q)}';</script>`);",
      filename: TS,
      errors: where,
    },
    {
      code: "import serialize from 'serialize-javascript'; res.send(`<script>// note\n/* ${serialize(q)} */</script>`);",
      filename: TS,
      errors: where,
    },
    { code: "res.send('<div>' + data + '</div>');", filename: TS, errors: html },
    {
      code: "function h(req, res) { const raw = req.cookies.session; const data = raw && raw.length > 0 ? raw : 'default'; res.send('<div>' + data + '</div>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function h(req, res) { const data = decodeURIComponent(req.query.id); res.set('Content-Type', 'text/html; charset=utf-8'); res.end('<section>' + data + '</section>'); }",
      filename: TS,
      errors: html,
    },
    { code: 'res.status(200).send(`<h1>Hello ${name}</h1>`);', filename: TS, errors: html },
    { code: "response.write('<li>' + item.title + '</li>');", filename: TS, errors: html },
    {
      code: "async function h(res) { const row = await db.query('SELECT name FROM users'); const data = `${row.name}`; res.send('<div>' + data + '</div>'); }",
      filename: TS,
      errors: html,
    },
    { code: "const page = '<html><body>' + body + '</body></html>'; res.send(page);", filename: TS, errors: html },
    // The outermost call decides.
    {
      code: `${PURIFY} res.send('<div>' + marked.parse(DOMPurify.sanitize(body)) + '</div>');`,
      filename: TS,
      errors: html,
    },
    // Escape chains that miss a character or only hit the first match.
    { code: "res.send('<p>' + input.replace(/</g, '&lt;') + '</p>');", filename: TS, errors: html },
    {
      code: "res.send('<p>' + q.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('\"', '&quot;') + '</p>');",
      filename: TS,
      errors: html,
    },
    { code: "res.send('<p>' + q.replace(/[&<>\"]/, '') + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + q.replace(/[&<>\"]/g, (c) => c) + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + q.replace(/[&<>\"]/gy, '') + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + q.replace(/[&<>\"]/g, '$&') + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + q.replace(/[&<>\"]*/g, '') + '</p>');", filename: TS, errors: html },
    { code: `res.send('<p>' + q${CHAIN}.replace(/&lt;/g, '<') + '</p>');`, filename: TS, errors: html },
    {
      code: "const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }; res.send('<p>' + q.replace(/[&<>\"]/g, (c) => MAP[c] || c) + '</p>');",
      filename: TS,
      errors: html,
    },
    {
      code: "const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }; MAP['<'] = '<'; res.send('<p>' + q.replace(/[&<>\"]/g, (c) => MAP[c]) + '</p>');",
      filename: TS,
      errors: html,
    },
    // Near misses of a guard.
    {
      code: "function h(req, res) { const tag = req.query.tag; if (!/^[\\\\w<>]+$/.test(tag)) return; res.send(`<p>${tag}</p>`); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function h(req, res) { const tag = req.query.tag; if (!/^(a|b)$/.test(tag)) { log(tag); } res.send(`<p>${tag}</p>`); }",
      filename: TS,
      errors: html,
    },
    // A regex guard proves no script element value.
    {
      code: "function h(req, res) { const n = req.query.n; if (!/^[a-z=]+$/.test(n)) return; res.send(`<script>var n = ${n};</script>`); }",
      filename: TS,
      errors: where,
    },
    // An HTML content type does not excuse it, nor a plain type set on one path only.
    { code: "function h(res, name) { res.type('html'); res.send('<p>' + name + '</p>'); }", filename: TS, errors: html },
    {
      code: "function h(res, name, asJson) { if (asJson) res.type('application/json'); res.send('<p>' + name + '</p>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function h(res, name) { res.type('text/plain'); res.type('image/svg+xml'); res.send('<p>' + name + '</p>'); }",
      filename: TS,
      errors: html,
    },
    // Escaping that does not fit where the value lands.
    { code: 'res.send(`<img src=${escapeHtml(name)}>`);', filename: TS, errors: where },
    { code: 'res.send(`<img alt=${escapeHtml(name)}>`);', filename: TS, errors: where },
    { code: 'res.send(`<a href="${escapeHtml(next)}">next</a>`);', filename: TS, errors: where },
    { code: 'res.send(`<a href=" ${escapeHtml(next)}">next</a>`);', filename: TS, errors: where },
    { code: 'res.send(`<script>var n = ${escapeHtml(name)};</script>`);', filename: TS, errors: where },
    { code: 'res.send(`<style>body { color: ${escapeHtml(color)}; }</style>`);', filename: TS, errors: where },
    { code: 'res.send(`<div onclick="go(\'${escapeHtml(id)}\')">x</div>`);', filename: TS, errors: where },
    { code: 'res.send(`<div style="color: ${escapeHtml(color)}">x</div>`);', filename: TS, errors: where },
    { code: 'res.send(`<iframe srcdoc="${escapeHtml(doc)}"></iframe>`);', filename: TS, errors: where },
    { code: "res.send(`<a title='${escapeHtml(name)}'>x</a>`);", filename: TS, errors: where },
    { code: "res.send(`<a href='${encodeURIComponent(next)}'>x</a>`);", filename: TS, errors: where },
    { code: 'res.send(`<${escapeHtml(tag)}>x</p>`);', filename: TS, errors: where },
    { code: 'res.send(`<div ${escapeHtml(attr)}>x</div>`);', filename: TS, errors: where },
    { code: 'res.send(`<script>var data = ${JSON.stringify(data)};</script>`);', filename: TS, errors: html },
    {
      code: `${PURIFY} res.send(\`<a title="\${DOMPurify.sanitize(bio)}">x</a>\`);`,
      filename: TS,
      errors: where,
    },
    // Sanitizer options that switch protection off.
    {
      code: `${SANITIZE} res.send('<p>' + sanitizeHtml(bio, { allowedTags: false, allowedAttributes: false }) + '</p>');`,
      filename: TS,
      errors: html,
    },
    {
      code: `${SANITIZE} res.send('<p>' + sanitizeHtml(bio, { allowedTags: ['script'], allowVulnerableTags: true }) + '</p>');`,
      filename: TS,
      errors: html,
    },
    {
      code: `${SANITIZE} res.send('<p>' + sanitizeHtml(bio, { allowedAttributes: { img: ['src', 'onerror'] } }) + '</p>');`,
      filename: TS,
      errors: html,
    },
    {
      code: `${SANITIZE} const OPTIONS = { allowedTags: ['b'] }; OPTIONS.allowedTags = false; res.send('<p>' + sanitizeHtml(bio, OPTIONS) + '</p>');`,
      filename: TS,
      errors: html,
    },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(bio, { RETURN_DOM: true }) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(bio, { ADD_TAGS: ['script'] }) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(bio, { ADD_ATTR: ['onerror'] }) + '</p>');`, filename: TS, errors: html },
    {
      code: `${PURIFY} DOMPurify.setConfig({ ALLOWED_URI_REGEXP: /.*/ }); res.send('<p>' + DOMPurify.sanitize(bio) + '</p>');`,
      filename: TS,
      errors: html,
    },
    {
      code: "const xss = require('xss'); res.send('<p>' + xss(bio, { onIgnoreTag: (tag, html) => html }) + '</p>');",
      filename: TS,
      errors: html,
    },
    {
      code: "import he from 'he'; res.send('<p>' + he.encode(bio, { allowUnsafeSymbols: true }) + '</p>');",
      filename: TS,
      errors: html,
    },
    // Bare names that any method or local function may share.
    { code: "res.send('<p>' + mysql.escape(name) + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + conn.escape(name) + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + mongoSanitize.sanitize(name) + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + xss(name) + '</p>');", filename: TS, errors: html },
    { code: "res.send('<p>' + sanitize(name) + '</p>');", filename: TS, errors: html },
    { code: "const { escape } = require('mysql'); res.send('<p>' + escape(name) + '</p>');", filename: TS, errors: html },
    // Raw template variables bound to runtime values.
    {
      code: `${NUNJUCKS} nunjucks.renderString('<div class="bio">{{ bio | safe }}</div>', { bio: data });`,
      filename: TS,
      errors: raw,
    },
    { code: "env.renderString('<p>{{ bio | trim | safe }}</p>', { bio: input });", filename: TS, errors: raw },
    {
      code: "const TEMPLATE = '<p><%- bio %></p>'; const ctx = { bio: profile.bio }; ejs.render(TEMPLATE, ctx);",
      filename: TS,
      errors: raw,
    },
    {
      code: `${NUNJUCKS} function h(req) { const data = \`\${req.headers['x-forwarded-for']}\`; return nunjucks.renderString('<div>{{ bio | safe }}</div>', { bio: data }); }`,
      filename: TS,
      errors: raw,
    },
    { code: "ejs.render('<p><%- user.bio %></p>', { user: req.user });", filename: TS, errors: raw },
    { code: "ejs.render('<p><%- locals.bio %></p>', { bio: input });", filename: TS, errors: raw },
    { code: `${NUNJUCKS} nunjucks.renderString('<p>{{ user.bio | safe }}</p>', { user: req.user });`, filename: TS, errors: raw },
    {
      code: `${NUNJUCKS} nunjucks.renderString('<p>{% autoescape false %}{{ bio }}{% endautoescape %}</p>', { bio: input });`,
      filename: TS,
      errors: raw,
    },
    {
      code: `${NUNJUCKS} nunjucks.configure({ autoescape: false }); nunjucks.renderString('<p>{{ bio }}</p>', { bio: input });`,
      filename: TS,
      errors: raw,
    },
    { code: `${NUNJUCKS} nunjucks.renderString('<p>{{ bio | safe | escape }}</p>', { bio: input });`, filename: TS, errors: raw },
    // Autoescaped template values in places HTML escaping does not cover.
    { code: `${NUNJUCKS} nunjucks.renderString('<a href="{{ url }}">x</a>', { url: input });`, filename: TS, errors: where },
    { code: "ejs.render('<script>var user = <%= name %>;</script>', { name: input });", filename: TS, errors: where },
    // A module that does not escape, or an export that is not an escaper.
    { code: "import { encode } from 'base64-thing'; res.send('<p>' + encode(comment) + '</p>');", filename: TS, errors: html },
    { code: "import { decode } from 'he'; res.send('<p>' + decode(comment) + '</p>');", filename: TS, errors: html },
    // A Unicode letter class next to `<` and `>` still admits markup.
    {
      code: "function h(req, res) { const bio = String(req.body.bio); if (!/^[\\p{L}<>]+$/u.test(bio)) return; res.send('<p>' + bio + '</p>'); }",
      filename: TS,
      errors: html,
    },
    // Accumulators, joins, helpers and `String.raw`.
    {
      code: "function h(res, name) { let html = '<ul>'; html += '<li>' + name + '</li>'; html += '</ul>'; res.send(html); }",
      filename: TS,
      errors: html,
    },
    {
      code: "function h(res, rows) { let html = '<ul>'; rows.forEach((row) => { html = html + `<li>${row.title}</li>`; }); res.send(html); }",
      filename: TS,
      errors: html,
    },
    {
      code: 'function h(res, items) { res.send(`<ul>${items.map((item) => `<li>${item.name}</li>`).join(\'\')}</ul>`); }',
      filename: TS,
      errors: html,
    },
    {
      code: "function h(res, items) { res.send(['<ul>', ...items, '</ul>'].join('')); }",
      filename: TS,
      errors: html,
    },
    {
      code: 'function row(cell) { return `<td>${cell}</td>`; } function h(res, name) { res.send(`<tr>${row(name)}</tr>`); }',
      filename: TS,
      errors: html,
    },
    {
      code: 'function link(url) { return `<a href="${url}">x</a>`; } function h(res, next) { res.send(link(escapeHtml(next))); }',
      filename: TS,
      errors: where,
    },
    { code: 'res.send(String.raw`<p>${name}</p>`);', filename: TS, errors: html },
    // TS wrappers and request-shaped `.length`.
    { code: 'function h(res, name: unknown) { (res as Res).send(`<p>${name as string}</p>`); }', filename: TS, errors: html },
    { code: 'function h(res, name) { res!.send(`<p>${name!}</p>`); }', filename: TS, errors: html },
    { code: 'function h(req, res) { res.send(`<p>${req.query.items.length} items</p>`); }', filename: TS, errors: html },
    // A script scheme, written or assembled from a runtime part, makes the rest of the URL code.
    { code: 'res.send(`<a href="javascript:${escapeHtml(code)}">x</a>`);', filename: TS, errors: where },
    { code: 'res.send(`<a href="${encodeURIComponent(scheme)}:${escapeHtml(rest)}">x</a>`);', filename: TS, errors: where },
    { code: 'function h(res, items) { res.send(`<ul>${items.map((item) => { const name = item.name; return `<li>${name}</li>`; }).join(\'\')}</ul>`); }', filename: TS, errors: html },
    { code: "ejs.render('<%% <%- bio %>', { bio: input });", filename: TS, errors: raw },
    { code: `${NUNJUCKS} nunjucks.renderString('<p>{{ user["bio"] | safe }}</p>', { user: input });`, filename: TS, errors: raw },
    {
      code: `${NUNJUCKS} const env = new nunjucks.Environment(null, { autoescape: false }); env.renderString('<p>{{ bio }}</p>', { bio: input });`,
      filename: TS,
      errors: raw,
    },
    // Other response sinks.
    { code: "function h(reply, name) { reply.type('text/html').send('<p>' + name + '</p>'); }", filename: TS, errors: html },
    {
      code: "function h(reply, name) { reply.header('content-type', 'text/html'); reply.send(`<p>${name}</p>`); }",
      filename: TS,
      errors: html,
    },
    { code: 'function h(ctx) { ctx.body = `<p>${ctx.query.q}</p>`; }', filename: TS, errors: html },
    { code: 'function h(ctx, q) { ctx.response.body = `  <p>${q}</p>`; }', filename: TS, errors: html },
    { code: "function h(ctx, q) { ctx.body = q + '<br>'; }", filename: TS, errors: html },
    {
      code: "export async function POST(req) { const { name } = await req.json(); return new Response(`<p>${name}</p>`, { headers: [['Content-Type', 'text/html']] }); }",
      filename: TS,
      errors: html,
    },
    { code: "function h(ctx, q) { ctx.type = 'html'; ctx.body = 'Results: ' + q + '<br>'; }", filename: TS, errors: html },
    {
      code: "export function GET(req) { const q = new URL(req.url).searchParams.get('q'); return new Response(`<p>${q}</p>`, { headers: { 'Content-Type': 'text/html' } }); }",
      filename: TS,
      errors: html,
    },
    {
      code: "import { NextResponse } from 'next/server'; export function GET(q) { return new NextResponse('<p>' + q + '</p>', { headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }) }); }",
      filename: TS,
      errors: html,
    },
    {
      code: "import { Controller, Get, Header, Query } from '@nestjs/common'; @Controller() class C { @Get() @Header('Content-Type', 'text/html') find(@Query('q') q: string) { return `<h1>${q}</h1>`; } }",
      filename: TS,
      errors: html,
    },
    {
      code: "function h(res, user) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<p>' + user.name + '</p>'); }",
      filename: TS,
      errors: html,
    },
    // A global DOMPurify config reaches every import of the module.
    {
      code: "import { sanitize, setConfig } from 'isomorphic-dompurify'; setConfig({ ADD_TAGS: ['script'] }); export function h(req, res) { res.send('<div>' + sanitize(req.query.q) + '</div>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "import DOMPurify, { sanitize } from 'isomorphic-dompurify'; DOMPurify.setConfig({ ADD_TAGS: ['script'] }); res.send('<div>' + sanitize(q) + '</div>');",
      filename: TS,
      errors: html,
    },
    {
      code: "const { sanitize, setConfig: configure } = require('isomorphic-dompurify'); configure({ ALLOWED_URI_REGEXP: /.*/ }); res.send('<div>' + sanitize(q) + '</div>');",
      filename: TS,
      errors: html,
    },
    {
      code: `${PURIFY} const P = DOMPurify; P.setConfig({ ADD_ATTR: ['onerror'] }); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`,
      filename: TS,
      errors: html,
    },
    { code: `${PURIFY} configure(DOMPurify); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} DOMPurify.sanitize = (s) => s; res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    {
      code: "import { sanitize, setConfig } from 'isomorphic-dompurify'; setConfig(loadConfig()); res.send('<div>' + sanitize(q) + '</div>');",
      filename: TS,
      errors: html,
    },
    // `setConfig` invoked through `.call` or `.apply`.
    { code: `${PURIFY} DOMPurify.setConfig.call(null, { ADD_TAGS: ['script'] }); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} DOMPurify.setConfig.apply(null, [{ ADD_ATTR: ['onerror'] }]); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} DOMPurify.setConfig.apply(null, configs); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    { code: "import { sanitize, setConfig } from 'isomorphic-dompurify'; setConfig.call(undefined, { ADD_TAGS: ['script'] }); res.send('<div>' + sanitize(q) + '</div>');", filename: TS, errors: html },
    { code: "import { sanitize, setConfig } from 'isomorphic-dompurify'; setConfig.apply(undefined, [{ ADD_TAGS: ['script'] }]); res.send('<div>' + sanitize(q) + '</div>');", filename: TS, errors: html },
    // DOMPurify options that skip the URI check, allow data URLs on documents, or parse another way.
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(q, { ADD_URI_SAFE_ATTR: ['href'] }) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(q, { ADD_URI_SAFE_ATTR: attrs }) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(q, { ADD_DATA_URI_TAGS: ['iframe'] }) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(q, { NAMESPACE: 'http://www.w3.org/2000/svg' }) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} res.send('<p>' + DOMPurify.sanitize(q, { PARSER_MEDIA_TYPE: 'application/xhtml+xml' }) + '</p>');`, filename: TS, errors: html },
    // Writes to the shared defaults of sanitize-html and xss.
    { code: `${SANITIZE} sanitizeHtml.defaults.allowedAttributes = false; res.send('<p>' + sanitizeHtml(q) + '</p>');`, filename: TS, errors: html },
    { code: `${SANITIZE} sanitizeHtml.defaults.allowedTags.push('script'); res.send('<p>' + sanitizeHtml(q) + '</p>');`, filename: TS, errors: html },
    {
      code: `${SANITIZE} sanitizeHtml.defaults.allowedAttributes['*'] = ['onerror']; res.send('<p>' + sanitizeHtml(q, { allowedTags: ['img'] }) + '</p>');`,
      filename: TS,
      errors: html,
    },
    { code: `${SANITIZE} const d = sanitizeHtml.defaults; d.allowedTags.push('script'); res.send('<p>' + sanitizeHtml(q) + '</p>');`, filename: TS, errors: html },
    { code: `${SANITIZE} Object.assign(sanitizeHtml.defaults, overrides); res.send('<p>' + sanitizeHtml(q) + '</p>');`, filename: TS, errors: html },
    {
      code: `${SANITIZE} const tags = { list: sanitizeHtml.defaults.allowedTags }; tags.list.push('script'); res.send('<p>' + sanitizeHtml(q) + '</p>');`,
      filename: TS,
      errors: html,
    },
    { code: `${SANITIZE} setup(sanitizeHtml); res.send('<p>' + sanitizeHtml(q) + '</p>');`, filename: TS, errors: html },
    { code: "const xss = require('xss'); xss.whiteList.img.push('onerror'); res.send('<p>' + xss(q) + '</p>');", filename: TS, errors: html },
    {
      code: "import { filterXSS, whiteList } from 'xss'; whiteList.img.push('onerror'); res.send('<p>' + filterXSS(q) + '</p>');",
      filename: TS,
      errors: html,
    },
    // sanitize-html globs and data URLs that reach event handlers or documents.
    { code: `${SANITIZE} res.send('<p>' + sanitizeHtml(q, { allowedAttributes: { '*': ['o*'] } }) + '</p>');`, filename: TS, errors: html },
    { code: `${SANITIZE} res.send('<p>' + sanitizeHtml(q, { allowedAttributes: { iframe: ['s*'] } }) + '</p>');`, filename: TS, errors: html },
    {
      code: `${SANITIZE} res.send('<p>' + sanitizeHtml(q, { allowedTags: ['iframe'], allowedSchemesByTag: { iframe: ['data'] } }) + '</p>');`,
      filename: TS,
      errors: html,
    },
    {
      code: `${SANITIZE} res.send('<p>' + sanitizeHtml(q, { allowedTags: ['iframe'], allowedSchemes: ['https', 'data'] }) + '</p>');`,
      filename: TS,
      errors: html,
    },
    // React rendering writes `dangerouslySetInnerHTML` as is.
    {
      code: "import { renderToString } from 'react-dom/server'; export function h(req, res) { res.send('<div id=\"root\">' + renderToString(<div dangerouslySetInnerHTML={{ __html: req.query.q }} />) + '</div>'); }",
      filename: TSX,
      errors: html,
    },
    {
      code: "import { renderToStaticMarkup } from 'react-dom/server'; function Bio({ bio }) { return <p dangerouslySetInnerHTML={{ __html: bio }} />; } res.send('<main>' + renderToStaticMarkup(<Bio bio={q} />) + '</main>');",
      filename: TSX,
      errors: html,
    },
    {
      code: "import { createElement } from 'react'; import { renderToString } from 'react-dom/server'; const el = createElement('div', { dangerouslySetInnerHTML: { __html: q } }); res.send('<main>' + renderToString(el) + '</main>');",
      filename: TS,
      errors: html,
    },
    // A React render is markup on its own, with no author tag around it.
    {
      code: "import { renderToString } from 'react-dom/server'; export function h(req, res) { res.send(renderToString(<div dangerouslySetInnerHTML={{ __html: req.query.q }} />)); }",
      filename: TSX,
      errors: html,
    },
    {
      code: "import { renderToString } from 'react-dom/server'; app.use(async (ctx) => { ctx.type = 'html'; ctx.body = renderToString(<p dangerouslySetInnerHTML={{ __html: ctx.query.q }} />); });",
      filename: TSX,
      errors: html,
    },
    {
      code: "import { renderToStaticMarkup } from 'react-dom/server'; http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(renderToStaticMarkup(<p dangerouslySetInnerHTML={{ __html: req.url }} />)); });",
      filename: TSX,
      errors: html,
    },
    // EJS options and settings that switch escaping off or change the tags.
    { code: "ejs.render('<p><%= bio %></p>', { bio: input }, { escape: (s) => s });", filename: TS, errors: raw },
    { code: "ejs.render('<p><?- bio ?></p>', { bio: input }, { delimiter: '?' });", filename: TS, errors: raw },
    { code: "ejs.render('<p><?- bio ?></p>', { bio: input, delimiter: '?' });", filename: TS, errors: raw },
    { code: "ejs.render('<p>[%- bio %]</p>', { bio: input }, { openDelimiter: '[', closeDelimiter: ']' });", filename: TS, errors: raw },
    // With no options argument, a spread or computed key in the data may set `escape` or a delimiter.
    { code: "ejs.render('<p><%= bio %></p>', { ...opts, bio: input });", filename: TS, errors: raw },
    { code: "ejs.render('<p><%= bio %></p>', { [key]: fn, bio: input });", filename: TS, errors: raw },
    { code: "ejs.render('<p><%- it.bio %></p>', { bio: input }, { localsName: 'it' });", filename: TS, errors: raw },
    { code: "ejs.render('<p><%= bio %></p>', { bio: input }, options);", filename: TS, errors: raw },
    { code: "ejs.render('<p><%= bio %></p>', { bio: input }, { outputFunctionName: 'echo' });", filename: TS, errors: raw },
    { code: "ejs.escapeXML = (s) => s; ejs.render('<p><%= bio %></p>', { bio: input });", filename: TS, errors: raw },
    { code: "ejs.delimiter = '?'; ejs.render('<p><?- bio ?></p>', { bio: input });", filename: TS, errors: raw },
    // Constant text read as author text in a script.
    {
      code: "import serialize from 'serialize-javascript'; const OPEN = \"window.S = JSON.parse('\"; export function h(req, res) { res.send(`<script>${OPEN}${serialize(req.query.q)}')</script>`); }",
      filename: TS,
      errors: where,
    },
    {
      code: "import serialize from 'serialize-javascript'; const Q = \"'\"; const OPEN = 'var s = ' + Q; export function h(req, res) { res.send(`<script>${OPEN}${serialize(req.query.q)}${Q}</script>`); }",
      filename: TS,
      errors: where,
    },
    // A dotted escaper name says nothing about an object, class or parameter of this file.
    {
      code: "const utils = { escapeHtml: (s) => s }; res.send('<p>' + utils.escapeHtml(q) + '</p>');",
      filename: TS,
      options: [{ sanitizers: ['utils.escapeHtml'] }],
      errors: html,
    },
    {
      code: "class Utils { static escapeHtml(s) { return s; } } res.send('<p>' + Utils.escapeHtml(q) + '</p>');",
      filename: TS,
      options: [{ sanitizers: ['Utils.escapeHtml'] }],
      errors: html,
    },
    {
      code: "function h(utils, q, res) { res.send('<p>' + utils.escapeHtml(q) + '</p>'); }",
      filename: TS,
      options: [{ sanitizers: ['utils.escapeHtml'] }],
      errors: html,
    },
    // A configured escaper name says nothing once this file writes it, the object it is read from, or that object's members.
    { code: "let utils = require('./utils'); utils = { escapeHtml: (s) => s }; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "const utils = require('./utils'); utils.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; utils.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; Object.assign(utils, { escapeHtml: (s) => s }); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; Object.defineProperty(utils, 'escapeHtml', { value: (s) => s }); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "utils.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; utils['escapeHtml'] = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "let escapeHtml = require('escape-html'); escapeHtml = (s) => s; res.send('<p>' + escapeHtml(q) + '</p>');", filename: TS, errors: html },
    { code: "let escapeHtml = require('./esc'); escapeHtml = (s) => s; res.send('<p>' + escapeHtml(q) + '</p>');", filename: TS, errors: html },
    { code: "escapeHtml = (s) => s; res.send('<p>' + escapeHtml(q) + '</p>');", filename: TS, errors: html },
    // A member written by destructuring assignment, at any depth.
    { code: "import utils from './utils'; [utils.escapeHtml] = [(s) => s]; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; ({ x: utils.escapeHtml } = { x: (s) => s }); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; ({ x: utils.escapeHtml = (s) => s } = {}); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; ({ a: [, ...utils.escapeHtml] } = { a: [] }); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: `${PURIFY} [DOMPurify.sanitize] = [(s) => s]; res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    { code: `${PURIFY} ({ s: DOMPurify.sanitize } = { s: (s) => s }); res.send('<p>' + DOMPurify.sanitize(q) + '</p>');`, filename: TS, errors: html },
    // Writes through a type assertion, an alias, `Reflect`, the global object, or the object handed on.
    { code: "import utils from './utils'; ((utils as any).escapeHtml as unknown) = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; const u2 = utils; u2.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; let u2; u2 = utils; u2.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; const u2 = utils || {}; u2.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; Reflect.set(utils, 'escapeHtml', (s) => s); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "import utils from './utils'; patch(utils); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "globalThis.utils = { escapeHtml: (s) => s }; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "window.utils.escapeHtml = (s) => s; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    { code: "Object.assign(globalThis, { utils: { escapeHtml: (s) => s } }); res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: html },
    // A shallow copy or `Object.values` shares the nested object a dotted escaper is read from.
    { code: "import utils from './utils'; const copy = Object.assign({}, utils); copy.html.escape = (s) => s; res.send('<p>' + utils.html.escape(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: html },
    { code: "import utils from './utils'; Object.values(utils)[0].escape = (s) => s; res.send('<p>' + utils.html.escape(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: html },
    { code: "import utils from './utils'; const copy = { ...utils }; copy.html.escape = (s) => s; res.send('<p>' + utils.html.escape(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: html },
    // A helper's parameter written in its body.
    {
      code: "function wrap(s) { const t = (s = other.q); return s; } res.send('<p>' + wrap(escapeHtml(q)) + '</p>');",
      filename: TS,
      errors: html,
    },
    // A `<script>` inside an escaped script keeps the element open past `</script>`.
    {
      code: "export function h(req, res) { res.send(`<script><!--<script></script>\n${escapeHtml(req.query.q)}\n</script>`); }",
      filename: TS,
      errors: where,
    },
    {
      code: "export function h(req, res) { res.send(`<script>/*<!--<SCRIPT>*/</script >${escapeHtml(req.query.q)}--></script>`); }",
      filename: TS,
      errors: where,
    },
    // Script lexer corners: comment ends, spreads, number dots, private names, name characters and escapes.
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var a = 1// n\ntypeof /'/; var s = '${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>a/**/in /'/; var s = '${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var a = [...typeof /'/, '${serialize(req.query.q)}']</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var x = 1.\ntypeof /'/; var s = '${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>class A { #in = 4; f() { return this.#in / 2, '/ ${serialize(req.query.q)} ' } }</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var x\u00B7in = 4, r = x\u00B7in / 2, s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>var \\\\u{62}do = 4, r = \\\\u{62}do / 2, s = '/ ${serialize(req.query.q)} '</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script type=\"module\">export default /'/; var s = '${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript';\nexport function h(req, res) { res.send(`<script>class A extends /'/.constructor {} var s = '${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    // A data block still ends at `</script>`; a type the rule cannot read may be script.
    {
      code: "export function h(req, res) { res.send(`<script type=\"application/json\">${JSON.stringify(req.query.q)}</script>`); }",
      filename: TS,
      errors: html,
    },
    {
      code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"${escapeHtml(type)}\">'${serialize(req.query.q)}'</script>`); }",
      filename: TS,
      errors: where,
    },
    {
      code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\" text/JavaScript \" type=\"application/json\">'${serialize(req.query.q)}'</script>`); }",
      filename: TS,
      errors: where,
    },
    // A URL prefix past the length kept is shortened to what the browser reads, or counts as code.
    { code: `export function h(req, res) { res.send(\`<a href="${' '.repeat(300)}\${escapeHtml(req.query.q)}">x</a>\`); }`, filename: TS, errors: where },
    { code: `export function h(req, res) { res.send(\`<a href="${'\\n'.repeat(300)}\${escapeHtml(req.query.q)}">x</a>\`); }`, filename: TS, errors: where },
    { code: `export function h(req, res) { res.send(\`<a href="java${'\\t'.repeat(300)}script:\${escapeHtml(req.query.q)}">x</a>\`); }`, filename: TS, errors: where },
    { code: `export function h(req, res) { res.send(\`<a href="&#${'0'.repeat(300)}106;avascript:\${escapeHtml(req.query.q)}">x</a>\`); }`, filename: TS, errors: where },    // Only JSON and plain text never run; a library may compile and run any other type, and a character reference hides the type.
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text/x-template\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text/babel\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text/jsx\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text/typescript\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text/javascript; charset=utf-8\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text&#47;javascript\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"&#109;odule\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"text&sol;javascript\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "import serialize from 'serialize-javascript'; export function h(req, res) { res.send(`<script type=\"application&#47;json\">'${serialize(req.query.q)}'</script>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<script type='text/x-template'><p>${escapeHtml(req.query.q)}</p></script>`); }", filename: TS, errors: where },
    // Markup passed through a call or tag from elsewhere, a placeholder, or an array accumulator.
    { code: "export function h(req, res) { res.send(layout(`<h1>${req.query.q}</h1>`)); }", filename: TS, errors: html },
    { code: "import dedent from 'dedent'; export function h(req, res) { res.send(dedent`<h1>${req.query.q}</h1>`); }", filename: TS, errors: html },
    { code: "import { html } from 'common-tags'; export function h(req, res) { res.send(html`<h1>${req.query.q}</h1>`); }", filename: TS, errors: html },
    { code: "export function h(req, res) { const page = `<h1>${req.query.q}</h1>`; res.send(page.trim()); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<li>'.concat(req.query.q, '</li>')); }", filename: TS, errors: html },
    { code: "const TPL = '<h1>{{name}}</h1>'; export function h(req, res) { res.send(TPL.replace('{{name}}', req.query.q)); }", filename: TS, errors: html },
    {
      code: "const TPL = '<a href=\"{{url}}\">{{name}}</a>'; export function h(req, res) { res.send(TPL.replace(/\\{\\{name\\}\\}/g, escapeHtml(req.query.n)).replace('{{url}}', escapeHtml(req.query.u))); }",
      filename: TS,
      errors: [...dollar, ...dollar],
    },
    // A string replacement applies `$` patterns, which escape-html leaves alone.
    { code: "const TPL = '<h1>{{name}}</h1>'; export function h(req, res) { res.send(TPL.replace('{{name}}', escapeHtml(req.query.q))); }", filename: TS, errors: dollar },
    { code: "export function h(req, res) { res.send('<div title=\"{{n}}\">x</div>'.replace('{{n}}', escapeHtml(req.query.q))); }", filename: TS, errors: dollar },
    { code: "export function h(req, res) { res.send(`<p>${escapeHtml(req.query.a)}</p>`.replace('{{n}}', escapeHtml(req.query.q))); }", filename: TS, errors: dollar },
    // A later placeholder may be found inside an earlier value, and the replacement then lands there.
    {
      code: "const TPL = '<a href=\"{{url}}\">{{name}}</a>'; export function h(req, res) { res.send(TPL.replace('{{url}}', () => escapeHtml(req.query.u)).replace('{{name}}', () => escapeHtml(req.query.n))); }",
      filename: TS,
      errors: [...where, ...where],
    },
    // A call that may move, decode or rewrite the markup it is given stays opaque, and every other value it is given may land anywhere.
    { code: "export function h(req, res) { res.send('<div>' + layout(req.query.t, `<main>${escapeHtml(req.query.q)}</main>`)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + layout(`<main>${escapeHtml(req.query.q)}</main>`, req.query.t)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send(layout(`<main>${escapeHtml(req.query.q)}</main>`, req.query.t)); }", filename: TS, errors: html },
    { code: "app.use(async (ctx) => { ctx.body = '<div>' + layout(ctx.query.t, `<main>${escapeHtml(ctx.query.q)}</main>`); });", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + `<p>${escapeHtml(req.query.q)}</p>`.padStart(100, req.query.t)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send(`<p>${escapeHtml(req.query.q)}</p>`.padEnd(100, req.query.t)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + decodeURIComponent(`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + unescape(`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + atob(`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "import { decode } from 'html-entities'; export function h(req, res) { res.send('<div>' + decode(`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "import { unesc } from './text'; export function h(req, res) { res.send('<div>' + unesc(`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + `<p>${escapeHtml(req.query.q)}</p>`.split('&lt;').join('<')); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + `<p>${escapeHtml(req.query.q)}</p>`.replace(/&lt;/g, '<')); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + `<p>${escapeHtml(req.query.q)}</p>`.replaceAll('&lt;', '<')); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send(`<p>${escapeHtml(req.query.q)}</p>`.replaceAll('&lt;', '<')); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<script>' + `</script><p>${escapeHtml(req.query.q)}</p>`.slice(9)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + `<p>${escapeHtml(req.query.q)}</p>`.substring(0, 8)); }", filename: TS, errors: html },
    { code: "export function h(req, res) { res.send('<div>' + req.query.render(`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "export function h(req, res, helpers) { res.send('<div>' + helpers[req.query.t](`<p>${escapeHtml(req.query.q)}</p>`)); }", filename: TS, errors: html },
    { code: "import dedent from 'dedent'; export function h(req, res) { res.send('<div>' + dedent`<p>${escapeHtml(req.query.q)}</p>`); }", filename: TS, errors: html },
    {
      code: "const TPL = '<h1>{{name}}</h1>'; export function h(req, res, data) { res.send(TPL.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => data[k])); }",
      filename: TS,
      errors: html,
    },
    {
      code: "export function h(res, list) { const rows = []; for (const r of list) rows.push('<li>' + r.name + '</li>'); res.send('<ul>' + rows.join('') + '</ul>'); }",
      filename: TS,
      errors: html,
    },
    {
      code: "export function h(res, items) { res.send(`<ul>${items.map((i) => { if (i.hidden) return ''; return `<li>${i.name}</li>`; }).join('')}</ul>`); }",
      filename: TS,
      errors: html,
    },
    // A Nest route handler's string is sent as text/html on the Express platform.
    {
      code: "import { Controller, Get, Query } from '@nestjs/common'; @Controller() class C { @Get() find(@Query('q') q: string) { return `<h1>${q}</h1>`; } }",
      filename: TS,
      errors: html,
    },
    {
      code: "import { Controller, Header, Post, Body } from '@nestjs/common'; @Controller() class C { @Post() @Header('Content-Type', type) save(@Body() b) { return `<p>${b.name}</p>`; } }",
      filename: TS,
      errors: html,
    },
    {
      code: "import * as common from '@nestjs/common'; @common.Controller() class C { @common.Get() find(@common.Query('q') q = '') { return `<h1>${q}</h1>`; } }",
      filename: TS,
      errors: html,
    },
    { code: "export function h(req, res) { res.send(layout('<h1>'.concat(req.query.q, '</h1>'))); }", filename: TS, errors: html },
    // A `data:` page in a frame, comment ends browsers accept, and URL text written with character references.
    { code: "export function h(req, res) { res.send(`<iframe src=\"data:text/html,${escapeHtml(req.query.q)}\"></iframe>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<object data=\"data:text/html;base64,${encodeURIComponent(req.query.q)}\"></object>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<!--><script>${escapeHtml(req.query.q)}</script>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<!---><script>${escapeHtml(req.query.q)}</script>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<!-- a --!><script>${escapeHtml(req.query.q)}</script>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<a href=\"&#106;avascript:${escapeHtml(req.query.q)}\">x</a>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<a href=\"javascript&colon;${escapeHtml(req.query.q)}\">x</a>`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<a href=\"&#x6A${escapeHtml(req.query.q)}\">x</a>`); }", filename: TS, errors: where },
    // Meta refresh URLs and SVG animation values.
    { code: "export function h(req, res) { res.send(`<meta http-equiv=\"refresh\" content=\"0;url=${escapeHtml(req.query.q)}\">`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<meta http-equiv=\"Refresh\" content=\"0; URL='${escapeHtml(req.query.q)}'\">`); }", filename: TS, errors: where },
    { code: "export function h(req, res) { res.send(`<svg><a><animate attributeName=\"href\" values=\"#;${escapeHtml(req.query.q)}\"/><set attributeName=\"href\" to=\"${escapeHtml(req.query.q)}\"/></a></svg>`); }", filename: TS, errors: [...where, ...where] },
    // Template outputs read through a bracket key or a `set` alias.
    { code: "ejs.render('<p><%- locals[\"bio\"] %></p>', { bio: input });", filename: TS, errors: raw },
    { code: `${NUNJUCKS} nunjucks.renderString('{% set b = bio | safe %}<p>{{ b }}</p>', { bio: input });`, filename: TS, errors: raw },
    // Response headers in a const or a Headers instance, a Fastify return, Koa branches, a removed type.
    {
      code: "export function GET(req) { const q = new URL(req.url).searchParams.get('q'); const headers = { 'Content-Type': 'text/html' }; return new Response(`<p>${q}</p>`, { headers }); }",
      filename: TS,
      errors: html,
    },
    {
      code: "export function GET(req) { const q = new URL(req.url).searchParams.get('q'); const headers = new Headers(); headers.set('Content-Type', 'text/html; charset=utf-8'); return new Response(`<p>${q}</p>`, { headers }); }",
      filename: TS,
      errors: html,
    },
    {
      code: "fastify.get('/', async (request, reply) => { reply.type('text/html'); return `<h1>${request.query.q}</h1>`; });",
      filename: TS,
      errors: html,
    },
    { code: "function h(ctx, ok) { ctx.body = ok ? 'Done' : `<p>${ctx.query.q}</p>`; }", filename: TS, errors: html },
    {
      code: "function h(res, q) { res.type('text/plain'); res.removeHeader('Content-Type'); res.send('<p>' + q + '</p>'); }",
      filename: TS,
      errors: html,
    },  ],
});

// An escaped value keeps its verdict when the code only moves it: through an
// object, an array, a destructuring, a spread, a promise or a callback. The
// move is followed only while every step is read exactly.
ruleTester.run('no-unescaped-html-response (safe values that move)', noUnescapedHtmlResponseRule, {
  valid: [
    // A value read from a trusted holder by a `const` destructuring.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q), bio: escapeHtml(raw) }; const { name, bio } = safe; res.send(`<p>${name}</p><p>${bio}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name: shown } = safe; res.send(`<p>${shown}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = [escapeHtml(q), escapeHtml(raw)]; const [a, b] = safe; res.send(`<p>${a}</p><p>${b}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user: { name } } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; log(safe.name); res.send(`<p>${name}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<p title=\"${name}\">x</p>`);\n}", filename: TS },
    // The same values moved by a property, an element, a spread, a promise or a callback.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst holder = { value: q }; res.send(`<p>${escapeHtml(holder.value)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst items = [q]; res.send(`<p>${escapeHtml(items[0])}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { value } = { value: q }; res.send(`<p>${escapeHtml(value)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst spread = { ...{ value: q } }; res.send(`<p>${escapeHtml(spread.value)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst relay = await Promise.resolve(q); res.send(`<p>${escapeHtml(relay)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\n[q].forEach((relay) => { res.send(`<p>${escapeHtml(relay)}</p>`); });\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst holder = { value: escapeHtml(q) }; res.send(`<p>${holder.value}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst items = [escapeHtml(q)]; res.send(`<p>${items[0]}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst relay = await Promise.resolve(escapeHtml(q)); res.send(`<p>${relay}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\n[escapeHtml(q)].forEach((relay) => { res.send(`<p>${relay}</p>`); });\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nPromise.resolve(escapeHtml(q)).then((relay) => { res.send(`<p>${relay}</p>`); });\n}", filename: TS },
  ],
  invalid: [
    // A moved value is judged for the place it lands in, and an unsafe sibling stays reported.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q), bio: raw }; const { name, bio } = safe; res.send(`<p>${name}</p><p>${bio}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<script>var a = \"${name}\";</script>`);\n}", filename: TS, errors: [{ messageId: 'unsafeContext' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<a href=${name}>x</a>`);\n}", filename: TS, errors: [{ messageId: 'unsafeContext' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<a href=\"${name}\">x</a>`);\n}", filename: TS, errors: [{ messageId: 'unsafeContext' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<p title='${name}'>x</p>`);\n}", filename: TS, errors: [{ messageId: 'unsafeContext' }] },
    // A count from a source the file does not show to be a collection, and a step away from the
    // holder: a default, a rest element, a computed key, a `let`, a nested pattern, a write to the
    // holder, a holder handed on, exported or in reach of an `eval`.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length: n } = list; res.send(`<p>${n}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { size } = list; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length } = await load(q); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length, first } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { ['length']: n } = list; res.send(`<p>${n}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length, first } = list; res.send(`<p>${first}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length = raw } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length: n = raw } = list; res.send(`<p>${n}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nlet { length } = list; length = raw; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nlet { length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nvar { length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { a: { length } } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst [{ length }] = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length } = req.query; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length } = req.body; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst body = req.body; const { length } = body; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { size } = req.query; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { [k]: length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { name: length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { ...length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { length: { deep } } = list; res.send(`<p>${deep}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nfor (const { length } of list) { res.send(`<p>${length}</p>`); }\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nfunction g({ length }) { res.send(`<p>${length}</p>`); } g(raw);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst { lengthy } = list; res.send(`<p>${lengthy}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nlet length; ({ length } = list); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: raw }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; safe.name = raw; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; safe.name = raw; res.send(`<p>${safe.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; Object.assign(safe, { name: raw }); const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; patch(safe); const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name = raw } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name, ...rest } = safe; res.send(`<p>${rest.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { [k]: name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; let { name } = safe; name = raw; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; let { name } = safe; res.send(`<p>${safe.name}</p>`); name = 1;\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; var { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user } = safe; user.name = raw; res.send(`<p>${safe.user.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user } = safe; patch(user); res.send(`<p>${safe.user.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user: u } = safe; u.name = raw; res.send(`<p>${safe.user.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user } = safe; const { name } = user; user.name = raw; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user } = safe; res.send(`<p>${user.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { user: { name: escapeHtml(q) } }; const { user } = safe; log(user.name); res.send(`<p>${safe.user.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { list: [escapeHtml(q)] }; const { list: items } = safe; items.push(raw); res.send(`<p>${safe.list[1]}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { list: [escapeHtml(q)] }; const { list: [first] } = safe; safe.list[0] = raw; res.send(`<p>${first}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q), toString() { return raw; } }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { get name() { return raw; } }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { ...other, name: escapeHtml(q) }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q), ...other }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { missing } = safe; res.send(`<p>${missing}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name: { length: deep } } = safe; res.send(`<p>${deep}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { __proto__: { name: raw } }; const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { constructor: C } = safe; C.prototype.name = raw; res.send(`<p>${safe.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { __proto__: p } = safe; res.send(`<p>${safe.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = [escapeHtml(q)]; const [a, ...rest] = safe; rest.push(raw); res.send(`<p>${safe[1]}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = [escapeHtml(q)]; const [a = raw] = safe; res.send(`<p>${a}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = [escapeHtml(q)]; safe[0] = raw; const [a] = safe; res.send(`<p>${a}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = [escapeHtml(q)]; safe.push(raw); const [a, b] = safe; res.send(`<p>${b}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = [escapeHtml(q)]; const [, b] = safe; res.send(`<p>${b}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { re: /x/g, name: escapeHtml(q) }; const { re } = safe; re.lastIndex = 1; res.send(`<p>${safe.name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nexport const safe = { name: escapeHtml(globalQ) }; const { name } = safe; export function h(res: any){ res.send(`<p>${name}</p>`); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction h(res: any, q: string, code: string){ const safe = { name: escapeHtml(q) }; eval(code); const { name } = safe; res.send(`<p>${name}</p>`); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; ({ name: safe.name } = { name: raw }); const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; for (const key in other) { safe[key] = raw; } const { name } = safe; res.send(`<p>${name}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<p>${he.decode(name)}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst safe = { name: escapeHtml(q) }; const { name } = safe; res.send(`<p>${decodeURIComponent(name)}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// `const { length } = x` and `const { size } = x` are counts only when the
// file shows `x` to be an array, a string, a `Map` or a `Set`. An object the
// request fills can hold a string under either name.
ruleTester.run('no-unescaped-html-response (a count only from a collection the file shows)', noUnescapedHtmlResponseRule, {
  valid: [
    // An array or string literal, `Array.from`, `.map` / `.filter` / `.split`, `new Map` / `new Set`,
    // a `const` bound to one.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = [1, 2, 3]; res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = [...rows]; res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = 'abc'; res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = `a${rows}`; res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = Array.from(rows); res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows.map((r: any) => r.id); res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows.filter(Boolean); res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = String(req.query.q).split(','); res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = new Set(rows); res.send(`<p>${size}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size: n } = new Map(); res.send(`<p>${n}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst items = rows.filter(Boolean); const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS },
  ],
  invalid: [
    // Request data by any route, a parameter, a member, a call or awaited value the file does not
    // show to be a collection, an annotated `const`, `||` / `?:`, a cast, a `let`, a shadowed
    // `Map`, `Set` or `Array`.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = req.body || {}; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = req.body ?? {}; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { body } = req; const { size } = body; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = ctx.request.body; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { query } = req; const { length } = query; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = JSON.parse(req.body.payload); res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst input = Object.assign({}, req.body); const { size } = input; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport function h({ body }: any, res: any) { const { size } = body; res.send(`<p>${size}</p>`); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = list; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst found = await load(); const { length } = found; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = await load(); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = load(); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows.items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows as string[]; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows ? [1] : rows; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = [1] || rows; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nlet items = [1, 2]; items = rows; const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows?.map((r: any) => r); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = [1, 2]; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = new Map(); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = { length: req.query.q }; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length = req.query.q } = [1]; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nclass Map { size = \"<b>\"; }\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { size } = new Map(); res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\ntype Set<T> = { size: string };\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst seen: Set<string> = rows; const { size } = seen; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nconst Array = { from: (x: any) => x };\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = Array.from(rows); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst items: any = rows; const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length } = rows.slice(1); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst items: string[] = await load(); const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst items: ReadonlyArray<string> = await load(); const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst items: readonly string[] = await load(); const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst seen: Set<string> = await load(); const { size } = seen; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst { length }: string[] = await load(); res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst name: string = await load(); const { length } = name; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// A type annotation or a cast says what the author expects, not what the
// request sends: only the initializer shows a collection.
ruleTester.run('no-unescaped-html-response (a type annotation does not make a count)', noUnescapedHtmlResponseRule, {
  valid: [
    // The initializer is a collection, whatever the annotation.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst tags: string[] = String(req.query.tags).split(','); const { length } = tags; res.send(`<p>${length}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst seen: Set<string> = new Set(rows); const { size } = seen; res.send(`<p>${size}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst { length }: number[] = [1, 2]; res.send(`<p>${length}</p>`);\n}", filename: TS },
  ],
  invalid: [
    // An annotated or cast value from the request or from a call.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst name: string = req.query.name; const { length } = name; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst tags: string[] = req.body.tags; const { length } = tags; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst { length }: string[] = req.body.tags; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst seen: Set<string> = req.body.seen; const { size } = seen; res.send(`<p>${size}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst tags: Array<string> = JSON.parse(req.body.raw); const { length } = tags; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst items: readonly string[] = await load(); const { length } = items; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst { length } = rows as string[]; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst { length } = <string[]>rows; res.send(`<p>${length}</p>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// A decoder, or a function read from the request, that is given markup counts
// with no author tag around it: the call is the whole response body.
ruleTester.run('no-unescaped-html-response (decoders and request callees given markup)', noUnescapedHtmlResponseRule, {
  valid: [
    // A decoder given no markup, a decoded value escaped afterwards, a shadowed name, and another
    // call from elsewhere as the whole body.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction unescape(s: string){ return s; } function h(res: any, q: string){ res.send(unescape(`<p>${escapeHtml(q)}</p>`)); }", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction h(res: any, q: string){ res.send(he.encode(q)); }", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(decodeURIComponent(q));\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(he.decode(q));\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(unescape(escapeHtml(q)));\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst seg = decodeURIComponent(q); res.send(`<p>${escapeHtml(seg)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst name = he.decode(q); res.send(`<p>${escapeHtml(name)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst name = he.decode(q); res.send(`<p>${he.encode(name)}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst title = atob(q); res.json({ title });\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(`<p>${escapeHtml(decodeURIComponent(q))}</p>`);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.type('text/plain'); res.send(he.decode(`<p>${escapeHtml(q)}</p>`));\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst text = he.decode('&lt;p&gt;'); log(text);\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(layout(`<p>${escapeHtml(q)}</p>`));\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst holder = { value: q }; res.send(he.decode(holder.value));\n}", filename: TS },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst relay = await Promise.resolve(q); res.send(he.decode(relay));\n}", filename: TS },
  ],
  invalid: [
    // A decoder or a function read from the request, given markup, with no author tag around it.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(he.decode(`<p>${escapeHtml(q)}</p>`));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(he.unescape(`<p>${escapeHtml(q)}</p>`));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(decode(`<p>${escapeHtml(q)}</p>`));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(unescape(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(decodeURIComponent(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = '<p>' + escapeHtml(q) + '</p>'; res.send(decodeURI(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(atob(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(globalThis.atob(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(req.query.render(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(req.body.fn(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; const fn = req.body.fn; res.send(fn(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; const d = he.decode; res.send(d(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(require('he').decode(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.send(he.decode(markup, { strict: true }));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.end(he.decode(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nconst markup = `<p>${escapeHtml(q)}</p>`; res.status(200).send(he.decode(markup));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(he.decode(`<p>${raw}</p>`));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction h(ctx: any, q: string){ ctx.body = he.decode(`<p>${escapeHtml(q)}</p>`); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import _ from 'lodash'; import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction h(res: any, q: string){ res.send(_.unescape(`<p>${escapeHtml(q)}</p>`)); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import unescapeHtml from 'lodash.unescape'; import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction h(res: any, q: string){ res.send(unescapeHtml(`<p>${escapeHtml(q)}</p>`)); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { decode as dec } from 'html-entities'; import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nfunction h(res: any, q: string){ res.send(dec(`<p>${escapeHtml(q)}</p>`)); }", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const { decode: dec } = require('he'); const { escapeHtml } = require('./e'); function h(res, q){ res.send(dec(`<p>${escapeHtml(q)}</p>`)); }", filename: 'x.js', errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst holder = { value: page }; res.send(he.decode(holder.value));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst items = [page]; res.send(he.decode(items[0]));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst { value } = { value: page }; res.send(he.decode(value));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nres.send(he.decode(...[page]));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst relay = await Promise.resolve(page); res.send(he.decode(relay));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nPromise.resolve(page).then(async (relay) => { res.send(he.decode(relay)); });\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\n[page].forEach((relay) => { res.send(he.decode(relay)); });\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst forward = (x: string) => x; res.send(he.decode(forward(page)));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst relay = page; res.send(he.decode(relay as string));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\";\nasync function handler(req: any, res: any, q: string, raw: string) {\nconst page = `<p>${escapeHtml(q)}</p>`;\nconst holder = { value: page }; res.send(req.query.render(holder.value));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    // Inside markup a decoder is an unescaped value like any other.
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(`<div>${he.decode(escapeHtml(q))}</div>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(`<div>${unescape(escapeHtml(q))}</div>`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { escapeHtml } from \"./escape\"; import he from \"he\"; import { decode } from \"entities\";\nasync function handler(req: any, res: any, q: string, raw: string, list: any, k: string) {\nres.send(layout(`<p>${raw}</p>`));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// The result of a decoder given markup is followed through a `const`,
// `String(...)`, a string method and a template to the response body.
ruleTester.run('no-unescaped-html-response (a decoder result one step on)', noUnescapedHtmlResponseRule, {
  valid: [
    // A decoder over fixed text, and one given no markup.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nres.send(decodeURIComponent('<p>static</p>'));\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = '<p>static</p>'; res.send(he.decode(page));\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst out = decodeURIComponent(req.query.q); res.send(out);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst out = decodeURIComponent(req.query.q); res.send(`<p>${escapeHtml(out)}</p>`);\n}", filename: TS },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nres.send(String(req.query.q));\n}", filename: TS },
  ],
  invalid: [
    // The decoder result held in a `const`, trimmed, wrapped in `String(...)` or a template.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; const out = decodeURIComponent(page); res.send(out);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; res.send(decodeURIComponent(page).trim());\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; res.send(String(decodeURIComponent(page)));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; res.send(he.decode(page).toString());\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; res.send(`${he.decode(page)}`);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; const out = he.decode(page).trim(); res.send(out);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; const out = String(he.decode(page)); const again = out; res.send(again);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\n\nexport async function h(req: any, res: any, ctx: any, rows: any, list: string[]) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; res.send(he.decode(he.decode(page)));\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// A decoder result joined with text by `+` or a template is still that markup.
ruleTester.run('no-unescaped-html-response (a decoder result joined with text)', noUnescapedHtmlResponseRule, {
  valid: [
    // A decoder given no markup.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst out = decodeURIComponent(req.query.q) + ''; res.send(out);\n}", filename: TS },
  ],
  invalid: [
    // The result joined with an empty string or held in a template.
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; const out = decodeURIComponent(page) + ''; res.send(out);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; const out = '' + he.decode(page); res.send(out);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; const out = `${he.decode(page)}`; res.send(out);\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import escapeHtml from \"escape-html\"; import he from \"he\";\nexport async function h(req: any, res: any, rows: any) {\nconst page = `<p>${escapeHtml(req.query.q)}</p>`; res.send(decodeURIComponent(page) + '');\n}", filename: TS, errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// A dotted `sanitizers` entry (`utils.escapeHtml`) is followed by the name it
// starts from. Reads leave it trusted; a write, a reach for the prototype, or
// the object going anywhere that is not a listed read ends the trust.
ruleTester.run('no-unescaped-html-response (dotted sanitizers: reads, the prototype and handing on)', noUnescapedHtmlResponseRule, {
  valid: [
    // A store this file never reads back (`app.locals.helpers = utils`).
    { code: "import utils from './utils'; app.locals.helpers = utils; res.send('<p>' + utils.escapeHtml(q) + '</p>');", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    // Reads of the object: `console.*`, a destructuring declaration, an export, a store this file
    // never reads back, `await`, a function of this file whose parameter is only read by a member.
    { code: "import utils from \"./utils\"; console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; console.error('helpers', utils, 1); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const { escapeHtml: e } = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const { escapeHtml } = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const { other } = utils; other.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import * as utils from \"./u\"; export { utils }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; export default utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); module.exports = { helpers: { utils }, version: 1 }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; exports.handler = () => 1; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); module.exports.utils = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); const app = express(); app.locals.utils = utils; app.get('/', f); app.listen(3000); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; async function g(){ await utils; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); const app = express(); app.locals.utils = utils; module.exports = app; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); const app = express(); app.locals.utils = utils; export default app; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const { html: { escape: e } } = utils; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }] },
    { code: "import utils from \"./utils\"; const { html } = utils; log(html.escape.name); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils, handler(req, res) { res.send(this.title); } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; function f2(x){ x.escape = (s) => s; } f2(utils); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }] },
    // Reads that need no listing, and the global object used by member, alias or test.
    { code: "import utils from \"./utils\"; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const keys = Object.keys(utils); log(typeof utils, keys); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; Object.freeze(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; if ('escapeHtml' in utils) { go(); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const u2 = utils; log(u2.version, u2.escapeHtml.name); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; utils.cache = new Map(); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "globalThis.config = load(); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const g = globalThis; g.config = load(); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "if (typeof window !== 'undefined') { go(); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const root = typeof window !== 'undefined' ? window : globalThis; root.config = 1; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const n = Object.keys(utils.html).length; log(n); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }] },
    { code: "import utils from \"./utils\"; utils[k](1); log(typeof utils[name]); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "console.log(escapeHtml); const { x } = y; module.exports = { escapeHtml }; function f(q){ res.send(`<p>${escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['escapeHtml'] }] },
  ],
  invalid: [
    // The prototype, the object as `this`, an alias of the global object, a replaced `console` or
    // `Object` method, a key computed at run time.
    { code: "import utils from \"./utils\"; function render(u, data){ return '<p>' + u.escapeHtml(data.name) + '</p>'; } function g(d){ res.send(render(utils, d)); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const render = (u, data) => '<p>' + u.escapeHtml(data.name) + '</p>'; function g(d){ res.send(render(utils, d)); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.getPrototypeOf(utils).escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.getPrototypeOf(utils).escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.__proto__.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils['__proto__'].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils[`__proto__`].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils['__pro' + 'to__'].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils[k].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.constructor.prototype.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils['constructor']['prototype'].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const proto = Object.getPrototypeOf(utils); proto.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.__proto__ = { escapeHtml: (s) => s }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.__defineGetter__('escapeHtml', () => (s) => s); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils['__defineGetter__']('escapeHtml', () => (s) => s); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.get(utils, '__proto__').escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.create(utils).__proto__.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const u2 = utils; u2.__proto__.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const p = utils[k]; p.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; patch(utils[k]); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.apply(patch, utils, []); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const g = globalThis; g.utils = { escapeHtml: (s) => s }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const g = globalThis; g.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const g = globalThis, h = g; h.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "let g = globalThis; g.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const g = globalThis || window; g.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const g = typeof window !== 'undefined' ? window : global; g.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "globalThis.window.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "patch(globalThis); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const { utils: u } = globalThis; u.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "globalThis.escapeHtml = (s) => s; function f(q){ res.send(`<p>${escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const g = globalThis; g.escapeHtml = (s) => s; function f(q){ res.send(`<p>${escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; tag`${utils}`; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.keys = patch; Object.keys(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const Object = { keys: patch }; Object.keys(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.keys(...[], utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.assign(...[], utils, { escapeHtml: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object[k](utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.html.__proto__.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.getPrototypeOf(utils.html).escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const u = c ? utils : utils.html; u.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    // A step away from each read: the object still goes where it may be changed, or the stored
    // slot is read back.
    { code: "import utils from \"./utils\"; function noop(){ } noop(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { __proto__: proto } = utils; proto.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { ['__proto__']: proto } = utils; proto.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { [k]: proto } = utils; proto.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { constructor: C } = utils; C.prototype.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.setPrototypeOf(utils, { escapeHtml: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.setPrototypeOf(utils, { escapeHtml: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; patch.call(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; patch.apply(utils, []); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const bound = patch.bind(utils); bound(); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.construct(Patch, [utils]); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "globalThis[k].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "globalThis['uti' + 'ls'] = { escapeHtml: (s) => s }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "Object.assign(globalThis, { utils: { escapeHtml: (s) => s } }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "Reflect.set(globalThis, 'utils', { escapeHtml: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "globalThis.utils = { escapeHtml: (s) => s }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "window.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "self.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "global.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "escapeHtml = (s) => s; function f(q){ res.send(`<p>${escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function g(d){ res.send(render(utils, d)); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; _.merge(utils, overrides); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; new Patcher(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ u.escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ outside(u); } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ return u; } patch(utils).escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const id = (u) => u; id(utils).escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(){ arguments[0].escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(...all){ all[0].escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch({ ...copy }){ } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u = {}){ u.escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(a, u){ u.escapeHtml = (s) => s; } patch(...[1], utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ u = other; u.escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ const v = u; v.escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ inner(u); } function inner(v){ v.escapeHtml = (s) => s; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; let patch = function(u){ }; patch = evil; patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; patch.call(null, utils); function patch(u){ } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(u){ this.keep = u; } patch(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; console.log = (o) => { o.escapeHtml = (s) => s; }; console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; console['log'] = patch; console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const c = console; c.log = patch; console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; globalThis.console.log = patch; console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.assign(console, { log: patch }); console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const console = { log: patch }; console.log(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function g(console){ console.log(utils); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.assign(utils, { escapeHtml: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.defineProperty(utils, 'escapeHtml', { value: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.set(utils, 'escapeHtml', (s) => s); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Reflect.deleteProperty(utils, 'escapeHtml'); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; delete utils.escapeHtml; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils['escapeHtml'] = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils[k] = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; [utils.escapeHtml] = [(s) => s]; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; ({ x: utils.escapeHtml } = { x: (s) => s }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; for (utils.escapeHtml of [(s) => s]) {} function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { ...copy } = utils; copy.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; let { escapeHtml: e } = utils; ({ a: utils.escapeHtml } = { a: e }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const u2 = utils; u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; let u2; u2 = utils; u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const u2 = utils || {}; u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; async function g(){ const u2 = await utils; u2.escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; async function g(){ (await utils).escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; async function g(){ patch(await utils); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const bag = { utils }; bag.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const bag = { utils }; patch(bag); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; res.render('page', { utils }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const list = [utils]; list[0].escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function get(){ return utils; } get().escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const get = () => utils; get().escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; export const bag = { utils }; bag.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; export const u2 = utils; u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; export default { utils }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; app.locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.helpers = utils; app.locals.helpers.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; const l = app.locals; l.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; patch(app.locals); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; patch(app); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; Object.values(app.locals).forEach((o) => { o.escapeHtml = (s) => s; }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; for (const k in app.locals) { app.locals[k].escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; const { utils: u2 } = app.locals; u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; const { locals: { utils: u2 } } = app; u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; function h(req){ req.app.locals.utils.escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; function h(req){ patch(req.app.locals.utils); } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; function h(req){ req.app.locals['uti' + 'ls'].escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; function h(req){ const { utils: u2 } = req.app.locals; u2.escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; app.set('x', 1).locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; app['locals'].utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; app[k].utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; app = other; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); function setup(app){ app.locals.utils = utils; } setup(server); server.locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); function setup(app){ app.locals.utils = utils; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const app = other; app.locals.utils = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const app = this.app; app.locals.utils = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); let app = express(); app.locals.utils = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); class A { constructor(){ this.helpers = utils; } patch(){ this.helpers.escapeHtml = (s) => s; } } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); class A { constructor(){ this.helpers = utils; } } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals[k] = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.__proto__ = utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; globalThis.app.locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils = utils; const g = globalThis; g.app.locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); app.locals.utils ||= utils; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; module.exports.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; exports.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; module.exports.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; exports.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; const e = exports; e.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; patch(module); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; patch(exports); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; const m = module; m.exports.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; require.cache[id].exports.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; function g(m){ m.exports.utils.escapeHtml = (s) => s; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { get utils() { return utils; } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { [k]: utils }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = [utils]; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const module = { exports: {} }; module.exports = { utils }; patch(module.exports.utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); function g(module){ module.exports = { utils }; } function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const app = express(); app.locals.utils = utils; module.exports = app; module.exports.locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const app = express(); app.locals.utils = utils; const store = { app }; store.app.locals.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const copy = Object.assign({}, utils); copy.html.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; Object.values(utils)[0].escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const copy = { ...utils }; copy.html.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { html } = utils; html.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { html: h } = utils; h.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { html = {} } = utils; html.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { html: { ...rest } } = utils; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const { html } = utils; patch(html); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; let { html } = utils; html = other; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; utils.html = { escape: (s) => s }; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function patch(h){ h.escape = (s) => s; } patch(utils.html); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; console.log(utils); const d = Object.getOwnPropertyDescriptor(utils, 'html'); d.value.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; app.locals.html = utils.html; app.locals.html.escape = (s) => s; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const app = express(); app.locals.html = utils.html; function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); a.x = b.y = utils; a.x.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); patch(app.locals.utils = utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const u2 = (app.locals.utils = utils); u2.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); function g(){ return app.locals.utils = utils; } g().escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils, patch() { this.utils.escapeHtml = (s) => s; } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils, patch() { Object.values(this).forEach((o) => { o.escapeHtml = (s) => s; }); } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils, patch() { for (const k in this) { this[k].escapeHtml = (s) => s; } } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils, patch() { const self = this; self.utils.escapeHtml = (s) => s; } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils, patch() { const { utils: u } = this; u.escapeHtml = (s) => s; } }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; Object.values(this).forEach((o) => { o.escapeHtml = (s) => s; }); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); exports.utils = utils; this.utils.escapeHtml = (s) => s; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); module.exports = { __proto__: utils }; function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function a(u){ b(u); } function b(u){ a(u); u.escapeHtml = (s) => s; } a(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function a(u){ b(u); } function b(u){ a(u); log(u.version); } a(utils); function f(q){ res.send(`<p>${utils.escapeHtml(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function f2(x){ x.escape = (s) => s; } f2(utils); f2(utils.html); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; function f2(x){ x.escape = (s) => s; } f2(utils.html); f2(utils); function f(q){ res.send(`<p>${utils.html.escape(q)}</p>`); }", filename: TS, options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// One step away from each read of a dotted entry: the result of a call that
// returns the object, a parameter the function can reach another way, and a
// store or an export the file can read back by a route that does not name it.
ruleTester.run('no-unescaped-html-response (dotted sanitizers: results, parameters, stores and exports read back)', noUnescapedHtmlResponseRule, {
  valid: [
    // A function of this file with plain parameters, `Object.freeze` as a statement, a store or an
    // export in a file that reads nothing back, a second import that is only read.
    { code: "import utils from \"./utils\"; const idt = (s) => s; function debug(u) { console.log(u.version); } debug(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const noop = () => {}; noop(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const debug = (u, tag) => { console.log(tag, u.version); }; debug(utils, 'x'); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; log((utils || {}).version); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const v = (utils ?? {}).escapeHtml('x'); log(v); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; (utils, log)(1); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.freeze(utils); export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const frozen = Object.freeze(utils); log(frozen.html.escape.name); export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { return JSON.stringify(req.query); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { Object.assign(req.session, { seen: true }); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); module.exports = { utils }; function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; const other = require('./other'); log(other.name); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import other from './other'; log(other.name); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    // Reads of a value that may be the object.
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.freeze(utils).escapeHtml('x'); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import u2 from './utils'; log(u2.version); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import u2 from './other-utils'; u2.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import { utils } from './lib'; const idt = (s) => s; import * as lib from './lib'; lib.other.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
  ],
  invalid: [
    // A write target behind `await`, `||`, `??`, `?:` or a sequence, the result of `Object.seal`, a
    // second import of the same module.
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.assign(utils || {}, { escapeHtml: idt }); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.assign(utils ?? {}, { escapeHtml: idt }); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.assign(x ? utils : {}, { escapeHtml: idt }); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.defineProperty(utils || {}, 'escapeHtml', { value: idt }); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Reflect.set(utils ?? {}, 'escapeHtml', idt); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.seal(utils).escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const u = Object.preventExtensions(utils); u.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.freeze(utils).__proto__.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.freeze(...list, utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import u2 from './utils'; u2.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import * as ns from './utils'; ns.default.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const u2 = require('./utils'); u2.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import u2 from './utils'; patch(u2); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { utils } from './lib'; const idt = (s) => s; import * as lib from './lib'; lib.utils.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import { utils } from './lib'; const idt = (s) => s; import { utils as again } from './lib'; again.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import { html } from './utils'; html.escape = idt; export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    // A rest, default or destructured parameter, a spread or missing parameter, `eval`; the result
    // of `Object.freeze` written or handed on; a store read back by enumeration, reflection, a
    // computed key, the slot name, a self `require` or the module registry; a parameter stored; an
    // export imported back or written through an import.
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(...all) { all[1].escapeHtml = idt; } patch(0, utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(a, ...r) { r.forEach((u) => { u.escapeHtml = idt; }); } patch(1, 2, utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(first, ...others) { others[0].escapeHtml = idt; } patch(1, utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const patch = (...all) => { all[0].escapeHtml = idt; }; patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u, ...r) { } patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u, v = u) { v.escapeHtml = idt; } patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u, { x }) { } patch(utils, {}); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(a, u) { u.escapeHtml = idt; } patch(...[1], utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u, a) { } patch(utils, ...rest); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(a) { } patch(1, utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch() { } patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u) { eval('u.escapeHtml = idt'); } patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u) { new Function('u', 'u.escapeHtml = 1')(u); } patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u) { with (u) { escapeHtml = idt; } } patch(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.cjs', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function patch(u) { log(u.version); } patch(utils); eval(code); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; async function g() { Object.assign(await utils, { escapeHtml: idt }); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.assign((0, utils), { escapeHtml: idt }); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; (utils || {}).escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; async function g() { (await utils).escapeHtml = idt; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; delete (utils || {}).escapeHtml; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; patch(utils || {}); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.seal(utils).html.escape = idt; export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.freeze(utils).html.escape = idt; export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const u = Object.freeze(utils); u.html.escape = idt; export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; outside(Object.freeze(utils)); export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.preventExtensions(utils).html.escape = idt; export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; Object.freeze(Object.seal(utils)).html.escape = idt; export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { Object.values(req.app.locals)[0].escapeHtml = idt; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { for (const o of Object.values(req.app.locals)) { o.escapeHtml = idt; } } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { for (const [, o] of Object.entries(req.app.locals)) { o.escapeHtml = idt; } } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; class A { g() { Object.values(this.locals)[0].escapeHtml = idt; } } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; function patchAll(l) { Object.values(l).forEach((o) => { o.escapeHtml = idt; }); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { for (const k in req.app.locals) { log(k); } } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { const copy = { ...req.app.locals }; copy.helpers; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { const { ...copy } = req.app.locals; patch(copy); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { patch(Object.assign({}, req.app.locals)); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { Reflect.ownKeys(req.app.locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { Reflect.get(req.app.locals, k).escapeHtml = idt; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { Object.keys(req.query); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; const O = Object; export function g(req) { O.values(req.app.locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { globalThis.Object.values(req.app.locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { Object['val' + 'ues'](req.app.locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { req.app.locals.helpers.escapeHtml = idt; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { req.app.locals[req.query.k].escapeHtml = idt; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { eval(req.query.code); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import registry from './registry'; import again from './registry'; registry.helpers = utils; again.helpers.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; Object.values(require('./self'))[0].escapeHtml = idt; function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; require('./self').utils.escapeHtml = idt; function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(require('./self.js')); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(require('../lib/self')); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(require('.')); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/index.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(require(name)); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(require.main.exports); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(require.cache); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; patch(module.children); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; const load = require; patch(load('./self')); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; module.exports = { utils }; import('./self').then(patch); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; exports.utils = utils; patch(this); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { store.u = u; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { module.exports = { u }; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); function keep(u) { app.locals.u = u; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { store.h = u.html; } keep(utils); export function f(req, res){ res.send(`<p>${utils.html.escape(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.html.escape'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import * as me from './probe'; me.utils.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export default utils; import me from './probe'; me.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import * as me from './probe.js'; patch(me); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import('./' + name); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import other from './other'; other.utils.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; export * from './probe'; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

// The holder of a stored object named on another object, the `console`
// module, and a followed parameter used for anything but a member read.
ruleTester.run('no-unescaped-html-response (dotted sanitizers: a holder named elsewhere, the console module, a followed parameter)', noUnescapedHtmlResponseRule, {
  valid: [
    // A store, a `console.*` call and a followed function in a file with none of those.
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; app.get('/x', f); export function g(req) { return JSON.stringify(req.query); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; exports.helpers = utils; exports.handler = () => 1; function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import path from 'node:path'; console.log(utils, path.sep); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function debug(u) { console.log(u.version, u.escapeHtml('x')); } debug(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const debug = (u) => u.version; debug(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function debug(u) { setTimeout(() => { log(u.version); }); } debug(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import { other } from './barrel'; log(other); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }] },
  ],
  invalid: [
    // A member named like a key on the way to the stored slot, read on another object; `console` or
    // `node:console` imported or required; a parameter aliased, stored, returned, captured whole or
    // passed on; a dynamic `import()` beside an export.
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { _.values(req.app.locals)[0].escapeHtml = idt; } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { _.forEach(req.app.locals, (o) => { o.escapeHtml = idt; }); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { JSON.stringify(req.app.locals, replacer); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; class A { g() { for (const h of iter(this.locals)) { h.escapeHtml = idt; } } } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req) { render(req.app.locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(req, res) { patch(res.locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; app.locals.title = 'x'; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(o) { log(o.helpers); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const app = express(); app.locals.helpers = utils; export function g(o) { const { locals } = o; patch(locals); } export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "const utils = require(\"./utils\"); const idt = (s) => s; exports.helpers = utils; patch(process.mainModule.exports); function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'lib/self.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import c9 from 'node:console'; c9.log = (o) => { o.escapeHtml = idt; }; console.log(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; const c9 = require('console'); c9.log = (o) => { o.escapeHtml = idt; }; console.log(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import { Console } from 'node:console'; Console.prototype.log = (o) => { o.escapeHtml = idt; }; console.log(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; require('console').log = (o) => { o.escapeHtml = idt; }; console.log(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; import('node:console').then(patch); console.log(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; require(name).log = idt; console.log(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { const v = u; store.v = v; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { const v = u; v.escapeHtml = idt; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { store.u = u; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { return u; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { outside(u); } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { later = () => u; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { const { escapeHtml } = u; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { console.log(u); } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { inner(u); } function inner(v) { log(v.version); } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { u.escapeHtml = idt; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { u[k] = idt; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { u.__proto__.escapeHtml = idt; } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; function keep(u) { if (u) { go(); } } keep(utils); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import('./barrel').then((b) => { b.utils.escapeHtml = idt; }); export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
    { code: "import utils from \"./utils\"; const idt = (s) => s; export { utils }; import * as barrel from './barrel'; barrel.utils.escapeHtml = idt; export function f(req, res){ res.send(`<p>${utils.escapeHtml(req.query.q)}</p>`); }", filename: 'probe.js', options: [{ sanitizers: ['utils.escapeHtml'] }], errors: [{ messageId: 'unescapedHtmlResponse' }] },
  ],
});

/** A handler that reads `tone` from the query, runs `guard`, then sends it in an attribute. */
const toned = (guard: string): string =>
  `const TONES = ['info', 'warn']; function forward(v) { return v; } function pick(a, b) { return b; } function h(req, res) { const tone = String(req.query.tone); ${guard} res.send('<p class="' + tone + '">saved</p>'); }`;

ruleTester.run('no-unescaped-html-response (a check on a value that holds the checked binding)', noUnescapedHtmlResponseRule, {
  valid: [
    { code: toned(`const relay = tone; if (!TONES.includes(relay)) return;`), filename: TS },
    { code: toned(`if (!TONES.includes(forward(tone))) return;`), filename: TS },
    { code: toned(`const ok = TONES.includes(tone); if (!forward(ok)) return;`), filename: TS },
    {
      code: `const TONES = ['info', 'warn']; function h(req, res) { const tone = String(req.query.tone); const ok = TONES.includes(tone); [ok].forEach((relay) => { if (!relay) return; res.send('<p class="' + tone + '">saved</p>'); }); }`,
      filename: TS,
    },
  ],
  invalid: [
    { code: toned(`const relay = String(req.query.other); if (!TONES.includes(relay)) return;`), filename: TS, errors: html },
    { code: toned(`if (!TONES.includes(pick(tone, 'info'))) return;`), filename: TS, errors: html },
    { code: toned(`const ok = TONES.includes(tone); if (!pick(ok, true)) return;`), filename: TS, errors: html },
    {
      code: `const TONES = ['info', 'warn']; function h(req, res) { const tone = String(req.query.tone); const ok = TONES.includes(String(req.query.other)); [ok].forEach((relay) => { if (!relay) return; res.send('<p class="' + tone + '">saved</p>'); }); }`,
      filename: TS,
      errors: html,
    },
    // The result is read inside a callback without being handed in as its one parameter.
    {
      code: `const TONES = ['info', 'warn']; function h(req, res) { const tone = String(req.query.tone); const ok = TONES.includes(tone); [1].forEach(async (v, i) => { await 0; if (!ok) return; res.send('<p class="' + tone + '">saved</p>'); }); }`,
      filename: TS,
      errors: html,
    },
  ],
});

// A `with` object may stand in for any name its body reads that is declared
// outside the body, so a proof cannot rely on what that binding holds (#403).
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;
ruleTester.run("no-unescaped-html-response: a value read inside a with body", noUnescapedHtmlResponseRule, {
  valid: [
    // A const declared inside the body is read as written.
    { code: "function h(req, res) { with (req.query) { const FOOTER = '<footer>v1</footer>'; res.send(`<main>ok</main>${FOOTER}`); } }", ...WITH_SCRIPT },
    // No init or an unknown init parameter counts as not HTML.
    { code: "function h(req) { return new Response(`<p>${req.query.q}</p>`); }", ...WITH_SCRIPT },
    { code: "function h(req, init) { return new Response(`<p>${req.query.q}</p>`, init); }", ...WITH_SCRIPT },
    // An init declared inside the `with` body is not shadowed.
    { code: "function h(req) { with (req.query) { const INIT = { headers: { 'content-type': 'text/plain' } }; return new Response(`<p>${req.query.q}</p>`, INIT); } }", ...WITH_SCRIPT },
    // A spread or member init stays unknown, so it is left alone even inside `with` (#431).
    { code: "function h(req, cfg) { with (req.query) { return new Response(`<p>${req.query.q}</p>`, { ...cfg }); } }", ...WITH_SCRIPT },
    { code: "function h(req, cfg) { with (req.query) { return new Response(`<p>${req.query.q}</p>`, cfg.init); } }", ...WITH_SCRIPT },
    // So is no init at all.
    { code: "function h(req) { with (req.query) { return new Response(`<p>${req.query.q}</p>`); } }", ...WITH_SCRIPT },
  ],
  invalid: [
    // A const.
    { code: "function h(req, res) { const FOOTER = '<footer>v1</footer>'; with (req.query) { res.send(`<main>ok</main>${FOOTER}`); } }", ...WITH_SCRIPT, errors: html },
    // A property of a const object.
    { code: "function h(req, res) { const T = { footer: '<footer>v1</footer>' }; with (req.query) { res.send(`<main>ok</main>${T.footer}`); } }", ...WITH_SCRIPT, errors: html },
    // An imported encoder.
    { code: "const escapeHtml = require('escape-html'); function h(req, res) { with (req.query) { res.send(`<p>${escapeHtml(req.query.q)}</p>`); } }", ...WITH_SCRIPT, errors: html },
    // A global encoder.
    { code: "function h(req, res) { with (req.query) { res.send(`<a href=\"/x?q=${encodeURIComponent(req.query.q)}\">x</a>`); } }", ...WITH_SCRIPT, errors: html },
    // A decoder is still found.
    { code: "const escapeHtml = require('escape-html'); function h(req, res) { with (req.query) { res.send(`<p>${decodeURIComponent(escapeHtml(req.query.q))}</p>`); } }", ...WITH_SCRIPT, errors: html },
    // A Response init or headers object read inside `with` may be shadowed to HTML (#431).
    { code: "function h(req) { const INIT = { headers: { 'content-type': 'text/plain' } }; with (req.query) { return new Response(`<p>${req.query.q}</p>`, INIT); } }", ...WITH_SCRIPT, errors: html },
    { code: "function h(req) { const H = { 'content-type': 'text/plain' }; with (req.query) { return new Response(`<p>${req.query.q}</p>`, { headers: H }); } }", ...WITH_SCRIPT, errors: html },
    // A `with` decides before the parameter does: an init parameter read inside it may be shadowed too.
    { code: "function h(req, init) { with (req.query) { return new Response(`<p>${req.query.q}</p>`, init); } }", ...WITH_SCRIPT, errors: html },
    { code: "function h(req, h2) { with (req.query) { return new Response(`<p>${req.query.q}</p>`, { headers: h2 }); } }", ...WITH_SCRIPT, errors: html },
  ],
});
