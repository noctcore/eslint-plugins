import { ruleTester } from '@noctcore/eslint-test-utils';

import { noUserControlledFetchUrlRule } from '../../src/rules/no-user-controlled-fetch-url';
import { noUserControlledRedirectRule } from '../../src/rules/no-user-controlled-redirect';

/*
 * What the default level of the two URL rules sees, next to `strict`. In each sample `U` stands for the sink call
 * around the value. A flow the default does not follow is quiet there and reported by `strict`.
 */

const TS = 'server.ts';
const fetchUrl = { messageId: 'userControlledFetchUrl' } as const;
const option = { messageId: 'userControlledRequestOption' } as const;
const redirectUrl = { messageId: 'userControlledRedirect' } as const;
const strict = [{ strict: true }] as const;

/** A handler with `names` variables, each given `values` values and then the next variable behind them. */
const nested = (names: number, values: number): string =>
  `app.get("/", (req, res) => { let u${names} = "." + req.query.t; ${Array.from({ length: names }, (_, n) => names - 1 - n)
    .map((n) => `let u${n} = f(); ${`u${n} = f(); `.repeat(values - 1)}u${n} += u${n + 1};`)
    .join(' ')} U(u0); });`;

/** Request data in the host part, seen in the function that reads it or one call away: both levels report. */
const REPORTED: readonly string[] = [
  'app.get("/", (req, res) => { U(req.query.u); });',
  'app.get("/", (request, res) => { U(request.body.u); });',
  'app.get("/", (incoming, res) => { U(incoming.query.u); });',
  'http.createServer(async (incoming, res) => { U(incoming.headers["x-target"]); });',
  'app.post("/", (req, res) => { const { u } = req.body; U(u); });',
  'app.post("/", (req, res) => { const { query } = req; U(query.u); });',
  'app.post("/", ({ body }, res) => { U(body.u); });',
  'app.post("/", (req, res) => { let { body } = req; U(body.u); });',
  'app.post("/", (req, res) => { let { query, body } = req; body = validate(body); U(body.u); });',
  'app.post("/", (req, res) => { var { query } = req; U(query.u); });',
  'app.post("/", (req, res) => { let r = req; U(r.query.u); });',
  'app.post("/", (req, res) => { const { body = {} } = req; U(body.u); });',
  'app.post("/", (req, res) => { const { query: { next = "/" } } = req; U(next); });',
  'app.post("/", (req, res) => { let query; ({ query } = req); U(query.u); });',
  'app.post("/", (req, res) => { const { params, ...rest } = req; U(rest.query.u); });',
  'router.post("/", async (ctx) => { const { body = {} } = ctx.request; U(body.u); });',
  'app.get("/", (req, res) => { [req].forEach((request) => { U(request.query.u); }); });',
  'http.createServer(async (req, res) => { let raw = ""; for await (const chunk of req) raw += chunk; U(JSON.parse(raw).u); });',
  'http.createServer(async (req, res) => { const body = await readBody(req); U(body.u); });',
  'app.use(({ hostname, url }, res) => { U(`https://${hostname}${url}`); });',
  'app.get("*", ({ originalUrl }, res) => { U(originalUrl.slice(1)); });',
  'app.post("/", ({ rawBody }, res) => { U(JSON.parse(rawBody).u); });',
  'router.get("/", async ({ header }) => { U(header["x-u"]); });',
  'function show({ originalUrl = "/" }, res) { U(originalUrl); } app.get("/", show);',
  'export const handler = async ({ queryStringParameters }) => { U(queryStringParameters.u); };',
  'export const handler = async ({ queryStringParameters: { u } }) => { U(u); };',
  'exports.handler = async ({ pathParameters }) => { U(pathParameters.u); };',
  'export async function handler({ multiValueQueryStringParameters }) { U(multiValueQueryStringParameters.u[0]); }',
  'export async function GET({ nextUrl }: NextRequest) { U(nextUrl.searchParams.get("u")); }',
  'export async function GET({ nextUrl: { searchParams } }: NextRequest) { U(searchParams.get("u")); }',
  'http.createServer((req, res) => { const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", async () => { const { u } = JSON.parse(Buffer.concat(parts).toString()); U(u); }); });',
  'function readAll(req) { return new Promise((resolve, reject) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => resolve(b)); }); } http.createServer(async (req, res) => { U(JSON.parse(await readAll(req)).u); });',
  'router.post("/", async (ctx) => { U(ctx.request.body.u); });',
  'router.post("/", async (ctx) => { U(ctx.query.u); });',
  'router.post("/", async (state) => { U(state.request.body.u); });',
  'app.get("/", (c) => { U(c.req.query("u")); });',
  'http.createServer(({ url, headers }, res) => { U(url.slice(1)); });',
  'server.on("request", (incoming, res) => { U(incoming.headers["x-u"]); });',
  'app.post("/", async (c) => { const body = await c.req.json(); U(body.u); });',
  'class C { async login({ request, response }) { const { u } = request.all(); U(u); } }',
  'export async function load({ url }) { U(url.searchParams.get("u")); }',
  'export async function load({ params }) { U(params.u); }',
  'export async function POST({ request }) { const form = await request.formData(); U(form.get("u")); }',
  'export const actions = { default: async ({ url, cookies }) => { U(url.searchParams.get("u")); } };',
  'export const actions = { login: async ({ cookies, url }) => { U(url.searchParams.get("redirectTo")); } };',
  'export const actions: Actions = { async login({ url }) { U(url.searchParams.get("redirectTo")); } };',
  'export const actions = { login: (async ({ url }) => { U(url.searchParams.get("u")); }) as Action } satisfies Actions;',
  'export const load = (async ({ url }) => { U(url.searchParams.get("u")); }) satisfies PageServerLoad;',
  'export const HEAD = async ({ url }) => { U(url.searchParams.get("u")); };',
  'export default defineEventHandler((event) => { U(getQuery(event).u); });',
  'export default defineEventHandler((event) => { U(event.node.req.headers["x-u"]); });',
  'export default defineEventHandler(({ context }) => { U(context.params.u); });',
  'export default defineEventHandler(({ node: { req } }) => { U(req.headers["x-u"]); });',
  'export default defineEventHandler(async (event) => { const u = await readBody(event); U(u); });',
  'export default defineEventHandler(async (event) => { const u = await readRawBody(event); U(u); });',
  'export default defineEventHandler(async (event) => { const f = await readFormData(event); U(f.get("u")); });',
  'export default defineEventHandler(async (event) => { const parts = await readMultipartFormData(event); U(parts[0].data.toString()); });',
  'export const handler = async (event) => { U(event.queryStringParameters.u); };',
  'export default async function Page({ searchParams }) { U((await searchParams).u); }',
  'class C { @Post() run(@Body() dto: Dto) { U(dto.u); } }',
  'class C { @Post() run(@Query() dto: Dto) { U(dto.u); } }',
  'class C { @Post() run(@Param() dto: Dto) { U(dto.u); } }',
  'class C { @Post() run(@Headers() dto: Dto) { U(dto.u); } }',
  'class C { @Post() run(@Cookies() dto: Dto) { U(dto.u); } }',
  'class C { @Get() run(@Query("u") u: string) { U(u); } }',
  'class C { @Get() run(@Req() req: Request) { U(req.query.u); } }',
  'import { Body as Payload } from "@nestjs/common"; class C { @Post() run(@Payload() dto: Dto) { U(dto.u); } }',
  'import * as nest from "@nestjs/common"; class C { @Post() run(@nest.Body() dto: Dto) { U(dto.u); } }',
  'function send(target) { U(target); } app.get("/", (req, res) => send(req.query.u));',
  'const pick = (req) => req.query.u; app.get("/", (req, res) => { U(pick(req)); });',
  'function pick(from) { return from.query.u; } app.get("/", (req, res) => { U(pick(req)); });',
  'class S { run(dto: Dto) { U(dto.u); } } class C { constructor(private readonly s: S) {} @Post() go(@Body() dto: Dto) { this.s.run(dto); } }',
  // A parameter with a default value, and a method called on `this` or on a name declared with the class as its type.
  'function send(target = "/") { U(target); } app.get("/", (req, res) => send(req.query.u));',
  'class C { @Get() go(@Query("u") u: string) { this.send(u); } private send(u: string = "/") { U(u); } }',
  'class S { run(u) { U(u); } } const s: S = new S(); app.get("/", (req, res) => s.run(req.query.u));',
  'function send(a: string): void; function send(a: any) { U(a); } app.get("/", (req, res) => send(req.query.u));',
  'function send(o) { U(o.target); } app.post("/", (req, res) => { send(req.body.u ? { target: req.body.u } : {}); });',
  'function pick(from) { return from.query.u; } const lib = { read: pick }; app.get("/", (req, res) => { U(lib.read(req)); });',
  'class C { pick(req) { return req.query.u; } run(req) { const u = this.pick(req); U(u); } }',
  'class C { #pick(req) { return req.query.u; } run(req) { U(this.#pick(req)); } }',
  'class P { read(from) { return from.query.u; } } class C { constructor(private readonly p: P) {} run(req) { U(this.p.read(req)); } }',
  'app.get("/", (req, res) => { const u = new URL(process.env.API_URL); u.host = req.query.h; U(`${u.origin}/x`); });',
  'app.get("/", (req, res) => { const u = new URL(process.env.API_URL); u.hostname = req.query.h; U(`https://${u.host}/x`); });',
  'app.get("/", (req, res) => { const u = new URL(process.env.API_URL); u.host = req.query.h; const { href } = u; U(href); });',
  'app.get("/", (req, res) => { U(`https://${req.query.host}/x`); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { U(`${BASE}${req.query.path}`); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { U(new URL(req.query.u, BASE)); });',
  'app.get("/", (req, res) => { let target = "https://a.example"; if (req.query.u) target = req.query.u; U(target); });',
  'import { urls } from "./config"; app.post("/", (req, res) => { urls.push(req.body.u); }); export const get = () => { U(urls[0]); };',
  'app.get("/", (req, res) => { const u = new URL("/x", process.env.API_URL); u.hostname = `${req.query.region}.example.com`; U(u); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL(BASE); u.host = req.query.h; U(u.toString()); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); u.href = req.query.h; U(u.href); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); u.port = req.query.p; U(u); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE) as URL; u.host = req.query.h; U(u); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); for (const k in req.query) u[k] = req.query[k]; U(u); });',
  'app.get("/", (req, res) => { U(`${process.env.SCHEME}:/${req.query.h}/x`); });',
  // The default does not tell the parts of a list or an object apart, nor what a helper makes of the whole request.
  'app.get("/", (req, res) => { U(cleanUrl(req)); });',
  'function send(list) { for (const { url, id } of list) U(url); } app.get("/", (req, res) => send([{ id: req.query.id, url: targetOf(1) }]));',
  'app.get("/", (req, res) => { const o = load(); o.port = req.query.p; U(`https://${o.host}/x`); });',
  // The host of a URL on a configured base, written later.
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); u.hostname = `${req.query.r}.a.example`; U(u); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL(BASE); u.host = req.query.h; U(u.href); });',
  // A choice is judged where it stands: after text that leaves the host open, its own text closes nothing.
  'app.get("/", (req, res) => { U(`https://api.example.com${req.query.p ? "@" + req.query.p : ""}`); });',
  'app.get("/", (req, res) => { U(`https://${req.query.t ? `t-${req.query.t}` : "www"}.example.com/x`); });',
  'app.get("/", (req, res) => { U("http://localhost" + (req.query.port ? ":" + req.query.port : "") + "/x"); });',
  'app.get("/", (req, res) => { U(`https://${process.env.H || `t-${req.query.t}`}/x`); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { U(`${BASE}${req.query.p ? "." + req.query.p : ""}/x`); });',
  'app.get("/", (req, res) => { U(`${process.env.SCHEME}://${req.query.t ? (req.query.e ? `e-${req.query.t}` : "a") : "www"}.example.com/x`); });',
  // `lang` may be empty, so what follows can start with the second slash.
  'app.get("/", (req, res) => { U(`/${lang}${req.query.next || ""}`); });',
  'app.get("/", (req, res) => { U(`/${lang}${req.query.next ? req.query.next : ""}`); });',
  'app.get("/", (req, res) => { let u = `/${lang}`; u += req.query.next; U(u); });',
  // What `+=` appends stands after each value the variable is assigned.
  'app.get("/", async (req, res) => { const device = await db.find(1); let url = `http://${device.ip}`; if (req.query.port) { url += `:${req.query.port}`; } U(`${url}/status`); });',
  'app.get("/", (req, res) => { let url = pickBase(); url += "." + req.query.tenant; U(url); });',
  'app.get("/", (req, res) => { let u = pickBase(); u += "@" + req.query.port; U(u); });',
  'const API = process.env.API || "https://a.example"; app.get("/", (req, res) => { let url = API; url += "@" + req.query.p; U(url); });',
  'app.get("/", (req, res) => { let url = scheme(); url += "://" + req.query.host + "/x"; U(url); });',
  'app.get("/", (req, res) => { let url = "https://"; url += sub(); url += "." + req.query.d; U(url); });',
  'app.get("/", (req, res) => { let u = ""; u += "/" + req.query.p; U(u); });',
  'app.get("/", (req, res) => { let url = "http://10.0.0.1"; url += ":" + req.query.port; U(url); });',
  // What another `+=` has closed before is not taken into account.
  'app.get("/", (req, res) => { let u = base(); u += "/search?a=1"; u += "&page=" + req.query.p; U(u); });',
  // A field of a first parameter that is taken apart, in any function.
  'export function widget({ params }) { U(params.endpoint); }',
  'const c = [{ renderCell: ({ params }) => { U(params.row.url); } }];',
  'export function build({ query, base }) { U(query.url); }',
  // An argument may land in the middle of the host, so text before the request data closes nothing by itself.
  'function call(host) { return U(`https://${host}/x`); } app.get("/", (req, res) => call(`t-${req.query.t}.example.com`));',
  'function call(p) { return U(`https://api.example.com${p}`); } app.get("/", (req, res) => call(`@${req.query.t}`));',
  'class S { get(host: string) { return U(`https://${host}/x`); } } class C { constructor(private s: S) {} @Get() x(@Query("r") r: string) { return this.s.get(`eu-${r}.example.com`); } }',
  // A parameter taken apart.
  'function send({ url }) { return U(url); } app.post("/", (req, res) => send(req.body));',
  'function send({ to: { url = "/" } = {} }) { return U(url); } app.post("/", (req, res) => send(req.body));',
  'class C { @Post() go(@Body() dto: Dto) { return this.send(dto); } private send({ url }: Dto) { return U(url); } }',
  'class C { constructor(private s: S) {} @Post() go(@Body() dto: Dto) { return this.s.send(dto); } } class S { async send({ url, id }: Dto) { return U(url); } }',
  'function send(...urls) { U(urls[0]); } app.post("/", (req, res) => { send(req.body.u); });',
  'function send(...parts) { U(parts.join("")); } app.get("/", (req, res) => send("https://", req.query.host, "/x"));',
  'function send(id, ...urls) { for (const u of urls) U(u); } app.get("/", (req, res) => send(1, "https://a.example/x", req.query.b));',
  // A function expression with a name of its own is called by the name it is stored under.
  'const send = async function post(url) { return U(url); }; app.get("/", async (req, res) => { res.json(await send(req.query.u)); });',
  'const call = function call(host) { return U(`https://${host}/x`); }; app.get("/", (req, res) => call(req.query.h));',
  'const send = function post(u, n) { U(u); if (n > 0) post(req.query.u, n - 1); };',
  'export const actions = { login: async function login({ url }) { U(url.searchParams.get("u")); } };',
  // Many values of names that are appended to each other: the whole URL is taken.
  nested(8, 4),
  nested(3, 50),
];

