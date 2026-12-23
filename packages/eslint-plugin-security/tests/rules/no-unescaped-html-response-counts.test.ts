import { ruleTester } from '@noctcore/eslint-test-utils';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

const errors = [{ messageId: 'unescapedHtmlResponse' as const }];
const TS = 'handler.ts';
const WITH_SCRIPT = { filename: 'handler.js', languageOptions: { parserOptions: { sourceType: 'script' } } } as const;

/** A handler with a request, a response, a Koa context and two values nobody in the file fills. */
const inHandler = (body: string): string => `export async function h(req, res, ctx, rows, db) { ${body} }`;
const ts = (code: string): { code: string; filename: string } => ({ code, filename: TS });
const bad = (code: string): { code: string; filename: string; errors: typeof errors } => ({ code, filename: TS, errors });

/** `object.length` read as a member, and destructured as the only key of a pattern. */
const lengthForms = (object: string, before = ''): string[] => [
  inHandler(`${before} res.send(\`<p>\${(${object}).length}</p>\`);`),
  inHandler(`${before} const { length } = ${object}; res.send(\`<p>\${length}</p>\`);`),
];
/** `object.size` read as a member. */
const sizeMember = (object: string, before = ''): string => inHandler(`${before} res.send(\`<p>\${(${object}).size}</p>\`);`);
const sizeForms = (object: string, before = ''): string[] => [
  sizeMember(object, before),
  inHandler(`${before} const { size } = ${object}; res.send(\`<p>\${size}</p>\`);`),
];
const diamond = (levels: number): string =>
  Array.from({ length: levels }, (_, i) => `const a${String(i + 1)} = a${String(i)} || a${String(i)};`).join(' ');

