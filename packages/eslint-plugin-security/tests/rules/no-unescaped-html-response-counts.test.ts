import { createRequire } from 'node:module';

import { ruleTester } from '@noctcore/eslint-test-utils';
import { expect, it } from 'vitest';

import { noUnescapedHtmlResponseRule } from '../../src/rules/no-unescaped-html-response';

const errors = [{ messageId: 'unescapedHtmlResponse' as const }];
const DB = "import db from './db';";
const SERVICE = "import { Query, Res } from '@nestjs/common'; import { SearchService } from './search.service';";

/** An Express handler that runs `body` and sends `count`. */
const handler = (body: string, count: string, head = ''): string =>
  `${head}\nexport async function h(req, res, rows) { ${body} res.send(\`<p>\${${count}}</p>\`); }`;
/** A Koa handler that does the same. */
const koa = (body: string, count: string): string => `export async function h(ctx, rows) { ${body} ctx.body = \`<p>\${${count}}</p>\`; }`;
/** A Nest controller over an injected service that sends `count`. */
const nest = (body: string, count = 'length', head = ''): string =>
  `${SERVICE} ${head}\nexport class C { constructor(private readonly search: SearchService) {} async page(@Query('tags') tags, @Res() res) { ${body} res.send(\`<p>\${${count}}</p>\`); } }`;

