/**
 * Every rule runs on what other parsers give.
 *
 * The rule tests parse with `@typescript-eslint/parser`, which sets fields that
 * other parsers leave out: `decorators` is an array on every class, member and
 * parameter there, is never set by ESLint's default parser, and is set by
 * `@babel/eslint-parser` only where a decorator is written. Babel also gives a
 * method without a body as a function with no `body`. A rule that reads such a
 * field unguarded throws, and that stops the whole ESLint run.
 */
import * as tsParser from '@typescript-eslint/parser';
import type { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { expectedEslintMajor } from '../src';
import { eslint } from '../src/eslint';
import { PLUGINS } from './plugins';

const CLASSES = `
export class Page extends Base {
  #count = 0;
  static kind = 'page';
  title = 'a';
  static { Page.ready = true; }
  constructor(db, { cache } = {}, ...rest) { super(); this.db = db; this.cache = cache; this.rest = rest; }
  get count() { return this.#count; }
  set count(value) { this.#count = value; }
  static of(name) { return new Page(name); }
  #row(name) { return '<li>' + name + '</li>'; }
  ['list'](names) { return names.map((name) => this.#row(name)).join(''); }
  async show(req, res) { const text = this.list(req.query.names); res.send('<ul>' + text + '</ul>'); }
}
export const Item = class { name(value = 'a') { return String(value); } };
export default class { run() { return 1; } }
`;

const BUILDERS = `
import { exec } from 'node:child_process';
export function show(req, res) {
  let html = '<p>';
  html += req.query.name;
  class Row extends Base { static cells = 1; [html]() { return html; } }
  html += '</p>';
  res.send(html);
  exec('dig ' + new Row().cells);
}
export function back(req, res) {
  let target = '/';
  class Step { size = 1; go() { return this.size; } }
  target = req.query.next;
  res.redirect(target);
  let builder = res.redirect();
  class Next { size = 1; go() { return this.size; } }
  builder = res.redirect(new Step().go() + new Next().go());
  builder.toPath(req.query.next);
}
`;

/** `this` outside a class: `parent` is null above the program, so a walk up to a class must stop there. And a called field without a value. */
const LOOSE_THIS = `
const api = { url: '/x', load() { return fetch(this.url); }, go(req, res) { res.redirect(this.next); } };
function Client(base) { this.base = base; }
Client.prototype.get = function (path) { return fetch(this.base + path); };
export const get = function () { const url = this.url; return fetch(url); };
fetch(this.url);
export default { methods: { load() { return fetch(\`\${this.baseUrl}/items\`); } } };
class Fetcher { getUrl; #next; base = ''; init() { this.base = this.getUrl(); } load(id) { return fetch(this.getUrl(id)); } go(req, res) { res.redirect(this.#next(this.base)); } }
`;

const NEST = `
import { exec } from 'node:child_process';
import { Body, Controller, Get, Header, Post, Query, Res, ValidationPipe } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { IsIn } from 'class-validator';
class DigDto { @IsIn(['a.example.com']) domain; server; }
@Controller('dig')
export class DigController {
  constructor(@InjectQueue('dig') queue, other) { this.queue = queue; this.other = other; }
  @Post() runAll(@Body(new ValidationPipe()) dto: DigDto) { exec('dig ' + dto.domain); exec('dig ' + dto.server); }
  @Post('b') runTwo(@Body(new ValidationPipe()) dto: DigDto, other) { exec('dig ' + dto.domain); return other; }
  @Post('c') runBare(dto: DigDto) { exec('dig ' + dto.domain); }
  runHelper(dto: DigDto) { exec('dig ' + dto.domain); return dto; }
  @Get() @Header('Content-Type', 'text/html') page(@Query('q') q, other) { return '<p>' + q + other + '</p>'; }
  @Get('d') plain(@Res() res, other) { return '<p>' + other + '</p>'; }
}
@Processor('dig')
export class DigWorker extends WorkerHost { process(job) { return job.data; } }
export class Plain {
  runPlain(@Body(new ValidationPipe()) dto: DigDto) { exec('dig ' + dto.domain); }
  text(q) { return '<p>' + q + '</p>'; }
}
`;

const BODILESS = `
abstract class Shape { abstract area(): number; name(): string; name() { return 'shape'; } }
declare class Store { load(key: string): string; constructor(); }
declare function load(key: string): string;
`;

/** `@typescript-eslint/parser` with the nodes Babel gives: no empty `decorators`, no `body` where none is written. */
const sparseParser = {
  parseForESLint(code: string, options: Parameters<typeof tsParser.parseForESLint>[1]) {
    const result = tsParser.parseForESLint(code, options);
    const strip = (node: unknown): void => {
      if (node === null || typeof node !== 'object') {
        return;
      }
      if (Array.isArray(Reflect.get(node, 'decorators')) && (Reflect.get(node, 'decorators') as unknown[]).length === 0) {
        Reflect.deleteProperty(node, 'decorators');
      }
      if (Reflect.get(node, 'type') === 'TSEmptyBodyFunctionExpression') {
        Reflect.set(node, 'type', 'FunctionExpression');
        Reflect.deleteProperty(node, 'body');
      } else if (Reflect.get(node, 'type') === 'TSAbstractMethodDefinition') {
        Reflect.set(node, 'type', 'MethodDefinition');
      }
      for (const [key, child] of Object.entries(node)) {
        if (key !== 'parent') {
          (Array.isArray(child) ? child : [child]).forEach(strip);
        }
      }
    };
    strip(result.ast.body);
    return result;
  },
};

const PARSERS = {
  'the default parser': { samples: { CLASSES, BUILDERS, LOOSE_THIS }, languageOptions: {} },
  'the nodes Babel gives': {
    samples: { CLASSES, BUILDERS, LOOSE_THIS, NEST, BODILESS },
    languageOptions: { parser: sparseParser },
  },
} as const;

/** Rules that need type information, which only the TypeScript parser gives. */
const TYPED = new Set(['prisma/mutation-entry-must-reach-audit']);

it(`lints on ESLint ${expectedEslintMajor}`, () => {
  expect(eslint.Linter.version.split('.')[0]).toBe(expectedEslintMajor);
});

describe.each(Object.entries(PLUGINS))('@noctcore/eslint-plugin-%s on other parsers', (name, plugin) => {
  const untyped = Object.keys(plugin.rules).filter((rule) => !TYPED.has(`${name}/${rule}`));

  it.each(Object.entries(PARSERS))('runs every rule with %s', (_, { samples, languageOptions }) => {
    const linter = new eslint.Linter({ configType: 'flat' });
    const failures: string[] = [];
    for (const ruleName of untyped) {
      const config = {
        files: ['**/*.js'],
        languageOptions,
        plugins: { [name]: plugin },
        rules: { [`${name}/${ruleName}`]: 'error' },
      } as unknown as Linter.Config;
      for (const [sample, code] of Object.entries(samples)) {
        try {
          // A parse error or a file no config matches comes back without a rule.
          const skipped = linter.verify(code, [config], 'page.js').filter((message) => message.ruleId === null);
          failures.push(...skipped.map((message) => `${ruleName} on ${sample}: ${message.message}`));
        } catch (error) {
          failures.push(`${ruleName} on ${sample}: ${String(error).split('\n')[0]}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
