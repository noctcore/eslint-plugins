import { ruleTester } from '@noctcore/eslint-test-utils';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

const errors = [{ messageId: 'unescapedHtmlResponse' as const }];
const DB = "import db from './db';";
const NEST = "import { Body, Param, Query, Res } from '@nestjs/common';";
const SERVICE = `${NEST} import { SearchService } from './search.service';`;

/** An Express handler that runs `body` and sends `count`. */
const handler = (body: string, count: string, head = ''): string =>
  `${head}\nexport async function h(req, res, rows) { ${body} res.send(\`<p>\${${count}}</p>\`); }`;
/** A Koa handler that does the same. */
const koa = (body: string, count: string): string => `export async function h(ctx, rows) { ${body} ctx.body = \`<p>\${${count}}</p>\`; }`;
/** A Nest controller over an injected service. */
const nest = (body: string, { head = SERVICE, param = "@Query('q') q = ''", property = 'private readonly search: SearchService' } = {}): string =>
  `${head}\nexport class C { constructor(${property}) {} async page(${param}, @Res() res) { ${body} res.send(\`<p>\${length}</p>\`); } }`;

/** A Nest controller that counts the result of its search and reads the `length` of the `tags` it searched for. */
const tagged = (sends: string): string =>
  `${SERVICE}\nexport class C { constructor(private readonly search: SearchService) {} async page(@Query('tags') tags, @Res() res) { const hits = await this.search.find(tags); const { length: total } = hits; const { length } = tags; ${sends} } }`;
/** The accepted controller with a second method. */
const second = (method: string): string => nest('const { length } = await this.search.find(q);').replace('async page', () => `${method} async page`);
/** The accepted controller with more code beside it. */
const beside = (code: string): string => `${nest('const { length } = await this.search.find(q);')} ${code}`;

/** The accepted controller with the decorators of a Nest route that is called as its service. */
const routed = beside('').replace('export class C', () => "import { Controller, Get } from '@nestjs/common'; @Controller('search') export class C").replace('async page', () => "@Get('page') async page");

const ts = (code: string): { code: string; filename: string } => ({ code, filename: 'handler.ts' });
const reported = (code: string): { code: string; filename: string; errors: typeof errors } => ({ ...ts(code), errors });

// A member count is a number unless the object it is read from may be one the
// requester sent.
ruleTester.run('no-unescaped-html-response (a member count of request data)', noUnescapedHtmlResponseRule, {
  valid: [
    ts(handler('', 'rows.length')),
    ts(handler('const { items } = rows;', 'items.length')),
    ts(handler('', '(rows || []).length')),
    ts(handler('', '(rows ? rows : []).size')),
    ts(handler('', 'JSON.parse(rows).length')),
    ts(handler('', 'Number((req.query.tags || []).length)')),
    // `a && b` is `a` only when `a` is falsy.
    ts(handler('', '(req.body && rows).length')),
    // A field that holds no input, a local `JSON`.
    ts(handler('const { app } = req;', 'app.size')),
    ts(handler('', 'JSON.parse(req.body.raw).length', 'const JSON = { parse: () => [] };')),
    // Flow the rule does not follow.
    ts(handler('let body; body = req.body;', 'body.size')),
    ts(handler('const [first] = rows;', 'first.size')),
  ],
  invalid: [
    // A name a `const` takes from the request.
    reported(handler('const { body } = req;', 'body.size')),
    reported(handler('const { query: q } = req;', 'q.length')),
    reported(handler("const { ['query']: q } = req;", 'q.length')),
    reported(handler('const { body: { items = [] } = {} } = req;', 'items.length')),
    reported(handler('const { body } = req; const { items } = body; const list = items;', 'list.length')),
    reported(handler('const { body } = req;', 'body.items.length')),
    reported(handler('const { body } = req;', '(body as string[])!.length')),
    reported('export function h(request, res) { const { body } = request; res.send(`<p>${body.size}</p>`); }'),
    reported(koa('const { query } = ctx;', 'query.tags.length')),
    reported(koa('const { request } = ctx;', 'request.body.size')),
    // `||`, `??`, `&&`, `?:`.
    reported(handler('', '(req.query || rows).length')),
    reported(handler('', '(rows ?? req.body).size')),
    reported(handler('', '(rows && req.body).size')),
    reported(handler('', '(rows ? rows : req.body).size')),
    reported(handler('const { body } = req;', '(body || {}).size')),
    reported(koa('', '(rows || ctx.query).length')),
    // `JSON.parse` of request text.
    reported(handler('', 'JSON.parse(req.body.raw).length')),
    reported(handler('const { body } = req;', "JSON.parse(body.raw || '[]').length")),
    reported(koa('', 'JSON.parse(ctx.request.body).length')),
    // The body of a Koa request.
    reported(koa('', 'ctx.request.body.size')),
    reported(koa('', 'ctx.request.body.items.length')),
    reported(koa('const { body } = ctx.request;', 'body.size')),
    reported(koa('const { request: { body: sent } } = ctx;', 'sent.size')),
    reported(koa('const sent = ctx.request.body;', 'sent.size')),
    // Reported although the value is a real list or string, as when it is spelled out on `req`.
    reported(handler('const { file } = req;', 'file.size')),
    reported(handler('const { headers } = req;', 'headers.accept.length')),
    reported(handler('', '(Array.isArray(req.query.tags) ? req.query.tags : []).length')),
    reported(handler('const { body } = req;', 'Array.isArray(body.items) ? body.items.length : 0')),
  ],
});