/** Request data that takes a way the default does not follow: another call, a returned value, a field, a listener, an options object. */
const NOT_FOLLOWED: readonly string[] = [
  'function send(o) { U(o.req.query.u); } app.get("/", (req, res) => send({ req }));',
  'router.route("/x").get(({ hostname }, res) => { U(`https://${hostname}/x`); });',
  'fastify.route({ method: "GET", url: "/x", handler: async ({ hostname }, reply) => { U(`https://${hostname}/x`); } });',
  'app.get("/", async ({ req: { query } }) => { U(query("u")); });',
  'http.createServer((req, res) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { U(JSON.parse(b).u); }); });',
  'http.createServer((incoming, res) => { let b = ""; function add(c) { b += c; } incoming.once("data", add); incoming.on("end", () => { U(b); }); });',
  'http.createServer((req, res) => { let b = ""; req.setEncoding("utf8").on("data", (c) => { b += c; }); req.on("end", () => { U(b); }); });',
  'router.route("/x").get(async (r, res) => { U(r.query.u); });',
  'router.route("/x").get(list).post((r, res) => { U(r.body.u); });',
  'fastify.route({ method: "GET", url: "/x", handler: async (r, reply) => { U(r.query.u); } });',
  'export default defineEventHandler((event) => { U(event.context.params.u); });',
  'export default defineEventHandler((event) => { const { u } = event.context.params; U(u); });',
  'export default defineEventHandler(async (e) => { U(getQuery(e).u); });',
  'router.get("/", async (ctx) => { U(ctx.URL.searchParams.get("u")); });',
  'router.get("/", async (ctx) => { U(`${ctx.origin}/x`); });',
  'function send({ target }) { U(target); } app.get("/", (req, res) => send({ target: req.query.u }));',
  'const send = (opts) => { U(opts.target); }; app.get("/", (req, res) => send({ id: 1, target: req.query.u }));',
  'class C { set(req) { this.target = req.query.u; } run() { U(this.target); } }',
  'class C { static base = ""; static run() { U(`${C.base}/x`); } } app.post("/", (req, res) => { C.base = req.body.u; });',
  'class C { hooks = []; add(req) { this.hooks.push(req.body.u); } run() { this.hooks.forEach((h) => { U(h); }); } }',
  'class C { hooks = []; add(req) { this.hooks.push({ link: req.body.u }); } run() { for (const { link } of this.hooks) U(link); } }',
  'function outer(options) { inner(options); } function inner(options) { U(options.endpoint); } app.get("/", (req, res) => outer({ endpoint: req.query.u }));',
  'class S { run(job) { this.send(job); } send(job) { U(job.link); } } app.get("/", (req, res) => new S().run({ link: req.query.u }));',
  'function send(options) { const o = { ...DEFAULTS, ...options }; U(o.target); } app.get("/", (req, res) => send({ target: req.query.u }));',
  'function send(options) { const o = Object.assign({}, DEFAULTS, options); U(o.target); } app.get("/", (req, res) => send({ target: req.query.u }));',
  'function send(o) { U(o.target); } app.post("/", (req, res) => { const options = {}; options.target = req.body.u; send(options); });',
  'function send(o) { U(o.a.b.c.d.e); } app.post("/", (req, res) => { send({ a: { b: { c: { d: { e: req.body.u } } } } }); });',
  'function send(o) { U(urlFor(o)); } app.get("/", (req, res) => send({ target: req.query.u }));',
  'function visit(n) { U(n.u); visit(n.a0); visit(n.a1); visit(n.a2); visit(n.a3); visit(n.a4); visit(n.a5); visit(n.a6); visit(n.a7); visit(n.a8); visit(n.a9); visit(n.a10); visit(n.a11); visit(n.a12); visit(n.a13); visit(n.a14); visit(n.a15); visit(n.a16); visit(n.a17); visit(n.a18); visit(n.a19); } app.post("/", (req, res) => { visit({ a1: { a2: { a3: { a4: { u: req.body.u } } } } }); });',
  'exports.go = (u) => { U(u); }; exports.h = (req, res) => exports.go(req.query.u);',
  'module.exports.go = function (u) { U(u); }; module.exports.h = (req, res) => module.exports.go(req.query.u);',
  'let send; send = function (u) { U(u); }; app.get("/", (req, res) => send(req.query.u));',
  'const lib = { go }; function go(u) { U(u); } app.get("/", (req, res) => lib.go(req.query.u));',
  'function go(u) { U(u); } const run = go; app.get("/", (req, res) => run(req.query.u));',
  'const ping = (u) => { U(u); }; app.post("/", (req, res) => { req.body.urls.forEach(ping); });',
  'function ping({ u }) { U(u); } app.post("/", (req, res) => req.json().then(ping));',
  'app.post("/", async (req, res) => { await Promise.all(req.body.urls.map((u) => U(u))); });',
  'app.post("/", (req, res) => { req.body.urls.forEach((u) => { U(u); }); });',
  'app.post("/", (req, res) => { req.json().then((b) => U(b.u)); });',
  'const svc = { run(u) { U(u); } }; app.get("/", (req, res) => svc.run(req.query.u));',
  'const svc = { run: (u) => { U(u); } }; app.get("/", (req, res) => svc.run(req.query.u));',
  'class S { run(u) { U(u); } } app.get("/", (req, res) => new S().run(req.query.u));',
  'class S { static run(u) { U(u); } } app.get("/", (req, res) => S.run(req.query.u));',
  // The method called on `this` stands in another class.
  'class B { send(u) { U(u); } } class C extends B { @Get() go(@Query("u") u: string) { this.send(u); } }',
  'class S { run(u) { U(u); } } const s = new S(); app.get("/", (req, res) => s.run(req.query.u));',
  'class C { s = new S(); go(req) { this.s.run(req.query.u); } } class S { run(u) { U(u); } }',
  'const actions = { open({ url }) { U(url); } };',
  'app.get(PATH, (r, res) => { U(r.query.u); });',
  'app.get(["/a", "/b"], (r, res) => { U(r.query.u); });',
  'app.get("/a", asyncHandler(async (r, res) => { U(r.query.u); }));',
  // Written more often than the rule follows.
  `app.get("/", (req, res) => { let u = "/"; ${'u += req.query.u; '.repeat(101)} U(u); });`,
  'const api = { set(req) { this.u = req.query.u; }, run() { U(this.u); } };',
  // A host written later, on a URL whose base is neither configured nor a literal.
  'app.get("/", (req, res) => { const u = new URL("/x", base()); u.hostname = req.query.h; U(u); });',
  'const API = process.env.API || "https://a.example"; app.get("/", (req, res) => { const u = new URL("/x", API); u.hostname = `${req.query.region}.a.example`; U(u); });',
  'app.get("/", (req, res) => { const u = new URL("/x", base()); u.host += req.query.h; U(u); });',
  'app.get("/", (req, res) => { const u = other.clone(); u.hostname = req.query.h; U(u.href); });',
  'import { A, B } from "./config"; app.get("/", (req, res) => { const u = live ? new URL(A) : new URL(B); u.host = req.query.h; U(u); });',
];