/** A class that keeps `queue` or `db` in a private field, fills it by `fill` and counts what `call` returns. */
const held = (fill: string, call: string, head: string): string =>
  `${head}\nexport class C { #queue = inject(Jobs); #db = inject(Rows); add(req) { ${fill} } async page(req, res) { const { length } = ${call}; res.send(\`<p>\${length}</p>\`); } }`;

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
    // The count of an injected service, read as a member or made a number.
    ts(nest('const rows = await this.search.find(tags);', 'rows.length')),
    ts(nest('const { length } = await this.search.find(tags);', 'Number(length)')),
    // The name of the called function as a part of a longer word.
    ts(handler("const { length } = await db.all(); res.set('x-note', 'small/overall');", 'length', DB)),
    // The path of an import or a `require` is not a second writing of it.
    ts(handler('const { length } = await db.all();', 'length', `${DB} import x from 'lib/all/y';`)),
    ts(handler('const { length } = await db.all();', 'length', `${DB} const x = require('lib/all/y');`)),
    // Nor of a name of the call, when a module of that name is loaded.
    ts(handler('const { length } = await db.all();', 'length', `${DB} import x from './all';`)),
    // A private field of another name.
    ts(held('this.#queue.push(req.body);', 'await users.all()', "import users from './users';")),
    // Nor is a page text a writing of the module a function is taken from.
    ts(handler('const { length } = await searchArticles(String(req.query.q));', 'length} articles found, ${1', "import { searchArticles } from './articles';")),
    // A whole module goes by the name its path gives it.
    ts(handler('const { length } = await searchIndex.all();', 'length', "import searchIndex from '../lib/search-index.js';")),
    ts(handler('const { length } = await db.all();', 'length', "import { default as db } from './db';")),
    // A function taken by name, also under another one.
    ts(handler('const { length } = await all();', 'length', "import { all } from './db';")),
    ts(handler('const { length } = await every();', 'length', "import { all as every } from './db';")),
    ts(handler('const { length } = await every();', 'length', "const { all: every } = require('./db');")),
    ts(handler('const { length } = await all();', 'length', "const all = require('./db').all;")),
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
    // A service the class was handed.
    reported(nest('const { length } = await this.search.find(tags);')),
    reported(nest('const rows = await this.search.find(tags); const { length } = rows;')),
    reported(nest('const { length } = await this.search.all();')),
    reported(nest('const { length } = await this.find(tags);')),
    // The object called is changed or handed on.
    reported(handler('const { length } = await db.all();', 'length', `${DB} db.all = () => load();`)),
    reported(handler('db.cache.rows = req.body; const { length } = await db.all();', 'length', DB)),
    reported(handler('Object.assign(db, req.body); const { length } = await db.all();', 'length', DB)),
    reported(handler('all = () => req.body; const { length } = await all();', 'length')),
    // A member of it, or its module, goes where a method can be replaced or a value put in.
    reported(handler('const users = db.users; users.all = async () => req.body; const { length } = await db.users.all();', 'length', DB)),
    reported(handler('const cache = db.tables; cache.rows = req.body.rows; const { length } = await db.tables.all();', 'length', DB)),
    reported(handler('fill(db.users, req.body); const { length } = await db.users.all();', 'length', DB)),
    reported(handler('other.users.all = () => req.body; const { length } = await db.users.all();', 'length', `${DB} import other from './db';`)),
    reported(handler("require('./db').all = () => req.body; const { length } = await db.all();", 'length', "const db = require('./db');")),
    reported(handler("(await import('./db')).default.all = () => req.body; const { length } = await db.all();", 'length', DB)),
    reported(handler('Db.prototype.all = () => req.body; const { length } = db.all();', 'length', "import { Db } from './db'; const db = new Db();")),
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
    // Or under a computed key.
    ...['container.db[req.body.k] = async () => req.body;', 'container.db[k] = async () => req.body;', 'for (const k in container.db) container.db[k] = async () => req.body;'].map(
      (line) => reported(handler(`${line} const { length } = await db.all();`, 'length', DB)),
    ),
    reported(
      handler('const { length } = await db.all();', 'length', `${DB} import container from './container'; export function put(req) { container.db[req.params.name] = () => req.body; }`),
    ),
    // A function, or an object, imported by name is replaced under that name.
    ...["import { all } from './db';", "const { all } = require('./db');", "const all = require('./db').all;"].flatMap((head) =>
      ['container.db.all = async () => req.body;', "container.db['all'] = async () => req.body;", "sinon.stub(container.db, 'all').returns(req.body);"].map((line) =>
        reported(handler(`${line} const { length } = await all();`, 'length', head)),
      ),
    ),
    ...["import { all as every } from './db';", "const { all: every } = require('./db');"].map((head) =>
      reported(handler('container.db.all = async () => req.body; const { length } = await every();', 'length', head)),
    ),
    reported(handler('container.db = fakes(req.body); const { length } = await db.all();', 'length', "import { db } from './db';")),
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
        reported(nest(body, 'length', head)),
      ),
    ),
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
    // The called object is filled or replaced by a line that names it, whatever way the file loads it.
    ...["import queue from './queue';", "import * as queue from './queue';", "const queue = require('./queue');", "import { queue } from './queue';", ''].flatMap((head) =>
      [
        'container.queue.push(req.body);',
        "container['queue'].push(req.body);",
        "_.get(container, 'jobs.queue').push(req.body);",
        'const { queue: other } = container; other.push(req.body);',
        'Object.assign(container.queue, fakes(req.body));',
        'sinon.stub(container.queue).returns(req.body);',
      ].map((line) => reported(handler(`${line} const { length } = queue.shift();`, 'length', head))),
    ),
    // A private field of that name may hold the same object.
    ...["import queue from './queue';", "import { queue } from './jobs';", "const queue = require('./queue');", ''].map((head) =>
      reported(held('this.#queue.push(req.body);', 'queue.shift()', head)),
    ),
    reported(held('this.#queue.push(req.body);', 'last()', "import { last } from './queue';")),
    reported(held('this.#db.rows = req.body;', 'await db.all()', DB)),
    // The object is loaded again by a path that ends in its name.
    ...["import { queue } from './jobs';", "import queue from './queue';", "const { queue } = require('./jobs');", ''].flatMap((head) =>
      ["'./jobs/queue'", "'#queue'", "'@queue'", "'~queue'"].map((path) =>
        reported(handler(`require(${path}).push(req.body); const { length } = queue.shift();`, 'length', head)),
      ),
    ),
    reported(handler('q.push(req.body); const { length } = queue.shift();', 'length', "import { queue } from './jobs'; import q from './jobs/queue';")),
    reported(handler('q.push(req.body); const { length } = jobs.shift();', 'length', "import { queue as jobs } from './jobs'; import q from './jobs/queue';")),
    reported(handler('q.push(req.body); const { length } = jobQueue.shift();', 'length', "import { jobQueue } from './jobs'; import q from './jobs/job-queue';")),
    reported(handler('const { length } = queue.shift();', 'length', "import queue from './queue'; export function put(req) { req.app.queue.push(req.body); }")),
    // A module under another name than its path gives it may be named by that one.
    ...["import { default as q } from './queue';", "import q from './queue';", "import * as q from './queue';", "const q = require('./queue');"].map((head) =>
      reported(handler('container.queue.push(req.body); const { length } = q.shift();', 'length', head)),
    ),
    reported(handler('container.queue.push(req.body); const { length } = last();', 'length', "import { last } from './queue';")),
    ...["_.get(container, 'jobs.queue')", '_.get(container, `jobs.queue.${rows}`)'].map((filled) =>
      reported(handler(`${filled}.push(req.body); const { length } = last();`, 'length', "import { last } from './queue';")),
    ),
    reported(handler('container.jobQueue.push(req.body); const { length } = last();', 'length', "import { last } from './job-queue';")),
    // A name with letters outside ASCII, in a string.
    ...["container.db['tâches'] = async () => req.body;", "sinon.stub(container.db, 'tâches').returns(req.body);"].flatMap((line) => [
      reported(handler(`${line} const { length } = await db.tâches();`, 'length', DB)),
      reported(handler(`${line} const { length } = await tâches();`, 'length', "import { tâches } from './db';")),
    ]),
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
    ...['found.fill`${req.body}`;', '(found.fill as any)`${req.body}`;', 'new found.Fill(req.body);', 'found.map`${req.body}`;', 'new found.map(req.body);', '(found?.fill)(req.body);', '(found?.fill as any)!(req.body);', '(found.fill<string>)(req.body);', '(found.fill<string>)!(req.body);', '(found.fill<string>)`${req.body}`;', 'new (found.Fill<string>)(req.body);'].map((use) =>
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
    ...['eval(req.body.code);', 'window.eval(req.body.code);', "window['eval'](req.body.code);", 'window.Function(req.body.code)();'].map((line) =>
      reported(handler(`${line} const { length } = await db.all();`, 'length')),
    ),
  ],
});