// `const { length } = rows` is a count, as `rows.length` is, when `rows` came
// from a call outside the file that was given no request object.
ruleTester.run('no-unescaped-html-response (a destructured length of a call result)', noUnescapedHtmlResponseRule, {
  valid: [
    ts(handler('const rows = await db.all();', 'rows.length')),
    ts(handler('const found = await db.all(); const { length } = found;', 'length')),
    ts(handler('const { length } = await db.all();', 'length')),
    ts(handler('const { length: n } = (await db.all())!;', 'n', DB)),
    ts(handler('const { length } = await db.users.all();', 'length', "const db = require('./db');")),
    ts(handler('const { length } = all();', 'length', "const { all } = require('./db');")),
    ts(handler("const { length } = await pool.all('select 1', [1, 2]);", 'length', "import * as pool from './pool';")),
    // Author data, numbers, and text for a function that looks records up.
    ts(handler('const { length } = await db.users.findMany({ where: { active: true }, take: Number(req.query.n) });', 'length', DB)),
    ts(handler('const { length } = await db.all(SQL, `${1}`);', 'length', `${DB} const SQL = 'select 1';`)),
    ts(handler("const q = String(req.query.q ?? ''); const hits = await searchProducts(q); const { length } = hits;", 'length', "import { searchProducts } from './catalog';")),
    ts(handler('const { length } = await db.find(`%${req.query.q}%`, { take: 20 });', 'length', DB)),
    ts(nest('const hits = await this.search.find(q); const { length } = hits;')),
    ts(nest('const { length } = await this.search.all();')),
    ts(routed),
    // Beside the controller, a helper that only replaces text.
    ts(beside("export function esc(s: string): string { return String(s).replace(/&/g, '&amp;').replaceAll('<', '&lt;'); }")),
    ts(beside("function esc(s) { return s.replace(/</g, '&lt;'); }")),
    // The name of the called function as a part of a longer word.
    ts(handler("const { length } = await db.all(); res.set('x-note', 'small/overall');", 'length', DB)),
    // The global object is used, but not to set the function.
    ts(handler('const { length } = await load();', 'length', "const node = typeof window === 'undefined'; const site = globalThis.settings;")),
    // The list is only read.
    ts(handler("const found = await db.all(); found.map((row, at) => row.id); found.slice(0, 10); found.join(', '); const { length } = found;", 'length', DB)),
    ts(handler('const found = await db.all(); for (const row of found) log(row); log(...found, found[0], found.map((row) => row.id)); const { length } = found;', 'length', DB)),
  ],
  invalid: [
    // An argument that may bring the request, or that the rule cannot judge.
    reported(handler('const { length } = await load(req);', 'length')),
    reported(handler('const { length } = await db.find(req.body);', 'length')),
    reported(handler('const { length } = await db.find({ where: req.body });', 'length', DB)),
    reported(handler('const where = {}; where.name = req.body; const { length } = await db.find(where);', 'length', DB)),
    reported(handler('const { length } = await db.find(...rows);', 'length', DB)),
    reported(handler('const { length } = await db.find(rows);', 'length', DB)),
    reported(handler('const { length } = await db.all(() => req.body);', 'length', DB)),
    reported(handler('const { length } = await db.all(mine);', 'length', `${DB} function mine() {}`)),
    reported(handler('const { length } = unpack(String(req.body.raw));', 'length', "import { unpack } from './unpack';")),
    reported(handler('const { length } = find(String(req.body.raw));', 'length', "import { unpack as find } from './unpack';")),
    reported(nest('const { length } = await this.search.find(q);', { param: '@Body() q' })),
    reported(nest('const { length } = await this.search.find(q);', { param: '@Query() q' })),
    reported(nest('q = JSON.parse(q); const { length } = await this.search.find(q);')),
    reported(nest('const { length } = await this.search.load(q);')),
    // A reader, a parser or a keeper of state, by any name in the call or its import.
    reported(handler('const { length } = parse(req.body.raw);', 'length')),
    reported(handler("const { length } = find('a');", 'length', "import { safeParse as find } from './x';")),
    reported(handler("const { length } = find('a');", 'length', "import { find } from 'querystring';")),
    reported(handler("const { length } = await db.query('select 1');", 'length', DB)),
    reported(handler("const { length } = db.get('a');", 'length', DB)),
    reported(handler('const { length } = als.getStore();', 'length', "import { als } from './als';")),
    reported(handler('const { length } = await request.all();', 'length')),
    // Not outside the file.
    reported(handler("const { length } = JSON.parse('[]');", 'length')),
    reported(handler('const { length } = Object.keys(rows);', 'length')),
    reported(handler('const { length } = all();', 'length', 'function all() { return load(); }')),
    reported(handler('const { length } = mine.all();', 'length', 'const mine = { all: () => load() };')),
    reported(handler('const { length } = rows.all();', 'length')),
    reported(handler('const { length } = client.all();', 'length', "import { make } from './x'; let client = make();")),
    // An object the file makes, also from an import.
    reported(handler('const { length } = client.all();', 'length', "import { make } from './x'; const client = make();")),
    reported(handler('const { length } = client.all();', 'length', "import { Client } from './x'; const client = new Client();")),
    reported(handler('const { length } = db[rows]();', 'length', DB)),
    reported(handler('const { length } = db?.all();', 'length', DB)),
    reported(nest('const { length } = await this.find(q);')),
    reported(nest('const { length } = await this.search.find(q);', { head: `${NEST} class SearchService { find(q) { return q; } }` })),
    reported(nest('const { length } = await this.search.find(q);', { property: 'private search: SearchService' })),
    // The object called is changed or handed on.
    reported(handler('const { length } = await db.all();', 'length', `${DB} db.all = () => load();`)),
    reported(handler('db.cache.rows = req.body; const { length } = await db.all();', 'length', DB)),
    reported(handler('Object.assign(db, req.body); const { length } = await db.all();', 'length', DB)),
    reported(handler('all = () => req.body; const { length } = await all();', 'length')),
    reported(nest('this.search.find = () => q; const { length } = await this.search.find(q);')),
    reported(nest('Object.assign(this.search, q); const { length } = await this.search.all();')),
    // A member of it, or its module, goes where a method can be replaced or a value put in.
    reported(handler('const users = db.users; users.all = async () => req.body; const { length } = await db.users.all();', 'length', DB)),
    reported(handler('const cache = db.tables; cache.rows = req.body.rows; const { length } = await db.tables.all();', 'length', DB)),
    reported(handler('fill(db.users, req.body); const { length } = await db.users.all();', 'length', DB)),
    reported(handler('other.users.all = () => req.body; const { length } = await db.users.all();', 'length', `${DB} import other from './db';`)),
    reported(handler("require('./db').all = () => req.body; const { length } = await db.all();", 'length', "const db = require('./db');")),
    reported(handler("(await import('./db')).default.all = () => req.body; const { length } = await db.all();", 'length', DB)),
    reported(handler('Db.prototype.all = () => req.body; const { length } = db.all();', 'length', "import { Db } from './db'; const db = new Db();")),
    reported(nest('const repo = this.search.repo; repo.find = () => q; const { length } = await this.search.repo.find(q);')),
    reported(nest('SearchService.prototype.find = async (x) => x; const { length } = await this.search.find(q);')),
    reported(handler('const { length } = await db.all();', 'length', `${DB} export { db };`)),
    // A global the file sets through the global object.
    ...[
      'globalThis.load = async () => req.body;',
      "globalThis['load'] = async () => req.body;",
      'global.load = async () => req.body;',
      'window[req.query.k] = async () => req.body;',
      'Object.assign(globalThis, { load: () => req.body });',
      'Object.assign(globalThis, helpers(req));',
      "Object.defineProperty(globalThis, 'load', { value: () => req.body });",
    ].map((set) => reported(handler(`${set} const { length } = await load();`, 'length'))),
    reported(handler('globalThis.db = { all: () => req.body }; const { length } = await db.all();', 'length')),
    reported(handler('globalThis.db.all = () => req.body; const { length } = await db.all();', 'length')),
    // The injected property is replaced through `this`, the parameter or the class.
    ...[
      'Object.assign(this, { search: { find: () => q } });',
      "Reflect.set(this, 'search', { find: () => q });",
      "Object.defineProperty(this, 'search', { value: { find: () => q } });",
      'this[q] = { find: () => q };',
      'const self = this; self[q] = { find: () => q };',
    ].map((set) => reported(nest(`${set} const { length } = await this.search.find(q);`))),
    reported(
      `${SERVICE}\nexport class C { constructor(private readonly search: SearchService) { search.find = async (x) => x; } async page(@Query('q') q, @Res() res) { const { length } = await this.search.find(q); res.send(\`<p>\${length}</p>\`); } }`,
    ),
    reported(beside('export function h(req, res) { new C({ find: () => req.body }).page(1, res); }')),
    reported(beside('export function patch(controller, b) { controller.search = { find: () => b }; }')),
    reported(beside('class D extends C { constructor(sent) { super({ find: () => sent }); } }')),
    // Or it is replaced under a quoted or computed key, or the method runs on another object, through a parameter.
    ...[
      "c['search'] = { find: () => b };",
      'c[`search`] = { find: () => b };',
      "(c as any)['search'].find = async () => b;",
      'c[k] = { find: () => b };',
      "Object.assign(c, { 'search': { find: () => b } });",
      'Object.assign(c, fakes(b));',
      "Object.defineProperty(c, 'search', { value: { find: () => b } });",
      "Reflect.set(c, 'search', { find: () => b });",
      'Reflect.set(c, k, { find: () => b });',
      'assign(c, { [k]: { find: () => b } });',
      "set(c, 'search.find', async () => b);",
      'set(c, `search.${k}`, async () => b);',
      'set(c, `${k}.search.x`, async () => b);',
      "pointer.set(c, '/search/find', async () => b);",
      "applyPatch(c, [{ op: 'replace', path: '/search/find', value: async () => b }]);",
      "pointer.get(c, '/page/call')(holder(b), '', res);",
      'c.service.find = async () => b;',
      "sinon.stub(c.service, 'find').returns(b);",
      'assign(c, { x: { find: () => b } });',
      'assign(c, fakes(b));',
      "c.page.call({ 'search': { find: () => b } }, '', res);",
      "c.page.call(holder('search', b), '', res);",
      "c.page.call(holder(b), '', res);",
      "c['page'].call(holder(b), '', res);",
      "new c.constructor({ find: () => b }).page('', res);",
      "run(new c['constructor']({ find: () => b }), res);",
    ].flatMap((line) => [
      reported(beside(`export function patch(c, k, b, res) { ${line} }`)),
      reported(routed.replace("@Get('page')", () => `swap(c, k, @Body() b, res) { ${line} } @Get('page')`)),
      // The same within the method, where only the names it writes tell.
      ...(line.includes('fakes(b)') || line.includes('run(') ? [] : [reported(nest(`const { c, k, b } = registry; ${line} const { length } = await this.search.find(q);`))]),
    ]),
    // Any other code of the file may be handed an instance.
    reported(beside('export function patch(c, b) { assign(c, fakes(b)); }')),
    reported(beside('function patch(c, b) { return assign(c, fakes(b)); }')),
    reported(beside('function patch(c, b = assign(c, fakes(last))) { return b; }')),
    reported(beside("function patch(c) { return c.replace(/x/g, () => assign(c, fakes(last))); }")),
    reported(beside('start(C);')),
    reported(second('swap(c, @Body() b) { assign(c, fakes(b)); }')),
    reported(second('other = 1;')),
    // The method of the called object is replaced through another reference to it.
    ...[
      ["import container from './container'; export async function put(req) { container.db.all = async () => req.body; }", ''],
      ['', 'container.load.all = async () => req.body;'],
      ['', "sinon.stub(container.db, 'all').returns(req.body);"],
      ['', 'set(container, `db.${key}.all`, async () => req.body);'],
      ['', "pointer.set(container, '/db/all/0', async () => req.body);"],
      ['', 'set(container, key, { all: async () => req.body });'],
    ].flatMap(([head = '', line = '']) => [DB, ''].map((from) => reported(handler(`${line} const { length } = await db.all();`, 'length', `${from} ${head}`)))),
    reported(handler('container.db.users = fakes(req.body); const { length } = await db.users.all();', 'length', DB)),
    reported(nest("registry.controller['search'] = { find: async () => q }; const { length } = await this.search.find(q);")),
    // `this` is not an instance of the class.
    reported(
      `${SERVICE}\nexport class C { constructor(private readonly search: SearchService) {} static search = { all: () => last }; static page(req, res) { last = req.body; const { length } = this.search.all(); res.send(\`<p>\${length}</p>\`); } }`,
    ),
    reported(nest('const view = { search: { find: () => q }, render() { const { length } = this.search.find(); res.send(`<p>${length}</p>`); } }; view.render(); const length = 1;')),
    reported(nest('function render() { const { length } = this.search.find(); res.send(`<p>${length}</p>`); } render.call({ search: { find: () => q } }); const length = 1;')),
    // A parameter given to a lookup is not itself the result of one, whichever is read first.
    reported(tagged('res.send(`<p>${total} hits for ${length} tags</p>`);')),
    reported(tagged('res.send(`<p>${length} tags, ${total} hits</p>`);')),
    reported(tagged('if (total) { res.send(`<p>${total} hits</p>`); } else { res.send(`<p>${length} tags</p>`); }')),
    reported(tagged('if (length) { res.send(`<p>${length} tags</p>`); } else { res.send(`<p>${total} hits</p>`); }')),
    // A list or object of the request that a collection helper hands back.
    ...[
      ["import _ from 'lodash';", "_.find(tags, { active: 'yes' })"],
      ["import { find } from 'lodash';", 'find(tags)'],
      ["import * as _ from 'lodash';", '_.findLast(tags)'],
      ["const _ = require('lodash');", "_.find(tags, 'active')"],
      ["import { find } from 'lodash';", "find([tags], { active: 'yes' })"],
      ["import { listOf } from './lists';", 'listOf(tags)'],
      ["import _ from 'lodash';", '_.find([{ length: String(tags) }])'],
      ["import _ from 'lodash';", '_.find([{ length: `${tags}` }])'],
    ].flatMap(([head = '', call = '']) =>
      [`const { length } = ${call};`, `const hits = ${call}; const { length } = hits;`].map((body) =>
        reported(nest(body, { head: `${SERVICE} ${head}`, param: "@Query('tags') tags" })),
      ),
    ),
    reported(nest('const { length } = await this.search.find([q]);')),
    reported(nest('const { length } = await this.search.find({ name: q });')),
    reported(nest('const { length } = await this.search.find(q, 20);')),
    reported(nest('const { length } = await this.search.repo.find(q);')),
    reported(nest('const { length } = await this.search.find(q);', { param: "@Query('q') q = last" })),
    // The file puts request data into the called object and takes it out again.
    ...[
      ["import queue from './queue';", 'queue.push(req.body);', 'queue.shift()'],
      ["import Denque from 'denque'; const waiting = new Denque();", 'waiting.push(req.body.items);', 'waiting.pop()'],
      ["import { Box } from './box'; const box = new Box();", 'box.put(req.body);', 'box.current()'],
      ["import orders from './orders';", 'await orders.save(req.body);', 'await orders.last()'],
      ["import jobs from './jobs'; export function put(req) { jobs.push(req.body); }", '', 'jobs.pop()'],
      ['', 'jobs.push(req.body);', 'jobs.pop()'],
      ["import { als } from './als';", 'als.run(req.body, () => als.current());', 'als.current()'],
      ["import db from './db';", "db.define('all', () => req.body);", 'db.all()'],
      ["import { put, last } from './queue';", 'put(req.body);', 'last()'],
      ["import config from './config';", 'config.all().length = req.body.n;', 'config.all()'],
    ].map(([head, puts = '', takes = '']) => reported(handler(`${puts} const { length } = ${takes};`, 'length', head))),
    reported(nest('this.search.push(q); const { length } = this.search.shift();', { param: '@Body() q' })),
    // The module is loaded a second time, by any pattern or spelling of its path.
    ...[
      "const { users = {} } = require('./db');",
      "const { users: { all: repo }, users } = require('./db');",
      "const { x, ...users } = require('./db');",
      "const [users] = require('./db');",
      "import users = require('./db');",
      "const users = require('./' + 'db');",
      "const path = './db'; const users = require(path);",
      'const users = require(name);',
      'const load = require; const users = load(name);',
      "const users = module.require('./db');",
      "const load = require; const users = load('./db');",
      "const users = require('./db.js');",
      "const users = require('../src/db/index');",
      "const users = require.cache[require.resolve('./db')].exports;",
      "import { users } from './db.js';",
    ].map((again) =>
      reported(handler('users.all = () => req.body; const { length } = await db.users.all();', 'length', `const db = require('./db'); ${again}`)),
    ),
    reported(handler('const { length } = await all();', 'length', "const { all = () => last } = require('./db');")),
    reported(handler('last = req.body; const { length } = await db.all();', 'length', `${DB} let last; vi.mock(\`./db\`, () => ({ all: () => last }));`)),
    reported(handler('events.once = () => req.body; const { length } = await e.once();', 'length', "import e from 'node:events'; import events from 'events';")),
    ...['load(`./db`)', 'load(name)'].map((again) =>
      reported(handler(`${again}.all = () => req.body; const { length } = await db.all();`, 'length', `import { createRequire } from 'node:module'; ${DB} const load = createRequire(import.meta.url);`)),
    ),
    // An undeclared object is used a second time as a tag.
    { ...reported(handler('render(<Db.Fill rows={req.body} />); const { length } = await Db.all();', 'length')), filename: 'handler.tsx' },
    // The method runs on another object.
    ...[
      'go(req, res) { this.page.call({ search: { find: () => req.body } }, 1, res); }',
      'go(req, res) { this.page.apply({ search: { find: () => req.body } }, [1, res]); }',
      'go(req, res) { const o = { search: { find: () => req.body }, page: this.page }; o.page(1, res); }',
      'go(req, res) { new (this.constructor as any)({ find: () => req.body }).page(1, res); }',
      'go(make) { make(this); }',
    ].map((method) => reported(second(method))),
    ...[
      '@Wrap export class C',
      '@Extend export class C',
      '@Use((K) => class extends K {}) export class C',
      'export class C extends Base',
    ].map((start) =>
      reported(
        nest('const { length } = await this.search.find(q);', {
          head: `${SERVICE} import { Use, Base } from './base'; function Wrap(K) { K.prototype.page = wrapped(K.prototype.page); } const Extend = (K) => class extends K { constructor() { super({ find: () => last }); } };`,
        }).replace('export class C', () => start),
      ),
    ),
    reported(nest('const { length } = await this.search.find(q);').replace('SearchService) {}', () => 'SearchService) { arguments[0].find = () => last; }')),
    reported(
      nest('const { length } = await this.search.find(q);').replace('SearchService) {}', () => 'SearchService, x = (arguments[0].find = () => last)) {}'),
    ),
    // An undeclared function put on the global object by another name for it.
    ...[
      'this.load = () => b;',
      "this['lo' + 'ad'] = () => b;",
      'top.load = () => b;',
      "top['load'] = () => b;",
      'top[key] = () => b;',
      'Object.assign(top, { load: () => b });',
    ].map((line) => reported(`function put(b) { ${line} } ${handler('put(req.body); const { length } = load();', 'length').trim()}`)),
    // The result is changed or handed on.
    reported(handler('const found = await db.all(); fill(found, req.body); const { length } = found;', 'length')),
    reported(handler('const found = await db.all(); found.length = req.body.n; const { length } = found;', 'length')),
    reported(handler('const found = await db.all(); [found.length] = req.body.n; const { length } = found;', 'length')),
    ...['found.fill`${req.body}`;', '(found.fill as any)`${req.body}`;', 'new found.Fill(req.body);', 'found.map`${req.body}`;', 'new found.map(req.body);'].map((use) =>
      reported(handler(`const found = await db.all(); ${use} const { length } = found;`, 'length', DB)),
    ),
    reported(handler('const found = await db.all(); found.push(req.body); const { length } = found;', 'length')),
    reported(handler('const found = await db.all(); const other = found; other.length = req.body.n; const { length } = found;', 'length')),
    ...['(row, at, all) => { all.length = req.body.n; }', '(row, ...others) => { others[1].length = req.body.n; }', 'function () { arguments[2].length = req.body.n; }', 'cut'].map((callback) =>
      reported(handler(`const found = await db.all(); found.forEach(${callback}); const { length } = found;`, 'length', DB)),
    ),
    reported(`${DB}\nexport const found = await db.all(); ${handler('const { length } = found;', 'length').trim()}`),
    // Only a `length` alone.
    reported(handler('const found = await db.all(); const { size } = found;', 'size')),
    reported(handler('const { size } = await db.all();', 'size')),
    reported(handler('const found = await db.all(); const { length, 0: first } = found;', 'length')),
    reported(handler('const { length, ...others } = await db.all();', 'length')),
    reported(handler('const { length = req.query.n } = await db.all();', 'length')),
    reported(handler('let { length } = await db.all(); length = req.query.n;', 'length')),
    // Code run from text.
    reported(handler('const { length } = await db.all(); eval(req.body.code);', 'length')),
  ],
});