/** Fields and settings this file fills outside a constructor: no configuration. */
const REFILLED: readonly string[] = [
  'class C { set(req) { this.base = req.query.u; } run() { U(`${this.base}/x`); } }',
  'class C { set(req) { this["base"] = req.query.u; } run() { U(`${this.base}/x`); } }',
  'class C { #base; set(req) { this.#base = req.query.u; } run() { U(`${this.#base}/x`); } }',
  'class C { opts = {}; set(req) { this.opts.base = req.query.u; } run() { U(`${this.opts.base}/x`); } }',
  'class C { opts = {}; set(req) { this.opts.base = req.query.u; } run() { const { base } = this.opts; U(`${base}/x`); } }',
  'class C { set(req) { this.opts = { base: req.query.u }; } run() { U(`${this.opts.base}/x`); } }',
  'class C { set(req) { const self = this; self.base = req.query.u; } run() { U(`${this.base}/x`); } }',
  'class C { set(req) { Object.assign(this, req.body); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(o) { Object?.assign(this, o); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(o) { Object["assign"](this, o); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(o) { globalThis.Object.assign(this, o); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(o) { (Object as any).assign(this, o); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(o) { Object\n.assign(this, o); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(o) { _.assign(this, o); } run() { U(`${this.base}/x`); } }',
  'class C { base = ""; set(k, v) { Reflect["set"](this, k, v); } run() { U(`${this.base}/x`); } }',
  // A write under an unknown name, or to a host field, anywhere in the file.
  'class C { base = "https://a.example"; run(extra) { const headers = {}; for (const k in extra) headers[k] = extra[k]; U(`${this.base}/x`); } }',
  'class C { base = "https://a.example"; run(a) { a.href = other(); U(`${this.base}/x`); } }',
  'class C { opts = {}; set(req) { Object.assign(this.opts, { base: req.query.u }); } run() { U(`${this.opts.base}/x`); } }',
  'class C { set(req) { ({ u: this.base } = req.query); } run() { U(`${this.base}/x`); } }',
  'class C { set(req) { [this.base, this.id] = req.body.pair; } run() { U(`${this.base}/x`); } }',
  'class C { run() { U(this.context.req.query.u); } }',
  'class C { get target() { return this.req.query.u; } run() { U(this.target); } }',
  // React fills `state` through `setState`.
  'class A extends React.Component { state = { next: "" }; onChange = (e) => { this.setState({ next: e.target.value }); }; go = () => { U(this.state.next); }; }',
  'class A extends React.Component { constructor(props) { super(props); this.state = { next: "" }; } go() { U(`${this.state.next}/x`); } }',
  'class S { run() { U(`${this.base}/x`); } } const api = new S(); app.get("/", (req, res) => { api.base = req.query.u; });',
  'class S { configure(o) { this.o = o; } run() { U(`${this.o.endpoint}/x`); } } const s = new S(); app.post("/", (req, res) => { s.configure({ endpoint: req.body.u }); });',
  'class C { urls = []; add(req) { this.urls.push(req.body.u); } run() { U(this.urls[0]); } }',
  'class C { urls = []; add(req) { this.urls.unshift(req.body.u); } run() { U(`${this.urls[0]}/x`); } }',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); Object.assign(u, { host: req.query.h }); U(u); });',
  'class C { base = "https://a.example"; run(req) { const u = new URL("/x", this.base); u.host = req.body.host; U(u); } }',
  'import { BASE } from "./config"; app.get("/", (req, res) => { let u: URL; u = new URL("/x", BASE); u.host = req.query.h; U(u); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); ({ h: u.host } = req.query); U(u); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); (u as any).host = req.query.h; U(u); });',
  'class C { u = new URL(process.env.API_URL); go(req) { this.u.hostname = req.query.h; U(this.u.href); } }',
  'class C { u = new URL(process.env.API_URL); go(req) { this.u.host = req.query.h; U(`${this.u.origin}/x`); } }',
  'class C { u = new URL(process.env.API_URL); go(req) { this.u.port = req.query.p; U(this.u.toString()); } }',
  'class B { m() { return this; } url(u) { this.u = u; return this; } send() { U(this.u); } } app.post("/", (req, res) => new B().m().url(req.body.u).send());',
  'app.post("/", (req, res) => { process.env.API_URL = req.body.u; U(process.env.API_URL); });',
  'app.post("/", (req, res) => { process.env.API_URL = req.body.u; }); export const get = () => { U(`${process.env.API_URL}/x`); };',
  'import config from "./config"; app.post("/", (req, res) => { config.api.base = req.body.u; }); export const get = () => { U(`${config.api.base}/x`); };',
  'import { BASE } from "./config"; const u = new URL("/x", BASE); u.port = "8080"; u.host = process.env.HOST; u.protocol = secure ? "wss:" : "ws:"; U(u.toString());',
  'class C { add(req) { this.queue.push(req.body); } run() { U(`${this.queue.base}/x`); } }',
  'class C { base = ""; mk?: () => string; init() { this.base = this.mk(); } load(id) { U(`${this.base}/x`); } }',
];