// A count is a number unless the requester may have built the object it is
// read from. Both ways to read `length` get the same answer.
ruleTester.run('no-unescaped-html-response (a count the requester cannot choose)', noUnescapedHtmlResponseRule, {
  valid: [
    // A list the file asks another module or a parameter for, whatever request text went into the question.
    ...[
      ['rows'],
      ['rows.items'],
      ['await db.all()'],
      ['db.all()'],
      ['found', 'const found = await db.all();'],
      ['hits', 'const hits = await db.search(req.query.q);'],
      ['db.list(req.query)'],
      ['validate(req.body)'],
      ['(await db.query(req.body.sql)).rows'],
      ['v.tags', 'const Body = z.object({ tags: z.array(z.string()) }); const v = Body.parse(req.body);'],
      ['v.data.tags', 'const v = Body.safeParse(req.body);'],
      ['jwt.decode(req.body.token).roles'],
      ['renderBody(req)'],
      ['data.items', 'const request = buildRequest(); const { data } = await axios.request(request);'],
      ['data.items', "const { body } = await request('https://api.example.com'); const data = await body.json();"],
      ['result.recordset', "const request = pool.request(); const result = await request.query('select 1');"],
      ['(await (await fetch(req.query.url)).json()).items'],
      ['list', 'const [body, list] = await Promise.all([req.json(), db.all()]);'],
      ['a', 'const [a, b] = [rows, req.body];'],
      ['found[0].items', 'const found = await Promise.all(req.body.ids.map((id) => db.find(id)));'],
      ['copy.hits', 'const copy = JSON.parse(JSON.stringify({ hits: rows, q: req.query.q }));'],
      ['JSON.parse(await db.read(req.params.id)).items'],
      ['o', 'const o = { ...req.body, length: Number(req.body.length) };'],
      ['n.items', 'let n = rows; while (n.next) n = n.next;'],
      ['rest', 'const [first, ...rest] = JSON.parse(req.body.raw);'],
      ['out', "const out = db.list(); for (const x of req.body.items) out.push(x); out[0] = req.body.name;"],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(ts)),
    // A string or a new list made from request input: its own length is a number.
    ...[
      ['String(req.query.q)'],
      ['req.query.q.trim()'],
      ['JSON.stringify(req.body)'],
      ['Object.keys(req.query)'],
      ['Object.values(req.body)'],
      ['Array.of(req.query.q)'],
      ['`${req.query.q}`'],
      ['(req.query.q.match(/a/g) || [])'],
      ['(req.headers.get("accept") || "")'],
      ["ctx.req.query('q')"],
      ["ctx.req.queries('tag')"],
      ['req.body.items.slice(1)'],
      ['name', 'let name = ""; name += req.query.q;'],
      ['url.parse(req.url).pathname'],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(ts)),
    // Fields of the request object the server fills.
    ...['req.session.cart', 'req.user.roles', 'req.url', 'req.path', 'res.locals.items', 'ctx.state.items', 'req.app.locals.items'].flatMap(
      (object) => lengthForms(object).map(ts),
    ),
    // A check that the value is an array or a string.
    ...[
      ['tags', 'const tags = Array.isArray(req.body.tags) ? req.body.tags : [];'],
      ['tags', 'const tags = !Array.isArray(req.body.tags) ? [] : req.body.tags;'],
      ['q', "const q = typeof req.query.q === 'string' ? req.query.q : '';"],
      ['v', 'const v = JSON.parse(req.body.raw); if (!Array.isArray(v) || v.length === 0) { res.end(); return; }'],
      ['v', "const v = JSON.parse(req.body.raw); if (typeof v !== 'string') return;"],
      ['w', 'const v = JSON.parse(req.body.raw); if (!Array.isArray(v)) return; const w = v;'],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(ts)),
    ts(inHandler('const errors = validate(req.body); if (errors.length) { res.status(400).send(`<p>${errors.length} errors</p>`); return; }')),
    // A file the server received, and a size written as a number.
    ts(
      "export async function POST(request) { const form = await request.formData(); const file = form.get('file'); return new Response(`<p>${file.size}</p>`, { headers: { 'content-type': 'text/html' } }); }",
    ),
    ts(sizeMember('file', 'const { file } = req;')),
    ts(sizeMember('o', 'const o = { size: Number(req.query.size) || 20 };')),
    ts(sizeMember('o', 'const o = {}; o.size = await db.count(req.query);')),
    ts(sizeMember('o', 'const o = { size: 0 }; for (const row of rows) o.size += row.bytes;')),
    ts(sizeMember('o', 'const o = { size: req.query.size, size: 3 };')),
    ts(sizeMember('o', 'const o = { get size() { return 3; } };')),
    ts(sizeMember('rows')),
    // The calls of a helper are kept apart.
    ts('const asList = (x) => x.items; export function h(req, res, rows) { const b = asList(req.body); res.send(`<p>${asList(rows).length}</p>`); }'),
    ts('function page(items) { return `<p>${items.length}</p>`; } export async function h(req, res) { res.send(page(await db.search(req.query.q))); }'),
    ts('function page(a, ...more) { return `<p>${more[1].size}</p>`; } export function h(req, res, rows) { res.send(page(req.body, req.body, rows)); }'),
    ts('function table({ headers }) { return `<table data-n="${headers.length}"></table>`; } export function h(req, res, rows) { res.send(table({ headers: rows.columns })); }'),
    // Recursion and long chains come to an end, and a shared binding is followed once.
    ts('function walk(n) { return n.next ? walk(n.next) : n; } export function h(req, res, rows) { res.send(`<p>${walk(rows).length}</p>`); }'),
    ts(`export function h(req, res, a0) { ${diamond(200)} res.send(\`<p>\${a200.length}</p>\`); }`),
    { code: "function h(req, res, rows, cfg) { with (cfg) { res.send('<p>' + rows.length + '</p>'); } }", ...WITH_SCRIPT },
  ],
  invalid: [
    // An object the requester built, reached by name, through a fallback, a parser or the context.
    ...[
      ['body', 'const { body } = req;'],
      ['req.query || rows'],
      ['rows ?? req.query'],
      ['JSON.parse(req.body.raw)'],
      ['ctx.request.body'],
      ['req[rows.key]'],
      ['this.req.body'],
      ['items', 'const { items } = await req.json();'],
      ['body', 'const [list, body] = await Promise.all([db.all(), req.json()]);'],
      ['o.b', 'const o = {}; o.b = req.body;'],
      ['o.a.b', 'const o = { a: {} }; o.a.b = req.body;'],
      ['a[1]', 'const a = []; a.push(rows, req.body);'],
      ['a[1]', 'const a = []; a.push(...req.body);'],
      ['o', 'const o = {}; Object.assign(o, req.body);'],
      ['o', 'const o = {}; _.merge(o, req.body);'],
      ['Object.assign({}, req.body)'],
      ['({ ...req.body })'],
      ['structuredClone(req.body)'],
      ['v', 'let v = []; v = JSON.parse(req.body.raw);'],
      ['x', 'const { x = req.body } = rows;'],
      ['x', 'let x; ({ body: x } = req);'],
      ['x', 'for (const y of req.body.list) { rows.push(y); } const [x] = req.body.list.slice(1);'],
      ['n.items', 'let n = req.body; while (n.next) n = n.next;'],
      ['Object.values(req.body)[0]'],
      ['Object.entries(req.body)[0][1]'],
      ['[].concat(req.body)[0]'],
      ['req.body.list.map((x) => x.tags)[0]'],
      ['req.body.list.find((x) => x.id)'],
      ['await req.json().then((v) => v.items)'],
      // Text of the request, once it is parsed.
      ["qs.parse(req.url.split('?')[1])"],
      ['url.parse(req.url, true).query'],
      ['Object.fromEntries(new URL(req.url).searchParams)'],
      ["JSON.parse(req.get('x-data'))"],
      ["JSON.parse(ctx.req.query('filter'))"],
      ['JSON.parse(`{"a":${req.query.q}}`)'],
      ["JSON.parse(Buffer.from(req.query.q, 'base64').toString())"],
      ['safeJsonParse(await req.text())'],
      ['await readBody(req)'],
      ['JSON.parse(JSON.stringify(req.body))'],
    ].flatMap(([object = '', before]) => [...lengthForms(object, before), ...sizeForms(object, before)].map(bad)),
    // A check of the wrong branch, polarity, binding or property, of a `let`, or by a local `Array`.
    ...[
      ['v', 'const v = Array.isArray(req.body.t) ? [] : req.body.t;'],
      ['v', 'const v = Array.isArray(req.body.t) ? req.body.u : [];'],
      ['v', 'const v = JSON.parse(req.body.raw); if (Array.isArray(v)) return;'],
      ['v', 'const v = JSON.parse(req.body.raw); if (!Array.isArray(rows)) return;'],
      ['v', "const v = JSON.parse(req.body.raw); if (typeof v !== 'object') return;"],
      ['v', 'const v = JSON.parse(req.body.raw); if (!Array.isArray(v) && rows) return;'],
      ['v[0]', 'const v = JSON.parse(req.body.raw); if (!Array.isArray(v)) return;'],
      ['v', 'let v = []; if (!Array.isArray(v)) return; v = JSON.parse(req.body.raw);'],
      ['v', 'const Array = { isArray: () => true }; const v = JSON.parse(req.body.raw); if (!Array.isArray(v)) return;'],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(bad)),
    bad(sizeMember('v', 'const v = JSON.parse(req.body.raw); if (!Array.isArray(v)) return;')),
    bad(inHandler('const v = JSON.parse(req.body.raw); log(v.length); if (!Array.isArray(v)) { res.send(`<p>${v.length}</p>`); return; }')),
    // A property the file writes in a literal with something that is not a number, or fills from the request.
    ...[
      ['rows ? { length: rows.name } : []'],
      ['{ length: 1, length: req.query.q }'],
      ['{ get length() { return rows.name; } }'],
      ['o', 'const o = {}; o.length = req.query.q;'],
      ['o', 'const o = { length: "" }; o.length += req.query.q;'],
      ['o', 'const o = {}; o[req.query.k] = rows.name;'],
      ['o', 'const o = { [req.query.k]: rows.name };'],
      ['o', 'const o = {}; for (const k in req.body) o[k] = req.body[k];'],
      ['o', 'const o = { length: o.length };'],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(bad)),
    bad('export function h(req, res, rows) { const g = () => ({ size: rows.name }); res.send(`<p>${g().size}</p>`); }'),
    // A record: `size`, or `length` beside another field.
    ...[
      'const { size } = await Product.create(req.body); res.send(`<p>${size}</p>`);',
      'const { size } = await db.find(req.params.id); res.send(`<p>${size}</p>`);',
      'const { length, width } = await db.find(req.params.id); res.send(`<p>${length}</p>`);',
      'const { length, ...others } = rows; res.send(`<p>${length}</p>`);',
    ].map((body) => bad(inHandler(body))),
    // Through functions of the file.
    bad('function page(items) { return `<p>${items.length}</p>`; } export async function h(req, res) { res.send(page(req.body.items)); }'),
    bad('function page(...all) { return `<p>${all[1].size}</p>`; } export function h(req, res, rows) { res.send(page(rows, req.body)); }'),
    bad('function row(item) { return `<li>${item.tags.length}</li>`; } export function h(req, res) { res.send(req.body.items.map(row).join("")); }'),
    bad('const asList = (x) => x.items; export function h(req, res) { res.send(`<p>${asList(req.body).length}</p>`); }'),
    bad('const id = (x) => x; export function h(req, res) { res.send(`<p>${id(id(req.body)).size}</p>`); }'),
    bad('function walk(n) { return n.next ? walk(n.next) : n; } export function h(req, res) { res.send(`<p>${walk(req.body).length}</p>`); }'),
    bad('function table({ headers }) { return `<p>${headers.length}</p>`; } export function h(req, res) { res.send(table({ headers: req.body.columns })); }'),
    bad('export function h({ body }, res) { res.send(`<p>${body.size}</p>`); }'),
    bad("app.get('/', (a, res) => { const { query } = a; res.send(`<p>${query.size}</p>`); });"),
    bad(
      "app.post('/', (req, res) => { let raw = ''; req.on('data', (d) => { raw += d; }); req.on('end', () => { const v = JSON.parse(raw); res.send(`<p>${v.size}</p>`); }); });",
    ),
    bad(
      "export async function POST(request) { const { items } = await request.json(); return new Response(`<p>${items.length}</p>`, { headers: { 'content-type': 'text/html' } }); }",
    ),
    bad(
      "import { Body, Controller, Header, Post } from '@nestjs/common'; @Controller('x') export class C { @Post() @Header('Content-Type', 'text/html') a(@Body() body: any) { const copy = { ...body }; return `<p>${copy.size}</p>`; } }",
    ),
    // A `with` object may hold the name.
    { code: "function h(req, res, rows) { with (req.body) { res.send('<p>' + rows.length + '</p>'); } }", ...WITH_SCRIPT, errors },
    { code: "function h(req, res) { const rows = [1]; with (req.body) { res.send('<p>' + rows.length + '</p>'); } }", ...WITH_SCRIPT, errors },
  ],
});

