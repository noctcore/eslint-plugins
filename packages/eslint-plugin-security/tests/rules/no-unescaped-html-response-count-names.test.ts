import { ruleTester } from '@noctcore/eslint-test-utils';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

const errors = [{ messageId: 'unescapedHtmlResponse' as const }];
const ts = (code: string): { code: string; filename: string } => ({ code, filename: 'handler.ts' });
const bad = (code: string): { code: string; filename: string; errors: typeof errors } => ({ code, filename: 'handler.ts', errors });

/** An object to count, the handler's own code before it, and the code around the handler. */
type Count = readonly [object: string, before?: string, outside?: string];

const inHandler = (body: string): string => `export async function h(req, res, ctx, rows, db) { ${body} }`;
const memberForm = ([object, before = '', outside = '']: Count): string =>
  `${outside} ${inHandler(`${before} res.send(\`<p>\${(${object}).length}</p>\`);`)}`;
const patternForm = ([object, before = '', outside = '']: Count): string =>
  `${outside} ${inHandler(`${before} const { length } = ${object}; res.send(\`<p>\${length}</p>\`);`)}`;

/** Request data that reaches the object under another name of it, or of the function that writes it. */
const ROUTES: readonly Count[] = [
  // Another name of the object, for an element or a part of it.
  ['cart.lines[0].tags', 'const cart = await db.cart(); const line = cart.lines.find((l) => l.id); line.tags = req.body.tags;'],
  ['cart.lines[0].tags', 'const cart = await db.cart(); cart.lines.find((l)=>l.id).tags = req.body.tags;'],
  ['cart.lines[0].tags', 'const cart = await db.cart(); cart.lines.at(-1).tags = req.body.tags;'],
  ['cart.lines[0].tags', 'const cart = { lines: [{}] }; const line = cart.lines.find((l) => l.id); line.tags = req.body.tags;'],
  ['cart.lines[0].tags', 'const cart = await db.cart(); const l = cart.lines.pop(); l.tags = req.body.tags; cart.lines.push(l);'],
  ['cart.lines[0].tags', 'const cart = await db.cart(); let line; for (line of cart.lines) { line.tags = req.body.tags; }'],
  ['list[0].tags', 'const list = await db.all(); const lines = [...list]; lines[0].tags = req.body.tags;'],
  ['list[0].tags', 'const list = await db.all(); for (const l of Object.values(list)) l.tags = req.body.tags;'],
  ['list[0].tags', 'const list = await db.all(); for (const l of list.values()) l.tags = req.body.tags;'],
  ['list[0].tags', 'const list = await db.all(); for (const [i, l] of list.entries()) l.tags = req.body.tags;'],
  ['list[0].tags', 'const list = await db.all(); for (const [i, l] of Object.entries(list)) l.tags = req.body.tags;'],
  ['line.tags', 'const view = { lines: [] }; const line = {}; view.lines.push(line); view.lines[0].tags = req.body.tags;'],
  ['v.items', 'const v = {}; const p = (() => v)(); p.items = req.body.items;'],
  ['v.items', 'const v = {}; function* g() { yield v; } for (const x of g()) x.items = req.body.items;'],
  ['cart.tags', 'fill(req.body);', 'const cart = {}; function fill(b, c = cart) { c.tags = b.tags; }'],
  ['v.items', 'const v = {}; fill.call(v, req.body);', 'function fill(s) { this.items = s.items; }'],
  ['v.items', 'const v = {}; const f = fill.bind(null, v); f(req.body);', 'function fill(t, s) { t.items = s.items; }'],
  ['v.items', 'const v = {}; fill({ target: v, from: req.body });', 'function fill({ target, from }) { target.items = from.items; }'],
  ['v.items', 'const v = {}; fill(v, req.body);', 'function fill(...a) { a[0].items = a[1].items; }'],
  ['v.items', 'const v = {}; fill(v, req.body);', 'function fill() { arguments[0].items = arguments[1].items; }'],
  ['list[0].items', 'const list = await db.all(); list.filter(Boolean).slice(0, 1)[0].items = req.body.items;'],
  ['v.items', 'const v = {}; req.body.list.reduce((acc, x) => { acc.items = x.items; return acc; }, v);'],
  ['list[0].items', 'const list = await db.all(); list.sort((a, b) => { a.items = req.body.items; return 0; });'],
  ["m.get('a').items", "const m = new Map([['a', { }]]); m.get('a').items = req.body.items;"],
  ['v.items', "const m = new Map(); const v = {}; m.set('k', v); m.forEach((x) => { x.items = req.body.items; });"],
  ['v.items', 'const m = new WeakMap(); const v = {}; m.set(req, v); m.get(req).items = req.body.items;'],
  ['v.items', "const v = {}; const o = Object.fromEntries([['a', v]]); o.a.items = req.body.items;"],
  ['v.items', 'const v = {}; const o = Object.assign({}, { v }); o.v.items = req.body.items;'],
  ['v.a.items', 'const v = { a: {} }; const { ...r } = v; r.a.items = req.body.items;'],
  ['v[0].items', 'const v = [{}]; const [...r] = v; r[0].items = req.body.items;'],
  ['v.items', 'const v = {}; try { throw v; } catch (e) { e.items = req.body.items; }'],
  ['v.items', 'const v = {}; try { throw { v }; } catch ({ v: e }) { e.items = req.body.items; }'],
  ['v.items', 'const v = { items: [] }; const o = { *[Symbol.iterator]() { yield v; } }; for (const x of o) x.items = req.body.items;'],
  ['v.items', 'const v = {}; function* a() { yield v; } a().next().value.items = req.body.items;'],
  ['v.items', 'const v = {}; const p = await new Promise((r) => r(v)); p.items = req.body.items;'],
  ['v.items', 'const v = {}; const [p] = await Promise.all([v]); p.items = req.body.items;'],
  ['v.items', 'const v = {}; const [p] = await Promise.allSettled([Promise.resolve(v)]); p.value.items = req.body.items;'],
  ['list[0].items', 'const list = await db.all(); Array.from(list, (x) => { x.items = req.body.items; });'],
  ['v.items', 'const v = {}; [[v]].flat()[0].items = req.body.items;'],
  ['list[0].items', 'const list = await db.all(); _.each(list, (x) => { x.items = req.body.items; });'],
  ['list[0].items', 'const list = await db.all(); _.find(list, { id: 1 }).items = req.body.items;'],
  ['r.get()', 'const r = new R(); r.set(req.body.items);', 'function R() { this.v = []; } R.prototype.set = function (x) { this.v = x; }; R.prototype.get = function () { return this.v; };'],
  ['r.v', 'const r = new Q(); r.set(req.body.items);', 'class R { v = []; set(x) { this.v = x; } } class Q extends R {}'],
  ['r.v', 'const r = new R(req.body.items);', 'class R { constructor(v) { this.v = v; } }'],
  ['r.v', 'const r = new R(req.body.items);', 'class R { constructor(public v: any) {} }'],
  ['s.items', 'const o = { get v() { return s; } }; o.v.items = req.body.items;', 'const s = {};'],
  ['globalThis.cache.items', 'globalThis.cache = {}; cache.items = req.body.items;'],
  ['exports.items', 'module.exports.items = req.body.items;'],
  // A copy under names the file does not write out, where only the coarse walk sees the source or the target.
  ['view', 'const input = safeParse(() => JSON.parse(req.body.raw)); const view = {}; for (const key of Object.keys(input)) view[key] = input[key];', 'const safeParse = (fn) => { try { return fn(); } catch { return {}; } };'],
  ['view', 'const view = {}; for (const [key, value] of Object.entries(reader(req).all())) view[key] = value;', 'const reader = (r) => ({ all: () => r.body });'],
  ['Object.entries(reader(req).all()).reduce((o, [k, v]) => { o[k] = v; return o; }, {})', '', 'const reader = (r) => ({ all: () => r.body });'],
  ['state', 'const state = {}; const getState = () => state; for (const k in req.body) getState()[k] = req.body[k];'],
  ['view', 'const view = {}; const page = Object.assign(view, { a: 1 }); for (const k of Object.keys(req.body)) page[k] = req.body[k];'],
  ['v', 'const v = {}; _.forEach(req.body, (x, k) => { v[k] = x; });'],
  ['v', 'const v = {}; req.headers.forEach((x, k) => { v[k] = x; });'],
  ['v', 'const v = {}; sp(req).forEach((x, k) => { v[k] = x; });', 'const sp = (r) => new URL(r.url).searchParams;'],
  ['v', 'const v = {}; for (const [k, x] of new Map(Object.entries(req.body)).entries()) v[k] = x;'],
  ['v', "const v = {}; Object.defineProperty(v, 'length', { value: req.query.n });"],
  // A function that keeps its argument, called under another name.
  ['items()', 'const [items, setItems] = useState([]); setItems(req.body.items);', 'const useState = (initial) => { let v = initial; return [() => v, (next) => { v = next; }]; };'],
  ['read()', 'const { replace: setAll, read } = createStore(); setAll(req.body);', 'function createStore() { let v = []; return { replace(x) { v = x; }, read() { return v; } }; }'],
  ['s.get()', 'const s = store(); const put = s.set; put(req.body.items);', 'function store() { let v = []; return { set(x) { v = x; }, get() { return v; } }; }'],
  ['v', 'let v; const steps = [(b) => { v = b.items; }]; for (const step of steps) step(req.body);'],
  ['v', 'let v; const steps = [(b) => { v = b.items; }]; steps.forEach((s) => s(req.body));'],
  ['v', 'let v; const steps = { a: (b) => { v = b.items; } }; for (const k in steps) steps[k](req.body);'],
  ['out.items', 'const out = {}; const set = { list: (b) => { out.items = b.items; } }; set[req.query.kind](req.body);'],
  ['v', 'let v; const [set] = [(x) => { v = x; }]; set(req.body.items);'],
  ['v', 'let v; const o = { set items(x) { v = x; } }; o.items = req.body.items;'],
  ['c.read()', 'const c = new C(); c.items = req.body.items;', 'class C { #v = []; set items(x) { this.#v = x; } read() { return this.#v; } }'],
  ['o.items', '', 'let v; const o = { get items() { return v; } }; export function set(req) { v = req.body.items; }'],
  ['v', 'const cbs = []; const on = (f) => cbs.push(f); let v; on((x) => { v = x; }); cbs.forEach((f) => f(req.body.items));'],
  ['v', "let v; bus.on('a', (x) => { v = x; }); bus.emit('a', req.body.items);", 'class Bus { h = {}; on(n, f) { (this.h[n] ||= []).push(f); } emit(n, x) { this.h[n].forEach((f) => f(x)); } } const bus = new Bus();'],
  ['s.state().items', "const s = createStore(red); s.dispatch({ type: 'a', items: req.body.items });", 'const red = (s, a) => ({ ...s, items: a.items }); function createStore(r) { let st = {}; return { dispatch(a) { st = r(st, a); }, state: () => st }; }'],
  ['compose((x) => x.items, (r) => r.body)(req)', '', 'const compose = (...f) => (x) => f.reduceRight((a, g) => g(a), x);'],
  ['v.items', 'const v = {}; ((t) => (s) => { t.items = s.items; })(v)(req.body);'],
  // A name nobody declares, and fields of the server's own objects.
  ['global.cart', 'global.cart = req.body.cart;'],
  ['global.cart.items', 'global.cart = req.body.cart;'],
  ['cart', 'global.cart ??= req.body.cart; const { cart } = global;'],
  ['process.items', 'process.items = req.body.items;'],
  ['items', 'items = req.body.items;'],
  ['state.items', 'state.items = req.body.items;'],
  ['x', 'window.x = req.body.items;'],
  ['res.locals.items', 'res.locals.items = req.body.items;'],
  ['req.session.items', 'req.session.items = req.body.items;'],
  ['ctx.state.items', 'ctx.state.items = ctx.request.body.items;'],
  ['user.items', 'ctx.state.user = { items: ctx.request.body.items }; const { user } = ctx.state;'],
  ['r.v', 'const r = new R(); r.set(req.body.items);', 'class R { v = []; set(x) { this.v = x; } }'],
  ['v.items', "const v = {}; Object.defineProperty(v, 'items', { value: req.body.items });"],
  ['v.items', 'const v = {}; Object.defineProperties(v, { items: { value: req.body.items } });'],
  ['v.items', "const v = {}; Reflect.set(v, 'items', req.body.items);"],
  ['v.a.items', "const v = {}; _.set(v, 'a.items', req.body.items);"],
  // A list whose elements moved after it was awaited.
  ['body.items', 'const parts = await Promise.all([db.user(), req.json()]); const user = parts.shift(); const [body] = parts;'],
  ['parts[0]', 'const parts = await Promise.all([db.user(), req.json()]); parts.splice(0, 1);'],
  ['parts[1]', 'const parts = await Promise.all([req.json(), db.user()]); parts.reverse();'],
  ['v[0]', 'const v = [[], req.body.items]; v.copyWithin(0, 1);'],
];

// `const { length } = x` finds a write through every name the object goes by.
ruleTester.run('no-unescaped-html-response (a destructured length of an object with other names)', noUnescapedHtmlResponseRule, {
  valid: [
    ...(
      [
        // The database's list, beside writes of request text into other objects.
        ['found', 'const filter = {}; for (const k of ALLOWED) if (req.query[k]) filter[k] = req.query[k]; const found = await db.find(filter);'],
        ['found', 'ctx.state.q = ctx.query.q; ctx.body = ctx.query.q; const found = await ctx.db.all();'],
        ['found', 'res.locals.q = req.query.q; const found = await req.app.locals.db.all(); res.locals.found = found;'],
        ['cart.lines[0].tags', 'const cart = await db.cart(); const user = await db.user(); user.tags = req.body.tags; await user.save();'],
        ['cart.lines', 'const cart = await db.cart(); cart.lines.find((l) => l.id).note = req.body.note;'],
        // A key that counts, however it is counted.
        ['out', 'const out = {}; for (let i = 0; i < req.body.items.length; i++) out[i] = req.body.items[i];'],
        ['out', 'const out = {}; let n = 0; for (const x of req.body.items) out[n++] = x;'],
        ['out', 'const out = {}; for (const x of req.body.items) out[out.length] = x;'],
        // An ordinary method of an object or class of the file, given request text.
        ['found', 'const found = await repo.list(req.query.q);', "const repo = { list: async (q) => db.query('select', [q]) };"],
        [
          'found',
          'const svc = new Svc(db); const found = await svc.search(req.query.q);',
          "class Svc { constructor(d) { this.db = d; } async search(q) { return this.db.query('x', [q]); } }",
        ],
      ] satisfies Count[]
    ).map((parts) => ts(patternForm(parts))),
  ],
  invalid: [
    ...ROUTES.map((parts) => bad(patternForm(parts))),
    // The one method under a name is not the one called once the file replaces it.
    ...(
      [
        ['repo.list(req)', 'repo.list = (r) => r.body.items;', 'const repo = { list: () => [] };'],
        ['repo.list(req)', '', 'const over = { list: (r) => r.body.items }; const repo = { list: () => [], ...over };'],
        ['await req.json().then(camelize, () => [])'],
      ] satisfies Count[]
    ).map((parts) => bad(patternForm(parts))),
  ],
});

/** TypeScript writes the type of `this` as a first parameter, which no call passes. */
const THIS_PARAMETER: readonly Count[] = [
  ['get(req)', '', 'function get(this: void, r: any) { return r.body.items; }'],
  ['get(req)', '', 'const get = function (this: void, r) { return r.body.items; };'],
  ['items', 'const { items } = await read(req);', 'async function read(this: void, r) { return r.json(); }'],
  ['parse(req.body.raw)', '', 'function parse(this: void, raw: string) { return JSON.parse(raw); }'],
  ['get.call(ctx, req)', '', 'function get(this: any, r: any) { return r.body.items; }'],
  ['v.items', 'const v: any = {}; fill(v, req.body);', 'function fill(this: void, t, s) { t.items = s.items; }'],
];

ruleTester.run('no-unescaped-html-response (what a count is read from, in both forms)', noUnescapedHtmlResponseRule, {
  valid: [
    ...(
      [
        // A function of another module gives its own result, called or passed by name.
      ['body.items', 'const body = await req.json().then(Body.parse);'],
      ['body.items', 'const body = await req.json().then(validate);'],
      ['rs', 'const rs = await req.json().then(saveAll);'],
      ['products[0].images', 'const products = req.body.ids.map(findProduct);'],
      ['us[0].tags', 'const us = await Promise.all(req.body.ids.map(loadUser));'],
      ['us[0].tags', 'const us = req.body.ids.map(db.findUser);'],
      ['us[0].tags', 'const us = Array.from(req.body.ids, findProduct);'],
      ['tags[0]', 'const tags = req.body.tags.map(String);'],
      ['tags[0]', 'const tags = Array.from(req.body.tags, String);'],
        // A list or a string the callback of `filter` or `find` let through.
      ['names[0]', "const { tags } = await req.json(); const names = tags.filter((t) => typeof t === 'string');"],
      ['g[0]', 'const { groups } = await req.json(); const g = groups.filter(Array.isArray);'],
      ['g[0]', 'const { groups } = await req.json(); const g = groups.filter((x) => Array.isArray(x));'],
      ['t', "const { tags } = await req.json(); const t = tags.find((x) => typeof x === 'string');"],
      ] satisfies Count[]
    ).map((parts) => ts(memberForm(parts))),
    ...[
      // A record with a column called `request`, a failed request on an error, an event of a job.
      "export function logPage(entries, res) { res.send(entries.map((entry) => `<li>${entry.request.headers.length} headers</li>`).join('')); }",
      "export function p(logs, res) { let o = ''; for (const d of logs) { o += `<li>${d.request.headers.length}</li>`; } res.send(o); }",
      "export function p(har, res) { res.send(har.log.entries.map((e) => `<p>${e.request.headers.length}</p>`).join('')); }",
      'export function p(job, res) { res.send(`<p>${job.data.request.params.length}</p>`); }',
      'export function onError(error, res) { res.send(`<p>${error.request.headers.length}</p>`); }',
      'app.use((err, req, res, next) => { res.send(`<p>${err.request.params.length}</p>`); });',
      "export function h(res) { bus.on('done', (evt) => { res.send(`<p>${evt.request.params.length}</p>`); }); }",
      // A name like the request's for something else.
      "export async function h(req, res, ctx, rows, db) { const pending = await db.accessRequests.findMany(); res.send(pending.map((request) => `<li>${(request.body ?? '').length} characters</li>`).join('')); }",
      "export async function h(req, res, ctx, rows, db) { const pending = await db.accessRequests.findMany(); res.send(pending.map((request) => { const { body } = request; return `<li>${body.length}</li>`; }).join('')); }",
      "export async function h(req, res, ctx, rows, db) { let o = ''; for (const request of await db.accessRequests.findMany()) { const { params } = request; o += `<li>${params.length}</li>`; } res.send(o); }",
      'export function h(q, res) { const request = buildRequest(q); const { params } = request; res.send(`<p>${params.length}</p>`); }',
      "export async function h(q, res) { const request = { params: await db.all(), body: '' }; const { params } = request; res.send(`<p>${params.length}</p>`); }",
      'export async function h(q, res) { const ctx = createContext(); const { params } = ctx; res.send(`<p>${params.length}</p>`); }',
      "export function h(q, res) { const req = https.request(OPTS); req.on('response', (up) => { let raw = ''; up.on('data', (c) => { raw += c; }); up.on('end', () => { res.send(`<p>${JSON.parse(raw).items.length} items</p>`); }); }); }",
      // The names and values of headers and of listed cookies are strings.
      "import request from 'request'; export function h(q, res) { let s = ''; const req = request(URL); req.on('data', (c) => { s += c; }); req.on('end', () => { res.send(`<p>${JSON.parse(s).items.length}</p>`); }); }",
      'export async function h(req, res, ctx, rows, db) { const { headers } = req; const h1 = Object.fromEntries(headers); res.send(`<p>${h1.cookie.length}</p>`); }',
      "export async function POST(request) { const h = Object.fromEntries(request.headers.entries()); return new Response(`<p>${h.cookie.length}</p>`, { headers: { 'content-type': 'text/html' } }); }",
      "export async function h(request, res) { let out = ''; for (const [k, v] of request.headers) out += `<li>${k.length}:${v.length}</li>`; res.send(out); }",
      "export async function h(request, res) { let out = ''; request.headers.forEach((v, k) => { out += `<li>${v.length}</li>`; }); res.send(out); }",
      "export async function h(request, res) { res.send([...request.headers].map(([k, v]) => `<li>${v.length}</li>`).join('')); }",
      "export async function h(req, res, ctx, rows, db) { res.send(Object.entries(req.headers).map(([k, v]) => `<li>${v.length}</li>`).join('')); }",
      "export async function h(request, res) { let out = ''; for (const [n, c] of request.cookies) out += `<li>${c.value.length}</li>`; res.send(out); }",
      "export async function h(req, res, ctx, rows, db) { const { headers } = req; res.send(`<p>${headers['user-agent'].length}</p>`); }",
    ].map(ts),
  ],
  invalid: [
    ...THIS_PARAMETER.flatMap((parts) => [bad(memberForm(parts)), bad(patternForm(parts))]),
    ...(
      [
        // A check that runs code of the file, or a getter, before the read.
      ['w', 'const b = await req.json(); const set = () => { b.a = b.c; return true; }; const w = Array.isArray(b.a) && set() ? b.a : [];'],
      ['w', 'const b = await req.json(); const swap = () => { b.a = b.c; return true; }; const w = Array.isArray(b.a) && swap`${b}` ? b.a : [];'],
      ['w', 'const b = await req.json(); const w = Array.isArray(b.a) && new Swap(b) ? b.a : [];'],
        // A test that lets something else through as well.
        ['tags[0]', "const { tags: all } = await req.json(); const tags = all.filter((t) => typeof t === 'string' || t.ok);"],
        ['tags[0].name', "const { tags: all } = await req.json(); const tags = all.filter((t) => Array.isArray(t));"],
        ['tags[0]', 'const { tags: all } = await req.json(); const tags = all.filter(async (t) => Array.isArray(t));'],
        ['tags[0]', "const { tags: all } = await req.json(); const tags = all.filter((t) => { t = ''; return typeof t === 'string'; });"],
        // A callback that hands on what it is given.
        ['await req.json().then(null, () => [])'],
        ['await req.json().then(structuredClone)'],
        ['(await req.json().then((b) => b)).items'],
        // The request under its usual names, taken from a context.
        ['body.items', 'const { req: request } = ctx; const { body } = request;'],
        ['body.items', 'const request = ctx.request; const { body } = request;'],
        ['body.items', 'const request = getRequest(); const { body } = request;'],
        ['body.items', 'let request; request = ctx.req.raw; const { body } = request;'],
        // The count of the headers themselves, and a cookie that may be parsed.
        ['headers', 'const { headers } = req;'],
        ['cookies.cart', 'const { cookies } = req;'],
      ] satisfies Count[]
    ).flatMap((parts) => [bad(memberForm(parts)), bad(patternForm(parts))]),
    bad(patternForm(['w', 'class K { get a() { return req.body[next()]; } } const b = new K(); const w = Array.isArray(b.a) ? b.a : [];'])),
    bad('export function row(entry, res) { res.send(`<p>${entry.request.headers.length} headers</p>`); }'),
    bad("app.on('GET', '/', (c) => { return new Response(`<p>${c.req.raw.body.items.length}</p>`, { headers: { 'content-type': 'text/html' } }); });"),
  ],
});