/** Nothing in the file says where the value comes from. */
const UNKNOWN: readonly string[] = [
  'export function get(url) { return U(url); }',
  'export function get(id) { return U(buildUrl(id)); }',
  'export async function send(id) { const row = await load(id); U(row.url); }',
  'export const get = (id) => { const { API_URL } = process.env; U(`${API_URL}/x`); };',
  'export function get(appUrl) { return U(`${appUrl}/x`); }',
  // A fallback, and a name that may hold the request.
  'const API = process.env.API_URL || "https://a.example"; export const get = () => U(`${API}/x`);',
  'import { A } from "./config"; const API = process.env.API_URL ?? A; export const get = () => U(`${API}/x`);',
  'import { A, B } from "./config"; export const get = (c) => U(`${c ? A : B}/x`);',
  'import { context } from "./config"; export const get = () => U(`${context.base}/x`);',
  'import * as cfg from "./config"; export const get = () => U(`${cfg.event.base}/x`);',
  'export function get({ url }) { return U(url); }',
  // Request data that `+=` appends after a value that closes the host, or behind text that does.
  'app.get("/", (req, res) => { let u = base(); u += "/a/" + req.query.p; U(u); });',
  'app.get("/", (req, res) => { let u = base(); u += "?p=" + req.query.p; U(u); });',
  'app.get("/", (req, res) => { let u = `${base()}/search?`; u += "page=" + req.query.p; U(u); });',
  'app.get("/", (req, res) => { let u = `${base()}/items/`; u += req.query.p; U(u); });',
  'app.get("/", (req, res) => { let u = "https://a.example/search?"; u += "page=" + req.query.p; U(u); });',
  // Request data behind a choice of fixed hosts, also when the URL has a name.
  'app.get("/", (req, res) => { const url = `${process.env.API_URL || "http://localhost:3000"}/items/${req.params.id}`; U(url); });',
  'app.get("/", (req, res) => { const url = new URL(`/items/${req.params.id}`, process.env.API_URL || "http://localhost:3000"); U(url); });',
  'app.get("/", (req, res) => { const url = `${secure ? "https" : "http"}://a.example/items/${req.params.id}`; U(url); });',
  'app.get("/", (req, res) => { const url = `http://localhost:${process.env.PORT || 3000}/items/${req.params.id}`; U(url); });',
  // Request data after a choice, or in an argument, that closes the host.
  'app.get("/", (req, res) => { U(`${baseUrl()}${req.query.p ? "/items/" + req.query.p : ""}`); });',
  'app.get("/", (req, res) => { U(`${baseUrl()}/${req.query.p ? `items-${req.query.p}` : ""}`); });',
  'app.get("/", (req, res) => { U(`/${req.query.p ? `items-${req.query.p}` : ""}`); });',
  'app.get("/", (req, res) => { U((req.query.p ? `/items/${req.query.p}` : "/") + suffix()); });',
  'function send(u) { U(u); } app.get("/", (req, res) => send(`/items/${req.query.p}`));',
  'function send(u) { U(u); } app.get("/", (req, res) => send(`https://a.example/${req.query.p}`));',
  'function send({ id, url }) { U(url); } app.get("/", (req, res) => send({ id: req.query.id, url: targetOf(1) }));',
  'function send(url) { U(url + suffix()); } send("https://a.example/");',
  'const send = (opts) => { U(opts.target); }; app.get("/", (req, res) => send({ id: req.query.id, target: targetOf(1) }));',
  'function outer(o) { inner(o); } function inner(o) { U(o.target); } app.get("/", (req, res) => outer({ id: req.query.id, target: targetOf(1) }));',
  'function send(o) { const all = { ...DEFAULTS, ...o }; U(all.target); } app.get("/", (req, res) => send({ id: req.query.id, target: targetOf(1) }));',
  'function send(o) { const all = Object.assign({}, DEFAULTS, o); U(all.target); } app.get("/", (req, res) => send({ id: req.query.id, target: targetOf(1) }));',
  'function send(o) { const all = { ...o, target: targetOf(1) }; U(all.target); } app.get("/", (req, res) => send({ target: req.query.id }));',
  'function outer(o) { inner(o); } function inner({ link }) { U(link); } app.get("/", (req, res) => outer({ link: `https://a.example/${req.query.id}` }));',
  'https.get("https://a.example/x", (res) => { U(res.headers.location); });',
  'https.get(`https://a.example/${id}`, (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { U(JSON.parse(b).next); }); });',
  'const clients = load(); clients.map((c) => { U(c.url); });',
  'events.forEach((event) => { U(event.url); });',
  'import { BASE } from "./config"; export function get(host) { const u = new URL("/x", BASE); u.host = host; U(u); }',
  'router.get("/", async ({ state }) => { U(state.next); });',
  'export default defineEventHandler((event) => { U(event.context.site.url); });',
  'class B { api() { return queue; } run(u) { U(u); } } app.get("/", (req, res) => new B().api().run(req.query.u));',
  'class S { run(u) { U(u); } } app.get("/", (req, res) => { queue.run(req.query.u); });',
  'app.get("/", (req, res) => { file.on("data", (line) => { U(line); }); });',
  'class A { set(req) { this.u = req.query.u; } } class B { u = next(); run() { U(String(this.u)); } }',
  'const api = { opts: next(), set(req) { this.opts.id = req.query.id; }, run() { U(this.opts.url); } };',
  'const api = { url: next(), load() { U(this.url); } };',
  'function Client(base) { this.base = base; } Client.prototype.get = function (p) { U(this.base + p); };',
  'export default { methods: { load() { U(`${this.baseUrl}/items`); } } };',
  'module.exports = { get() { U(this.url); } };',
  'function get() { U(this.url); }',
  '$.fn.load2 = function () { const u = this.url; U(u); };',
  'U(this.url);',
  'class C { base = "https://a.example"; run() { each(function () { U(this.base); }); } }',
  'class C { getUrl; load(id) { U(this.getUrl(id)); } }',
  'class C { private resolve: (id: string) => string; load(id) { U(this.resolve(id)); } }',
  'class C { #getUrl; load(id) { U(this.#getUrl(id)); } }',
  'class C { declare url: (id) => string; load(id) { U(this.url(id)); } }',
  'class C { static url; static load(id) { U(this.url(id)); } }',
  'class C { getUrl; load(id) { U(`${this.getUrl(id)}/x`); } }',
  // `this` outside a class, in a class without a constructor, and a field without a value.
  'export function get() { U(`${this.base}/x`); }',
  'U(this.base);',
  'const api = { base: "/x", get() { U(this.base); } };',
  'class C { get() { U(`${this.base}/x`); } }',
  'class C { base; get() { U(`${this.base}/x`); } }',
  'class C { base = ""; get() { function run() { U(this.base); } run(); } }',
];