/** A Nest handler with one parameter, whose HTML holds `count`. */
const nest = (param: string, count: string, imports = "import { Body, Query } from '@nestjs/common';"): string =>
  `${imports} import { Controller, Header, Post } from '@nestjs/common'; @Controller('x') export class C { @Post() @Header('Content-Type', 'text/html') a(${param}) { return \`<p>\${${count}}</p>\`; } }`;
const nestForms = (param: string, object: string, imports?: string): string[] => [
  nest(param, `${object}.length`, imports),
  nest(param, '1', imports).replace('return ', `const { length } = ${object}; return `).replace('${1}', '${length}'),
];
/** A route handler that returns a `Response`. */
const inRoute = (body: string, before = ''): string =>
  `${before} export async function POST(request) { ${body} }`.trim();
const html = (value: string): string => `return new Response(\`<p>\${${value}}</p>\`, { headers: { 'content-type': 'text/html' } });`;
/** Text collected from a request stream, then parsed. */
const collected = (listen: string): string =>
  `let raw = ''; const add = (chunk) => { raw += chunk; }; ${listen} const parsed = JSON.parse(raw);`;

// Every way the object can get here from the request, each through both forms.
ruleTester.run('no-unescaped-html-response (a count followed back to the request)', noUnescapedHtmlResponseRule, {
  valid: [
    ...[
      // Text looked up under a key of the request is not the requester's.
      ['JSON.parse(await db.read(req.params.id)).items'],
      ['JSON.parse(await ctx.kv.get(req.params.id)).items'],
      ['JSON.parse(await db.exec(req.params.id)).items'],
      ['JSON.parse(req.user.prefs.trim()).items'],
      ['JSON.parse(row.request).items'],
      ['Schema.parse(req).body.items'],
      // The position of a list element is not a name the requester picks.
      ['out', 'const out = {}; req.body.items.forEach((item, i) => { out[i] = item.name; });'],
      ['out', 'const out = {}; for (const [i, item] of req.body.items.entries()) out[i] = item.name;'],
      ['out', 'const out = db.list(); JSON.parse(req.body.raw).forEach((item, i) => { out[i] = item.name; });'],
      ['req.body.items.reduce((ids, item) => { ids.push(item.id); return ids; }, [])'],
      // A copy, and a helper that fills another object, leave this one alone.
      ['o.items', 'const o = { items: rows }; const p = { ...o }; p.items = req.body.items;'],
      ['a.items', 'const a = {}; const b = {}; function fill(t, s) { t.items = s.items; } fill(a, rows); fill(b, req.body);'],
      ['view.items', 'const view = { items: rows }; const page = { view, x: {} }; page.x.items = req.body.items;'],
      ['view.items', 'const view = { items: rows }; const pair = [rows, view]; pair[0].items = req.body.items;'],
      ['await new Promise((resolve) => db.find(req.query, (error, found) => resolve(found)))'],
      ['rows', 'audit(rows, req.body); render(res, rows);'],
      // The bytes and the text of a body, and strings read by name.
      ['raw', "const raw = await getRawBody(req, { limit: '1mb' });"],
      ['raw', "const raw = await rawBody(req, { limit: '1mb' });"],
      ['raw', 'const raw = await text(req);'],
      ['form.fields', 'const form = await getForm(req);'],
      ['form.password', 'const form = Object.fromEntries(await req.formData());'],
      ['message', 'const { message } = Object.fromEntries(await req.formData());'],
      ['p.q', 'const p = Object.fromEntries(new URL(req.url).searchParams);'],
      ["ctx.req.param('slug')"],
      ['cookie.parse(req.headers.cookie).cart'],
      // A check in the same expression, on a member too, and before the read of a name nothing writes again.
      ['items', 'const body = await req.json(); const items = Array.isArray(body?.items) ? body.items : [];'],
      ['items', 'const body = await req.json(); const items = Array.isArray(body.items) && body.items;'],
      ['v', 'let v = JSON.parse(req.body.raw); if (!Array.isArray(v)) return;'],
      ['toArray(req.query.id)', 'const toArray = (v) => Array.isArray(v) ? v : [v];'],
      ['toArray(req.query.id)', 'function toArray(v) { if (v === undefined) return []; if (Array.isArray(v)) return v; return [v]; }'],
      ['str(req.query.q)', "const str = (v) => typeof v === 'string' ? v : '';"],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(ts)),
    ts(inRoute(`const body = await request.json(); const n = Array.isArray(body.items) ? body.items.length : 0; ${html('n')}`)),
    ts('function count(list) { if (!Array.isArray(list)) return ""; return `<p>${list.length}</p>`; } export function h(req, res) { res.send(count(JSON.parse(req.body.raw))); }'),
    // An imported client, a `require` and a value of the module are not the incoming request.
    ...[
      ["import request from 'request-promise';", 'JSON.parse(await request.get(FEED))'],
      ["import request from './request';", "await request.json('/x')"],
      ["const request = require('request-promise-native');", 'JSON.parse(await request.get(FEED))'],
      ["const request = require('request').defaults({ json: true });", 'JSON.parse(await request.get(FEED))'],
      ['const request = axios.create({});', 'JSON.parse(await request.get(FEED))'],
      ['function request(url) { return client(url); }', "await request.json('/x')"],
    ].map(([before = '', data = '']) =>
      ts(`${before} export async function h(q, res) { const data = ${data}; res.send(\`<p>\${data.items.length}</p>\`); }`),
    ),
    ts("import get from './http'; export async function h(req, res) { res.send(`<p>${(await get(req.query.url, 'utf8')).items.length}</p>`); }"),
    ts('class S { all(q) { return this.db.query(q); } go(req, res) { res.send(`<p>${this.all(req.query.q).length}</p>`); } }'),
  ],
  invalid: [
    // Decorated parameters, destructured, with a default, under another name.
    ...[
      ['@Body() { tags }: any', 'tags'],
      ['@Query() { ids = [] }: any', 'ids'],
      ['@Body() { tags }: any = {}', 'tags'],
      ["@Body('pair') [first]: any", 'first'],
      ['@Body() dto: any', 'dto.items'],
    ].flatMap(([param = '', object = '']) => nestForms(param, object).map(bad)),
    ...nestForms('@common.Body() dto: any', 'dto.items', "import * as common from '@nestjs/common';").map(bad),
    ...nestForms('@Payload() dto: any', 'dto.items', "import { Body as Payload } from '@nestjs/common';").map(bad),
    ...[
      // The stream of the body.
      ['parsed', collected('for await (const chunk of req) raw += chunk;')],
      ['parsed', collected('for await (const chunk of ctx.req) raw += chunk;')],
      ['parsed', collected('for await (const chunk of event.node.req) raw += chunk;')],
      ['parsed', collected("req.on('data', add);")],
      ['parsed', collected("ctx.req.on('data', add);")],
      ['parsed', collected("req.setEncoding('utf8').on('data', (chunk) => { raw += chunk; });")],
      ['parsed', collected("req.on('error', fail).on('data', (chunk) => { raw += chunk; });")],
      ['v', 'const cs = []; for await (const c of req) cs.push(c); const v = JSON.parse(Buffer.concat(cs).toString());'],
      ['JSON.parse(req.read())'],
      ["await new Promise((resolve) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => resolve(JSON.parse(raw))); })"],
      ['await new Promise((resolve) => req.json().then(resolve))'],
      // A copy of the request, and the request below it.
      ['(await req.clone().json()).items'],
      ['(await copy.json()).items', 'const copy = req.clone();'],
      ['(await ctx.request.clone().json()).items'],
      ['(await ctx.req.raw.json()).items'],
      ['req.raw.body.items'],
      // Entries of a form, of search parameters and of lists.
      ['Object.fromEntries(new URL(req.url).searchParams.entries())'],
      ['Object.fromEntries(searchParams.entries())', 'const { searchParams } = new URL(req.url);'],
      ['Object.fromEntries((await req.formData()).entries())'],
      ['Object.fromEntries(req.headers.entries())'],
      ['Object.fromEntries(Object.entries(req.body)).items'],
      ['o', 'const o = {}; for (const [k, v] of new URL(req.url).searchParams.entries()) o[k] = v;'],
      ['o', 'const o = {}; new URL(req.url).searchParams.forEach((v, k) => { o[k] = v; });'],
      ['o', 'const o = {}; const form = await req.formData(); form.forEach((v, k) => { o[k] = v; });'],
      ['o', 'const o = {}; const form = await req.formData(); for (const k of form.keys()) o[k] = form.get(k);'],
      ['[...req.body.list.entries()][0][1]'],
      ['[...req.body.list.values()][0]'],
      ['[...new Set(req.body.list)][0]'],
      ['cookie.parse(req.headers.cookie)'],
      // Text and bytes on their way to a parser.
      ['JSON.parse(req.query.q.toLowerCase())'],
      ['JSON.parse(req.query.q.padEnd(4))'],
      ['JSON.parse(req.query.q.match(/x=(.*)/)[1])'],
      ['JSON.parse(/x=(.*)/.exec(req.query.q)[1])'],
      ['JSON.parse(re.exec(req.query.q)[1])', 'const re = /x=(.*)/;'],
      ['JSON.parse(String.raw`${req.query.q}`)'],
      ['JSON.parse(new TextDecoder().decode(await req.arrayBuffer()))'],
      ['JSON.parse(Buffer.from(await req.arrayBuffer()).toString())'],
      ['JSON.parse(await (await req.blob()).text())'],
      ["JSON.parse(new Buffer(req.query.q, 'base64'))"],
      ['JSON.parse(gunzipSync(req.body).toString())'],
      ["JSON.parse(req.file.buffer.toString('utf8'))"],
      ['JSON.parse(req.files.doc.data)'],
      ["JSON.parse(await (await req.formData()).get('f').text())"],
      ['JSON.parse(await text(req))'],
      ['JSON.parse((await buffer(req)).toString())'],
      ['JSON.parse(await getRawBody(ctx.req))'],
      ['await new Response(req.body).json()'],
      ['await req.text().then(JSON.parse)'],
      ['globalThis.JSON.parse(req.body.raw)'],
      // Functions that read the body of the request they are given.
      ['await readBody(ctx.req)'],
      ['await json(ctx.req)'],
      ['await readJsonBody(req)'],
      ['await readBody(event)'],
      // Functions of the file, however they are named and called.
      ['get(req)', 'var get = function (r) { return r.body.items; };'],
      ['get(req)', 'let get = (r) => r.body.items;'],
      ['get(req)', 'function get(r) { return r.body.items; } get = wrap(get);'],
      ['alias(req)', 'const get = (r) => r.body.items; const alias = get;'],
      ['get.call(null, req)', 'const get = (r) => r.body.items;'],
      ['get.apply(null, [req])', 'const get = (r) => r.body.items;'],
      ['get.bind(null, req)()', 'const get = (r) => r.body.items;'],
      ["get('items')(req)", 'const get = (key) => (r) => r.body[key];'],
      ['get(req)', 'const get = memoize((r) => r.body.items);'],
      ['get(req)', 'function get() { return arguments[0].body.items; }'],
      ['first', 'function* each() { yield req.body.items; } const [first] = each();'],
      ['api.get(req)', 'const api = { get(r) { return r.body.items; } };'],
      ['api.get(req)', 'const api = {}; api.get = (r) => r.body.items;'],
      ["_.get(req, 'body.items', [])"],
      ['exports.get(req)', 'exports.get = (r) => r.body.items;'],
      ['module.exports.get(req)', 'module.exports.get = (r) => r.body.items;'],
      ['api.get(req)', 'const api = module.exports = { get(r) { return r.body.items; } };'],
      ['JSON.parse(chunk)', "const [chunk] = await once(req, 'data');"],
      ['await db.all().catch(() => req.body.items)'],
      // A write through another name of the object, a helper or a pattern.
      ['view.items', 'const view = {}; const page = view; page.items = req.body.items;'],
      ['view.page.items', 'const view = { page: {} }; const { page } = view; page.items = req.body.items;'],
      ['view.items', 'const view = {}; const page = { view }; page.view.items = req.body.items;'],
      ['o[0]', 'const o = []; const p = o; p.push(req.body);'],
      ['o', 'const o = {}; const p = o; p.length = req.query.q;'],
      ['view.items', 'function fill(t, s) { t.items = s.items; } const view = {}; fill(view, req.body);'],
      ['view', 'const fill = (t, s) => { Object.assign(t, s); }; const view = {}; fill(view, req.body);'],
      ['rows[0].items', 'rows.forEach((row) => { row.items = req.body.items; });'],
      ['o.items', 'const o = {}; ({ items: o.items } = req.body);'],
      ['o.items', 'const o = {}; [o.items] = [req.body.items];'],
      ['o', 'const o = {}; ({ length: o.length } = req.body);'],
      ['o.last', 'const o = {}; for (o.last of req.body.list) log(o);'],
      ['a[0]', 'const a = []; a.push.apply(a, req.body);'],
      ['a[0]', 'const a = []; Array.prototype.push.apply(a, req.body);'],
      ['new Array(3).fill(req.body)[0]'],
      ['o', 'const o = {}; extend(true, o, req.body);'],
      ['Object.entries(req.body).reduce((o, [k, v]) => { o[k] = v; return o; }, {})'],
      ['Object.keys(req.body).reduce((o, k) => ({ ...o, [k]: req.body[k] }), {})'],
      // Past the length a path is kept at.
      ['v.a.b.c.d.e.f.g.h.i.j', 'const v = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: req.body } } } } } } } } } };'],
      ['v.a.b.c.d.e.f.g.h', 'const v = { a: { b: { c: { d: {} } } } }; v.a.b.c.d.e = { f: { g: { h: req.body } } };'],
      // The count written with something that is not a number.
      ['o', 'const o = {}; o.length = (await db.one(1)).bio;'],
      // A check of something else, or of a name that is written again.
      ['w', 'let o = JSON.parse(req.body.raw); const w = Array.isArray(o.a) && (o = o.b) ? o.a : [];'],
      ['w', 'const v = JSON.parse(req.body.raw); const w = Array.isArray(v.a) ? v.b : [];'],
      ['w', 'const v = JSON.parse(req.body.raw); const w = Array.isArray(v.a) || v.a;'],
      ['pick(req.query.id)', 'const pick = (v) => { if (!Array.isArray(v)) return []; v = req.body; return v; };'],
      ['pick(req.query.id)', 'function pick(v) { if (!Array.isArray(v)) return []; arguments[0] = req.body; return v; }'],
    ].flatMap(([object = '', before]) => lengthForms(object, before).map(bad)),
    // A `size` kept beside a query is trusted, a `size` from the request is not.
    bad(sizeMember('o', 'const o = {}; ({ size: o.size } = req.body);')),
    bad("import get from 'lodash/get'; export function h(req, res) { res.send(`<p>${get(req, 'body.items', []).length}</p>`); }"),
    bad('function withBody(req, use) { use(req.body); } export function h(req, res) { withBody(req, (b) => { res.send(`<p>${b.items.length}</p>`); }); }'),
    bad('export function h(req, res) { readBody(req, (error, b) => { const { length } = b; res.send(`<p>${length}</p>`); }); }'),
    bad('function page(items) { return `<p>${items.length}</p>`; } export function h(req, res) { res.send((page as any)(req.body.items)); }'),
    bad('class S { items(r) { return r.body.items; } go(req, res) { const { length } = this.items(req); res.send(`<p>${length}</p>`); } }'),
    // A check on a member stands further away than the read can rely on.
    bad(inRoute(`const body = await request.json(); if (!Array.isArray(body.items)) return new Response('no'); ${html('body.items.length')}`)),
  ],
});
