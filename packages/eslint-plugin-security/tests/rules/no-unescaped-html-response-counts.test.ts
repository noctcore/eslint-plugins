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