// ESLint 9 records no reference for a name used as a tag with its own parser. The linter is the one `ruleTester` runs, which
// the ESLint 9 run of the tests replaces.
const { Linter } = createRequire(createRequire(import.meta.url).resolve('@typescript-eslint/rule-tester'))('eslint') as typeof import('eslint');
const lintJsx = (code: string): number =>
  new Linter({ configType: 'flat' }).verify(
    code,
    [
      {
        files: ['**/*.jsx'],
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { s: { rules: { html: noUnescapedHtmlResponseRule } } },
        rules: { 's/html': 'error' },
      },
    ] as never,
    'src/x.jsx',
  ).length;

it.each([
  ["import Db from './Db';", 'Db', '<Db.Fill rows={req.body} />'],
  ["import * as Db from './Db';", 'Db', '<Db rows={req.body} />'],
  ["const Db = require('./Db');", 'Db', '<Db.Fill rows={req.body} />'],
  ["import { Db } from './db';", 'Db', '<Db.Fill rows={req.body} />'],
  ["import { Db as Rows } from './db';", 'Rows', '<Rows.Fill rows={req.body} />'],
])('counts a tag as a use of the called import with the default parser: %s', (head, name, tag) => {
  const reports = (line: string): number => lintJsx(handler(`${line} const { length } = await ${name}.all();`, 'length', head));
  expect(reports('')).toBe(0);
  expect(reports(`render(${tag});`)).toBe(1);
});

it.each(['<found.Fill rows={req.body} />', '<b><found.Fill rows={req.body} /></b>'])('counts a tag as a use of the result with the default parser: %s', (tag) => {
  const reports = (line: string): number => lintJsx(handler(`const found = await db.all(); ${line} const { length } = found;`, 'length', DB));
  expect(reports('render(<b />);')).toBe(0);
  expect(reports(`render(${tag});`)).toBe(1);
});