/** Fixed outside a request. */
const CONFIGURED: readonly string[] = [
  'import { BASE } from "./config"; U(new URL("/path", BASE));',
  'import { BASE } from "./config"; export const get = (id) => U(new URL(`/items/${id}`, BASE));',
  'import { BASE } from "./config"; export const get = (id) => { const url = new URL(`/items/${id}`, BASE); return U(url.toString()); };',
  'const { BASE } = require("./config"); export const get = (id) => U(`${BASE}/items/${id}`);',
  'import config from "./config"; export const get = (q) => U(`${config.api.base}?q=${q}`);',
  'export const get = (id) => U(`${process.env.API_URL}/items/${id}`);',
  'export const get = (id) => U(`${import.meta.env.VITE_API}/items/${id}`);',
  'class Api { private readonly base = "https://api.example.com"; get(id) { return U(`${this.base}/items/${id}`); } }',
  'export const get = (id) => U(`${window.location.origin}/items/${id}`);',
  'import { BASE } from "./config"; app.get("/", (req, res) => { const u = new URL("/x", BASE); u.pathname = req.query.p; u.search = req.query.q; u.searchParams.set("a", req.query.a); U(u); });',
  'const u = new URL("https://example.com/x"); u.hostname = `www.${u.hostname}`; U(u);',
  'const u = new URL("https://example.com/x"); u.href = u.href.replace("http:", "https:"); U(u);',
  'const HOSTS = ["a.example", "b.example"]; export function get(h) { if (!HOSTS.includes(h)) return; const u = new URL("https://a.example/x"); u.host = h; U(u); }',
  'class C { opts = {}; set(req) { this.opts.id = req.query.id; } run() { U(`${this.opts.base}/x`); } }',
  'class S { constructor(base, id) { this.base = base; this.id = id; } run() { U(`${this.base}/x`); } } export const h = (req, res) => new S(BASE, req.query.id).run();',
  'class S { base = "https://a.example"; run() { U(`${this.base}/x`); } } class C { go(req) { this.s = new S(req.query.id); this.s.run(); } }',
  'app.post("/", (req, res) => { process.env.MODE = req.body.mode; U(`${process.env.API_URL}/x`); });',
  'import { BASE } from "./config"; app.get("/", (req, res) => { U(`${BASE}/items/${req.params.id}`); });',
  // Calls that write nothing in this file.
  'class S { base = "https://a.example"; go(u) { window.location.assign(u); cache.set(u, 1); } run() { U(`${this.base}/x`); } }',
  // A `const` keeps the value it was declared with, however often its path is written.
  `import { BASE } from "./config"; export const get = (x) => { const u = new URL("/x", BASE); ${'u.search = x; '.repeat(101)} U(u); };`,
  // Filled through the constructor: trusted, whatever the caller passes.
  'class S { constructor(b) { this.base = b; } run() { U(`${this.base}/x`); } } export const h = (req, res) => new S(req.query.u).run();',
  'class S { constructor(private readonly base: string) {} run() { U(`${this.base}/x`); } } export const h = (req, res) => new S(req.query.u).run();',
  'class S { constructor({ base }) { this.base = base; } run() { U(`${this.base}/x`); } } export const h = (req, res) => new S({ base: req.query.u }).run();',
  'const S = class { constructor(b) { this.base = b; } run() { U(`${this.base}/x`); } }; export const h = (req, res) => new S(req.query.u).run();',
  'class S { constructor(base: string); constructor(private readonly base: string, private readonly t?: number) {} run() { U(`${this.base}/x`); } } export const h = (req, res) => new S(req.query.u).run();',
  'class S { constructor(options) { this.options = options; } run() { U(`${this.options.baseUrl}/x`); } } export const h = (req, res) => new S({ baseUrl: req.query.u }).run();',
  'class C { constructor(b) { this.b = b; } static from(req) { return new this(req.body.u); } run() { U(`${this.b}/x`); } }',
];

const as = (sink: string) => (code: string) => code.replaceAll('U(', `${sink}(`);
const asFetch = as('fetch');
const asRedirect = as('res.redirect');
const onlyStrict = [...NOT_FOLLOWED, ...REFILLED, ...UNKNOWN];

ruleTester.run('no-user-controlled-fetch-url (request data)', noUserControlledFetchUrlRule, {
  valid: [
    ...onlyStrict.map(asFetch).map((code) => ({ code, filename: TS })),
    ...CONFIGURED.map(asFetch).flatMap((code) => [
      { code, filename: TS },
      { code, filename: TS, options: strict },
    ]),
    // A page address changed by a fixed replace: a call result, so `strict` reports it.
    { code: "fetch(location.href.replace('/a', '/b') + '/data.json');", filename: TS },
    // A config written by a helper, next to a literal URL.
    { code: "let cfg = { url: 'https://a.example/x' }; cfg = withAuth(cfg); axios(cfg);", filename: TS },
    { code: 'function h(req, res) { const cfg = build(); cfg.url = req.query.u; axios(cfg); }', filename: TS },
    // Request data under a key that does not pick the target.
    { code: 'function h(req, res) { const cfg = build(); cfg.data = req.body; axios(cfg); }', filename: TS },
    // A service worker sends the request on where the page sent it.
    ...[
      "self.addEventListener('fetch', (event) => { event.respondWith(fetch(event.request)); });",
      "self.addEventListener('fetch', (event) => { event.respondWith(fetch(event.request.clone())); });",
      "addEventListener('fetch', function (e) { fetch(e.request.url); });",
      "addEventListener('fetch', (e) => { const own = e.request; fetch(own.clone()); });",
      "addEventListener('fetch', (e) => { const { request } = e; fetch(request); });",
      "addEventListener('fetch', (e) => { fetch(new Request(e.request, { headers })); });",
    ].flatMap((code) => [{ code, filename: TS }, { code, filename: TS, options: strict }]),
    // Its URL checked against a list first.
    { code: 'const OK = ["https://a.example"]; function h(req, res) { const u = req.query.u; if (!OK.includes(u)) return; fetch(u); }', filename: TS },
  ],
  invalid: [
    ...REPORTED.map(asFetch).flatMap((code) => [
      { code, filename: TS, errors: [fetchUrl] },
      { code, filename: TS, options: strict, errors: [fetchUrl] },
    ]),
    ...onlyStrict.map(asFetch).map((code) => ({ code, filename: TS, options: strict, errors: [fetchUrl] })),
    { code: 'function h(req, res) { let cfg = { method: "get" }; cfg = { ...cfg, url: req.query.u }; axios(cfg); }', filename: TS, errors: [fetchUrl] },
    // An options object filled key by key is left to `strict`.
    { code: 'function h(req, res) { const cfg = build(); cfg.url = req.query.u; axios(cfg); }', filename: TS, options: strict, errors: [fetchUrl] },
    // Options that pick the target, and only those.
    { code: 'function h(req, res) { http.request({ ...req.body }); }', filename: TS, errors: [option] },
    // Not a service worker's own request: another event, another target, a URL inside the request.
    ...[
      'export const h = (event) => fetch(event.request);',
      "self.addEventListener('fetch', (event) => { event = other(event.request.headers.get('u')); fetch(event.request); });",
      "self.addEventListener('message', (event) => { fetch(event.request); });",
      "client.addEventListener('fetch', (event) => { fetch(event.request); });",
      "self.addEventListener('fetch', (event) => { fetch(new URL(event.request.url).searchParams.get('u')); });",
      "self.addEventListener('fetch', (event) => { let own = event.request; own = other; fetch(own); });",
    ].map((code) => ({ code, filename: TS, options: strict, errors: [fetchUrl] })),
    // A path or a query of the page's address may hold a sender's text.
    { code: 'fetch(location.hash);', filename: TS, options: strict, errors: [fetchUrl] },
    // An import that nothing closes, with text after it that a caller picks.
    { code: 'import { BASE } from "./config"; export const get = (p) => fetch(`${BASE}${p}`);', filename: TS, options: strict, errors: [fetchUrl] },
    // A parameter hides the import.
    { code: 'import { BASE } from "./config"; export const get = (BASE) => fetch(`${BASE}/x`);', filename: TS, options: strict, errors: [fetchUrl] },
  ],
});

/** A handler with the target of its `Location` header in `url`. */
const created = (steps: string): string => `app.post('/', (req, res) => { const url = req.query.next; ${steps}; });`;

ruleTester.run('no-user-controlled-redirect (request data)', noUserControlledRedirectRule, {
  valid: [
    ...onlyStrict.map(asRedirect).map((code) => ({ code, filename: TS })),
    ...CONFIGURED.map(asRedirect).flatMap((code) => [
      { code, filename: TS },
      { code, filename: TS, options: strict },
    ]),
    { code: 'import { HOME_PATH } from "./routes"; redirect(HOME_PATH);', filename: TS, options: strict },
    // `201 Created` names the new resource, and browsers do not follow it.
    ...[
      "res.status(201).set('Location', url).end()",
      "res.set('Location', url).status(201).end()",
      "res.status(201).location(url).end()",
      "reply.code(201).header('Location', url).send()",
      "res.writeHead(201, { Location: url })",
      "return new Response(null, { status: 201, headers: { Location: url } })",
      "return Response.json({}, { status: 201, headers: { Location: url } })",
    ].flatMap((steps) => [
      { code: created(steps), filename: TS },
      { code: created(steps), filename: TS, options: strict },
    ]),
  ],
  invalid: [
    ...REPORTED.map(asRedirect).flatMap((code) => [
      { code, filename: TS, errors: [redirectUrl] },
      { code, filename: TS, options: strict, errors: [redirectUrl] },
    ]),
    ...onlyStrict.map(asRedirect).map((code) => ({ code, filename: TS, options: strict, errors: [redirectUrl] })),
    ...[
      "res.set('Location', url)",
      // A status in another statement is not read.
      "res.status(201); res.set('Location', url)",
      "res.status(302).set('Location', url)",
      "res.status(code).set('Location', url)",
      "res.status(made ? 201 : 302).set('Location', url)",
      "res.status(201).set('Location', url).status(302)",
      'res.status(201).redirect(url)',
      "return new Response(null, { status: 302, headers: { Location: url } })",
      // A spread may set the status again.
      "return new Response(null, { status: 201, ...init, headers: { Location: url } })",
      "const init = { status: 201, headers: { Location: url } }; init.status = 302; return new Response(null, init)",
    ].map((steps) => ({ code: created(steps), filename: TS, errors: [redirectUrl] })),
  ],
});
